import { modelsFor, readManifest, type Manifest, type Workspace } from '../manifest.ts'
import { DEFAULT_PRICE_TABLE, microUsdToUsd, type PriceTable } from '../product.ts'
import { RecordStore, type CallRecord } from '../records.ts'
import { replayCall, type Replayed } from '../replay.ts'
import { buildCaseCalls, caseImages } from '../requests.ts'
import { recordsDir } from '../run.ts'
import { scoreFloorplanCase, type FloorplanCaseScore } from './floorplan.ts'
import { scoreParts, type PartsScore } from './parts.ts'
import { photoColors, readPhotoTruth, scorePhoto, scoreRoom, type PhotoScore } from './photo.ts'
import { readScreenshotTruth, scoreScreenshots, type ScreenshotScore } from './screenshot.ts'

/**
 * 기록만으로 채점한다(네트워크 없음). 같은 기록이면 몇 번을 돌려도 같은 점수다.
 * 기록이 없거나 실패한 호출은 missing·failed로 알린다.
 */
export interface CaseResult {
  readonly caseId: string
  readonly feature: string
  readonly model: string
  /** 기록이 없는 부분 */
  readonly missing: readonly string[]
  /** 실패한 부분과 오류 종류 */
  readonly failed: readonly string[]
  readonly floorplan?: readonly FloorplanCaseScore[]
  readonly photo?: PhotoScore
  readonly screenshot?: ScreenshotScore
  readonly parts?: PartsScore
}

export interface CostRow {
  readonly feature: string
  readonly model: string
  /** full: 전체 한 장 호출, tile: 평면도 조각 호출 */
  readonly part: 'full' | 'tile'
  readonly calls: number
  readonly inputTokens: { readonly mean: number; readonly max: number }
  readonly outputTokens: { readonly mean: number; readonly max: number }
  readonly costUsd: { readonly mean: number; readonly max: number; readonly total: number }
  readonly elapsedMs: { readonly mean: number; readonly max: number }
}

export interface ScoreReport {
  readonly cases: readonly CaseResult[]
  readonly rooms: readonly { readonly room: string; readonly model: string; readonly deltaE: PhotoScore['deltaE'] }[]
  /** 호출별(전체·조각 나눔) */
  readonly cost: readonly CostRow[]
  /** 기능 1회별(조각 방식은 전체+조각) */
  readonly perUse: readonly UseCostRow[]
  /** 월 상한 후보: monthlyUsage × 기능 1회 비용. 보통은 평균, 최대는 실측 최대. 평면도는 방식(full, tiles)마다 따로 낸다 */
  readonly monthly: readonly { readonly model: string; readonly floorplanMethod: 'full' | 'tiles'; readonly typicalUsd: number; readonly maxUsd: number }[]
  /** 기능 1회(전체 한 장 호출)의 평균 출력 토큰. 명세 typicalOutputTokens 후보이고 모델 가운데 큰 값이다 */
  readonly typicalOutputTokens: Readonly<Record<string, number>>
}

const stats = (xs: readonly number[]) => ({ mean: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0, max: xs.length ? Math.max(...xs) : 0 })

const partKind = (part: string): 'full' | 'tile' => (part.startsWith('tile') ? 'tile' : 'full')

function costRows(records: readonly CallRecord[]): CostRow[] {
  const groups = new Map<string, CallRecord[]>()
  for (const r of records) {
    const k = `${r.feature}\u0000${r.model}\u0000${partKind(r.part)}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  return [...groups].map(([k, rs]) => {
    const [feature, model, part] = k.split('\u0000') as [string, string, 'full' | 'tile']
    const input = rs.map((r) => r.result.usage.reduce((s, u) => s + u.inputTokens + u.cacheReadTokens + u.cacheWrite5mTokens + u.cacheWrite1hTokens, 0))
    const output = rs.map((r) => r.result.usage.reduce((s, u) => s + u.outputTokens, 0))
    const cost = rs.map((r) => microUsdToUsd(r.result.costMicroUsd))
    return {
      feature, model, part, calls: rs.length,
      inputTokens: stats(input), outputTokens: stats(output),
      costUsd: { ...stats(cost), total: cost.reduce((a, b) => a + b, 0) },
      elapsedMs: stats(rs.map((r) => r.result.elapsedMs)),
    }
  }).sort((a, b) => a.feature.localeCompare(b.feature) || a.model.localeCompare(b.model) || a.part.localeCompare(b.part))
}

/**
 * 기능 1회(사용자가 단추를 한 번 누른 것)의 비용. 평면도 조각 방식은 전체 1회 + 조각 호출을 더한 것이 1회다.
 * 사례·모델마다 1회 비용을 내고 기능·방식·모델별 평균과 최대를 낸다. 조각이 하나라도 빠진 사례는 조각 방식에서 뺀다.
 */
export interface UseCostRow {
  readonly feature: string
  readonly model: string
  readonly method: 'full' | 'tiles'
  readonly uses: number
  readonly costUsd: { readonly mean: number; readonly max: number }
  readonly outputTokens: { readonly mean: number; readonly max: number }
}

interface UseEntry { feature: string; model: string; full: CallRecord | null; tiles: readonly CallRecord[]; tileCount: number }

function useCostRows(entries: readonly UseEntry[]): UseCostRow[] {
  const groups = new Map<string, { cost: number[]; out: number[] }>()
  const add = (feature: string, model: string, method: 'full' | 'tiles', rs: readonly CallRecord[]) => {
    const k = `${feature}\u0000${model}\u0000${method}`
    const g = groups.get(k) ?? { cost: [], out: [] }
    g.cost.push(rs.reduce((s, r) => s + microUsdToUsd(r.result.costMicroUsd), 0))
    g.out.push(rs.reduce((s, r) => s + r.result.usage.reduce((t, u) => t + u.outputTokens, 0), 0))
    groups.set(k, g)
  }
  for (const e of entries) {
    if (!e.full) continue
    add(e.feature, e.model, 'full', [e.full])
    if (e.tileCount > 0 && e.tiles.length === e.tileCount) add(e.feature, e.model, 'tiles', [e.full, ...e.tiles])
  }
  return [...groups].map(([k, g]) => {
    const [feature, model, method] = k.split('\u0000') as [string, string, 'full' | 'tiles']
    return { feature, model, method, uses: g.cost.length, costUsd: stats(g.cost), outputTokens: stats(g.out) }
  }).sort((a, b) => a.feature.localeCompare(b.feature) || a.model.localeCompare(b.model) || a.method.localeCompare(b.method))
}

export async function scoreAll(ws: Workspace, prices: PriceTable = DEFAULT_PRICE_TABLE): Promise<ScoreReport> {
  const manifest: Manifest = readManifest(ws)
  const store = new RecordStore(recordsDir(ws))
  const cases: CaseResult[] = []
  const usedRecords = new Map<string, CallRecord>()
  const uses: UseEntry[] = []
  const roomPhotos = new Map<string, { truth: NonNullable<ReturnType<typeof readPhotoTruth>>; colors: Awaited<ReturnType<typeof photoColors>>[] }>()
  for (const c of manifest.cases) {
    const sources = await caseImages(ws, c)
    for (const model of modelsFor(manifest, c.feature)) {
      const calls = await buildCaseCalls(ws, c, model, prices)
      const missing: string[] = []
      const failed: string[] = []
      const replayed: (Replayed | null)[] = []
      for (const call of calls) {
        const record = store.get(call.key)
        if (record) usedRecords.set(call.key, record)
        // 응답 없이 실패한 기록(연결 실패, 요청 한도 등)은 재생할 응답이 없지만 '기록 없음'이 아니라 실패로 알린다.
        const r = record && record.messages.length > 0 ? await replayCall(store, call, prices) : null
        if (record && record.messages.length === 0) failed.push(`${call.part}:${record.result.errorKind ?? 'unknown'}`)
        else if (!r) missing.push(call.part)
        else if (!r.run.ok) failed.push(`${call.part}:${r.run.error.kind}`)
        replayed.push(r && r.run.ok ? r : null)
      }
      uses.push({
        feature: c.feature, model,
        full: store.get(calls[0]!.key),
        tiles: calls.slice(1).map((x) => store.get(x.key)).filter((r): r is CallRecord => r !== null),
        tileCount: calls.length - 1,
      })
      const full = replayed[0]
      const base = { caseId: c.id, feature: c.feature, model, missing, failed }
      if (!full) { cases.push(base); continue }
      switch (c.feature) {
        case 'FLOORPLAN': {
          const tiles = replayed.slice(1).filter((r): r is Replayed => r !== null)
          // 조각이 하나라도 빠지면 조각 방식은 채점하지 않는다(일부 조각만으로 잰 점수는 비교할 수 없다)
          const usable = tiles.length === calls.length - 1 ? c : { ...c, methods: c.methods.filter((m) => !m.startsWith('tiles')) }
          cases.push({ ...base, floorplan: await scoreFloorplanCase(ws, usable, full, tiles, sources[0]!.bytes, sources[0]!.size) })
          break
        }
        case 'PHOTO': {
          const truth = readPhotoTruth(ws, c)
          const colors = await photoColors(full, sources[0]!.bytes, c.id)
          if (truth && c.room) {
            const key = `${c.room}\u0000${model}`
            const entry = roomPhotos.get(key) ?? { truth, colors: [] }
            entry.colors.push(colors)
            roomPhotos.set(key, entry)
          }
          cases.push(truth ? { ...base, photo: scorePhoto(colors, truth) } : base)
          break
        }
        case 'SCREENSHOT': {
          const truth = readScreenshotTruth(ws, c)
          cases.push(truth ? { ...base, screenshot: scoreScreenshots(full.finished as never, truth) } : base)
          break
        }
        case 'PARTS':
          cases.push({ ...base, parts: scoreParts(ws, c, full) })
          break
      }
    }
  }
  const rooms = [...roomPhotos].filter(([, e]) => e.colors.length > 1).map(([k, e]) => {
    const [room, model] = k.split('\u0000') as [string, string]
    return { room, model, deltaE: scoreRoom(e.colors, e.truth) }
  })
  const cost = costRows([...usedRecords.values()])
  const perUse = useCostRows(uses)
  const monthly: { model: string; floorplanMethod: 'full' | 'tiles'; typicalUsd: number; maxUsd: number }[] = []
  for (const model of [...new Set(perUse.map((r) => r.model))].sort()) {
    for (const method of ['full', 'tiles'] as const) {
      if (method === 'tiles' && !perUse.some((r) => r.model === model && r.feature === 'FLOORPLAN' && r.method === 'tiles')) continue
      let typicalUsd = 0
      let maxUsd = 0
      for (const r of perUse.filter((x) => x.model === model && (x.feature === 'FLOORPLAN' ? x.method === method : x.method === 'full'))) {
        const n = manifest.monthlyUsage[r.feature] ?? 0
        typicalUsd += n * r.costUsd.mean
        maxUsd += n * r.costUsd.max
      }
      monthly.push({ model, floorplanMethod: method, typicalUsd, maxUsd })
    }
  }
  const typicalOutputTokens: Record<string, number> = {}
  for (const f of new Set(perUse.map((r) => r.feature))) {
    const rows = perUse.filter((r) => r.feature === f && r.method === 'full')
    if (rows.length > 0) typicalOutputTokens[f] = Math.ceil(Math.max(...rows.map((r) => r.outputTokens.mean)))
  }
  return { cases, rooms, cost, perUse, monthly, typicalOutputTokens }
}
