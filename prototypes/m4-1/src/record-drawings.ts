// 직접 만든 도면 3종을 실제 평면도 인식으로 보내 응답을 기록한다(M4-6 기준 7, M4-1 보고서 9장 4번). 저장소 루트에서:
//   node prototypes/m4-1/src/record-drawings.ts draw [--force]     도면 PNG를 그린다(호출 없음). 이미 있으면 --force일 때만 다시 그린다
//   node prototypes/m4-1/src/record-drawings.ts plan               무료 미리보기. 보낼 요청과 최대 비용을 보인다(자격을 읽지 않는다)
//   node prototypes/m4-1/src/record-drawings.ts send [--sign-in] [--cap-usd 1.5]
//                                                                   보낸다. 자격 고르기는 cli.ts run과 같다(--sign-in이면 `ant auth login` 프로필,
//                                                                   아니면 ANTHROPIC_API_KEY). 이미 기록이 있는 도면은 보내지 않는다
// 보내는 파일은 아래 DRAWINGS에 고정한 세 장뿐이다. 저장소 밖이나 samples/ 아래 경로는 거절한다.
// 기록은 packages/floorplan/test/fixtures/recognition/recorded/<이름>.json에 쓴다. 요청 요약·응답 본문·사용량·모델·지시문 판만 넣고
// 자격·요청 머리글·이미지·지시문 원문은 넣지 않는다.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Anthropic from '../../../packages/ai/node_modules/@anthropic-ai/sdk/index.js'
import { DEFAULT_MODEL } from '../../../packages/ai/src/index.ts'
import { floorplanRequestSpec } from '../../../packages/floorplan/src/recognition/index.ts'
import { transportFor } from './cli.ts'
import { DRAWING_DESCRIPTIONS, DRAWING_NAMES, DRAWING_SIZE, renderDrawing, type DrawingName } from './drawings.ts'
import { sha256, type SourceImage } from './images.ts'
import type { FloorplanCase } from './manifest.ts'
import { DEFAULT_PRICE_TABLE, createAiRunner, microUsdToUsd, readImageInfo, type AiTransport, type PriceTable, type UsageSegment } from './product.ts'
import { recordingTransport } from './records.ts'
import { buildOne, type BuiltCall } from './requests.ts'

export const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)))

/** 보낼 도면(저장소 루트 기준). 이 목록 밖의 파일은 보내지 않는다 */
export const DRAWINGS: Readonly<Record<DrawingName, string>> = {
  clean: 'packages/floorplan/test/fixtures/recognition/drawings/clean.png',
  occluded: 'packages/floorplan/test/fixtures/recognition/drawings/occluded.png',
  scribbled: 'packages/floorplan/test/fixtures/recognition/drawings/scribbled.png',
}
export const RECORDED_DIR = 'packages/floorplan/test/fixtures/recognition/recorded'

/** 사용자가 승인한 '$1 미만 예상'의 여유를 둔 총 상한. 세 장 최대 비용(예약)의 합이 이것을 넘으면 하나도 보내지 않는다 */
export const DEFAULT_CAP_USD = 1.5
/** 기본 모델(서버의 FLOORPLAN 기본값과 같다) */
export const RECORD_MODEL = DEFAULT_MODEL

/**
 * 보낼 수 있는 경로인지 본다. 저장소 안이어야 하고 samples/ 아래면 안 된다. 링크를 따라간 실제 경로로도 같은 검사를 한다.
 * 저장소 루트 기준 상대 경로를 돌려준다.
 */
export function assertSendable(root: string, path: string): string {
  const realRoot = realpathSync(root)
  const full = isAbsolute(path) ? path : join(root, path)
  const check = (base: string, p: string) => {
    const r = relative(base, p)
    if (r === '' || r.startsWith('..') || isAbsolute(r)) throw new Error(`저장소 밖의 경로는 보내지 않는다: ${path}`)
    // macOS 기본 파일 시스템은 대소문자를 가리지 않아 SAMPLES/도 samples/를 연다. realpathSync도 대소문자를 바로잡지 않는다.
    if (r.split(sep)[0]!.toLowerCase() === 'samples') throw new Error(`samples/의 파일은 보내지 않는다: ${path}`)
    return r
  }
  const r = check(root, resolve(full))
  if (!existsSync(full)) throw new Error(`도면 파일이 없다: ${r}. 먼저 draw로 그린다`)
  check(realRoot, realpathSync(full))
  return r.split(sep).join('/')
}

/** 기록 하나. 테스트(packages/floorplan)가 그대로 읽는다 */
export interface DrawingRecord {
  readonly version: 1
  readonly drawing: DrawingName
  readonly description: string
  readonly feature: 'FLOORPLAN'
  readonly model: string
  /** 지시문 판(floorplanRequestSpec.promptVersion)과 응답 형식 판 */
  readonly promptVersion: number
  readonly responseVersion: number
  readonly request: {
    /** 요청 해시(모델, 지시문, 이미지 해시, 스키마, 최대 출력). 지시문이나 그림이 바뀌면 달라진다 */
    readonly key: string
    readonly image: { readonly file: string; readonly sha256: string; readonly original: { width: number; height: number }; readonly sent: { width: number; height: number } }
    readonly maxOutputTokens: number
    readonly inputTokensUpper: number
    readonly maxMicroUsd: number
  }
  /** 실행 함수가 받은 메시지(형식 재요청이면 둘). 응답 본문과 사용량만 남긴다 */
  readonly messages: readonly { readonly message: Anthropic.Message; readonly elapsedMs: number }[]
  readonly result: {
    readonly ok: boolean
    readonly errorKind: string | null
    readonly calls: number
    readonly usage: readonly UsageSegment[]
    readonly costMicroUsd: number
    readonly uncertainCost: boolean
    readonly elapsedMs: number
  }
  readonly at: string
}

export interface DrawingCall {
  readonly name: DrawingName
  readonly file: string
  readonly imageHash: string
  readonly call: BuiltCall
}

/** 세 도면의 요청을 만든다. 네트워크를 쓰지 않는다 */
export async function buildDrawingCalls(root = REPO_ROOT, prices: PriceTable = DEFAULT_PRICE_TABLE, model = RECORD_MODEL): Promise<DrawingCall[]> {
  const out: DrawingCall[] = []
  for (const name of DRAWING_NAMES) {
    const file = assertSendable(root, DRAWINGS[name])
    const bytes = new Uint8Array(readFileSync(join(root, file)))
    const info = readImageInfo(bytes)
    if (!info || info.mediaType !== 'image/png') throw new Error(`${file}: PNG가 아니다`)
    if (info.width !== DRAWING_SIZE.width || info.height !== DRAWING_SIZE.height) throw new Error(`${file}: 크기가 ${DRAWING_SIZE.width}×${DRAWING_SIZE.height}가 아니다`)
    // 그림은 캔버스로 그린 PNG라 메타데이터가 없다. 다시 인코딩하지 않고 파일 바이트를 그대로 보낸다(요청 해시가 파일에 묶이게).
    const hash = sha256(bytes)
    const source: SourceImage = { name: `${name}.png`, bytes, size: { width: info.width, height: info.height }, hash }
    const c: FloorplanCase = {
      id: `drawing-${name}`, feature: 'FLOORPLAN', image: `${name}.png`, methods: ['full'],
      tiles: { cols: 2, rows: 2, overlap: 0.15, zoom: 2 },
    }
    out.push({ name, file, imageHash: hash, call: await buildOne(c, model, 'full', [source], prices) })
  }
  return out
}

export const recordPath = (root: string, name: DrawingName) => join(root, RECORDED_DIR, `${name}.json`)

export function readRecord(root: string, name: DrawingName): DrawingRecord | null {
  const path = recordPath(root, name)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as DrawingRecord : null
}

/** 응답 메시지에서 남길 칸만 고른다(SDK가 붙이는 요청 id 같은 머리글 값은 남기지 않는다) */
export function keepMessage(m: Anthropic.Message): Anthropic.Message {
  const { id, type, role, model, content, stop_reason, stop_sequence, usage } = m
  const details = (m as { stop_details?: unknown }).stop_details
  return { id, type, role, model, content, stop_reason, stop_sequence, ...(details !== undefined ? { stop_details: details } : {}), usage } as Anthropic.Message
}

export interface PlanLine {
  readonly name: DrawingName
  readonly file: string
  readonly sent: { width: number; height: number }
  readonly inputTokensUpper: number
  readonly maxOutputTokens: number
  readonly maxMicroUsd: number
  /** 같은 요청의 기록이 이미 있어 보내지 않는다 */
  readonly recorded: boolean
}

export interface DrawingPlan {
  readonly model: string
  readonly promptVersion: number
  readonly lines: readonly PlanLine[]
  /** 보낼 것(기록 없는 것)의 최대 비용 합 */
  readonly totalMaxMicroUsd: number
  readonly capMicroUsd: number
}

const hasRecord = (root: string, d: DrawingCall) => {
  const r = readRecord(root, d.name)
  return r !== null && r.request.key === d.call.key
}

export async function planDrawings(root = REPO_ROOT, capMicroUsd = DEFAULT_CAP_USD * 1_000_000, prices: PriceTable = DEFAULT_PRICE_TABLE): Promise<{ plan: DrawingPlan; calls: DrawingCall[] }> {
  const calls = await buildDrawingCalls(root, prices)
  const lines = calls.map((d): PlanLine => ({
    name: d.name, file: d.file, sent: d.call.images[0]!.sent, inputTokensUpper: d.call.inputTokensUpper,
    maxOutputTokens: d.call.maxOutputTokens, maxMicroUsd: d.call.maxMicroUsd, recorded: hasRecord(root, d),
  }))
  const totalMaxMicroUsd = lines.filter((l) => !l.recorded).reduce((s, l) => s + l.maxMicroUsd, 0)
  return { plan: { model: RECORD_MODEL, promptVersion: floorplanRequestSpec.promptVersion, lines, totalMaxMicroUsd, capMicroUsd }, calls }
}

export function formatDrawingPlan(plan: DrawingPlan): string {
  const usd = (m: number) => `$${microUsdToUsd(m).toFixed(4)}`
  const lines = [`모델 ${plan.model}, 지시문 판 ${plan.promptVersion}`]
  for (const l of plan.lines) {
    lines.push(`  ${l.name}: ${l.file}, 보낼 크기 ${l.sent.width}×${l.sent.height}, 입력 어림 ${l.inputTokensUpper}토큰, 최대 출력 ${l.maxOutputTokens}토큰`
      + `, 최대 ${usd(l.maxMicroUsd)}(형식 재요청 포함)${l.recorded ? ', 기록 있음(보내지 않음)' : ''}`)
  }
  lines.push(`보낼 것 최대 합 ${usd(plan.totalMaxMicroUsd)} / 상한 ${usd(plan.capMicroUsd)}: ${plan.totalMaxMicroUsd <= plan.capMicroUsd ? '보낼 수 있음' : '상한을 넘어 보내지 않음'}`)
  return lines.join('\n')
}

export interface SendOptions {
  readonly root?: string
  readonly transport: AiTransport
  readonly capMicroUsd?: number
  readonly prices?: PriceTable
  readonly log?: (line: string) => void
  /** 시험에서 재시도 대기를 없앨 때 */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

export interface SendSummary {
  readonly sent: number
  readonly skipped: number
  readonly spentMicroUsd: number
  readonly capMicroUsd: number
  /** 멈췄으면 그 이유 */
  readonly stopped: string | null
}

/**
 * 기록이 없는 도면을 보낸다.
 * - 보내기 전에 남은 도면 전부의 최대 비용 합이 상한을 넘으면 하나도 보내지 않는다.
 * - 응답을 하나라도 받은 호출은 성공이든 실패든 기록한다(요금이 났으므로 다시 보내지 않게). 응답 없이 실패한 호출은 기록하지 않는다.
 * - 자격·결제 문제면 다음 도면도 같으므로 멈춘다.
 */
export async function sendDrawings(o: SendOptions): Promise<SendSummary> {
  const root = o.root ?? REPO_ROOT
  const prices = o.prices ?? DEFAULT_PRICE_TABLE
  const cap = o.capMicroUsd ?? DEFAULT_CAP_USD * 1_000_000
  const log = o.log ?? (() => {})
  const { plan, calls } = await planDrawings(root, cap, prices)
  const skipped = plan.lines.filter((l) => l.recorded).length
  if (plan.totalMaxMicroUsd > cap) {
    log(`최대 비용 합 $${microUsdToUsd(plan.totalMaxMicroUsd).toFixed(4)}이 상한 $${microUsdToUsd(cap).toFixed(4)}을 넘어 보내지 않는다`)
    return { sent: 0, skipped, spentMicroUsd: 0, capMicroUsd: cap, stopped: 'cap' }
  }
  mkdirSync(join(root, RECORDED_DIR), { recursive: true })
  let spent = 0
  let sent = 0
  for (const d of calls) {
    if (hasRecord(root, d)) continue
    const { transport, messages } = recordingTransport(o.transport)
    const runner = createAiRunner({ transport, prices, ...(o.sleep ? { sleep: o.sleep } : {}) })
    const started = performance.now()
    const result = await runner.run(d.call.request, { model: RECORD_MODEL })
    const cost = result.uncertainCost ? Math.max(result.costMicroUsd, d.call.maxMicroUsd) : result.costMicroUsd
    spent += cost
    log(`${d.name}: ${result.ok ? '성공' : `실패(${result.error.kind})`}, $${microUsdToUsd(result.costMicroUsd).toFixed(4)}`)
    if (messages.length > 0) {
      const record: DrawingRecord = {
        version: 1, drawing: d.name, description: DRAWING_DESCRIPTIONS[d.name], feature: 'FLOORPLAN', model: RECORD_MODEL,
        promptVersion: floorplanRequestSpec.promptVersion, responseVersion: floorplanRequestSpec.version,
        request: {
          key: d.call.key,
          image: { file: d.file, sha256: d.imageHash, original: d.call.images[0]!.original, sent: d.call.images[0]!.sent },
          maxOutputTokens: d.call.maxOutputTokens, inputTokensUpper: d.call.inputTokensUpper, maxMicroUsd: d.call.maxMicroUsd,
        },
        messages: messages.map((m) => ({ message: keepMessage(m.message), elapsedMs: m.elapsedMs })),
        result: {
          ok: result.ok, errorKind: result.ok ? null : result.error.kind, calls: result.calls, usage: result.usage,
          costMicroUsd: result.costMicroUsd, uncertainCost: result.uncertainCost, elapsedMs: Math.round(performance.now() - started),
        },
        at: new Date().toISOString(),
      }
      const path = recordPath(root, d.name)
      writeFileSync(`${path}.tmp`, `${JSON.stringify(record, null, 1)}\n`)
      renameSync(`${path}.tmp`, path)
      sent += 1
    }
    if (!result.ok && (result.error.kind === 'auth' || result.error.kind === 'no-key' || (result.error.kind === 'limit' && result.error.limitReason !== 'rate'))) {
      log('자격 또는 결제 문제로 멈춤')
      return { sent, skipped, spentMicroUsd: spent, capMicroUsd: cap, stopped: d.name }
    }
  }
  return { sent, skipped, spentMicroUsd: spent, capMicroUsd: cap, stopped: null }
}

/** 도면 PNG를 그린다. 이미 있으면 force일 때만 다시 그린다(다시 그리면 기록의 요청 해시가 맞지 않게 된다) */
export async function drawDrawings(root = REPO_ROOT, force = false, log: (l: string) => void = () => {}): Promise<void> {
  for (const name of DRAWING_NAMES) {
    const path = join(root, DRAWINGS[name])
    if (existsSync(path) && !force) {
      log(`${name}: 있음(다시 그리려면 --force)`)
      continue
    }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, await renderDrawing(name))
    log(`${name}: ${DRAWINGS[name]}`)
  }
}

function capArg(args: readonly string[]): number {
  const i = args.indexOf('--cap-usd')
  if (i < 0) return DEFAULT_CAP_USD * 1_000_000
  const n = Math.round(Number(args[i + 1]) * 1_000_000)
  if (!(n > 0)) throw new Error('--cap-usd는 양수다')
  return n
}

async function main(argv: string[]) {
  const [command, ...args] = argv
  switch (command) {
    case 'draw':
      await drawDrawings(REPO_ROOT, args.includes('--force'), (l) => console.log(l))
      return
    case 'plan': {
      const { plan } = await planDrawings(REPO_ROOT, capArg(args))
      console.log(formatDrawingPlan(plan))
      return
    }
    case 'send': {
      const cap = capArg(args)
      // 자격 값은 기록·출력하지 않는다. 어느 방법인지만 알린다.
      const { transport, auth } = transportFor(args, process.env)
      console.log(auth === 'sign-in' ? '자격: `ant auth login` 프로필' : '자격: ANTHROPIC_API_KEY')
      const s = await sendDrawings({ transport, capMicroUsd: cap, log: (l) => console.log(l) })
      console.log(`보냄 ${s.sent}, 이미 기록 ${s.skipped}, 쓴 금액 $${microUsdToUsd(s.spentMicroUsd).toFixed(4)} / 상한 $${microUsdToUsd(s.capMicroUsd).toFixed(4)}${s.stopped ? `, 멈춤: ${s.stopped}` : ''}`)
      return
    }
    default:
      console.log('사용법: node prototypes/m4-1/src/record-drawings.ts draw [--force] | plan [--cap-usd N] | send [--sign-in] [--cap-usd N]')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    // 오류 문장만 보인다. 요청 객체가 딸린 SDK 오류를 통째로 찍지 않는다.
    console.error(e instanceof Error ? `${e.name}: ${e.message}` : '알 수 없는 오류')
    process.exitCode = 1
  })
}
