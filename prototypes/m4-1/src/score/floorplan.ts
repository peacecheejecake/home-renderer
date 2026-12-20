import { readFileSync } from 'node:fs'
import { decodePixels } from '../images.ts'
import { samplePath, type FloorplanCase, type FloorplanMethod, type Workspace } from '../manifest.ts'
import {
  addEntity, applyChanges, distance, distanceToSegment, draftFloorplan, emptyScene, faceContains, homeScene, normalizeRoomName,
  openingSpan, parseScene, roomRegions, z, type FloorplanDraft, type FloorplanResponse, type ImageSize, type Point, type Scene,
} from '../product.ts'
import type { Replayed } from '../replay.ts'

/**
 * 평면도 채점(계획 M4-1 3번). 응답을 제품 후처리(draftFloorplan: 축척, 치수 사슬, 벽 보정, 문·창 붙이기, 방 사전)에
 * 그대로 넣고, 나온 장면 제안을 정답 장면과 비교한다. 정답 장면의 좌표(mm)와 평면도 픽셀은 registration(두 점 이상)으로 잇는다.
 */

const point = z.strictObject({ x: z.number(), y: z.number() })
export const floorplanTruthSchema = z.strictObject({
  /** 정답 장면: 'fixture:home'(M1에서 손으로 옮긴 3543), 장면 JSON 파일, 또는 앱의 백업 파일(.homebackup) */
  scene: z.string().min(1),
  levelId: z.string().min(1),
  /**
   * 정답 장면의 점(mm)이 원래 평면도 파일(자르기 전)의 어느 픽셀인지. 두 점 이상. 회전은 없다고 본다.
   * 예: 바깥 벽 모서리 두 곳의 벽 중심선 교점.
   */
  registration: z.array(z.strictObject({ plan: point, pixel: point })).min(2),
  /** 도면에 적힌 치수 값(mm). hidden은 가려져 보이지 않는 치수(FP-9 계산 대상) */
  dimensions: z.array(z.strictObject({ valueMm: z.int().positive(), hidden: z.boolean().default(false) })).default([]),
  /** 방 id → 도면에 적힌 방 이름. null이면 도면에 이름이 없는 방(이름 정확도에서 뺀다). 없으면 장면의 이름 */
  roomText: z.record(z.string(), z.string().nullable()).default({}),
})
export type FloorplanTruth = z.infer<typeof floorplanTruthSchema>

/** 백업 파일(app/state/container.ts 모양)에서 머리말의 장면만 읽는다 */
function readBackupScene(bytes: Uint8Array): unknown {
  const magic = new TextDecoder().decode(bytes.subarray(0, 8))
  if (magic !== 'HOMEBKP1') throw new Error('집 백업 파일이 아니다')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const length = view.getUint32(8, true)
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + length))) as { scene?: unknown }
  return header.scene
}

export function loadTruthScene(ws: Workspace, source: string): Scene {
  if (source === 'fixture:home') return homeScene
  const bytes = new Uint8Array(readFileSync(samplePath(ws, source)))
  if (source.endsWith('.homebackup')) return parseScene(readBackupScene(bytes))
  const data = JSON.parse(new TextDecoder().decode(bytes)) as { scene?: unknown }
  return parseScene(data.scene ?? data)
}

/** 두 점 이상으로 축척과 위치를 맞춘다(최소제곱, 회전 없음). 잔차(mm)도 돌려준다 */
export function register(points: FloorplanTruth['registration'], crop: { x: number; y: number } = { x: 0, y: 0 }) {
  const px = points.map((p) => ({ x: p.pixel.x - crop.x, y: p.pixel.y - crop.y }))
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  const cp = { x: mean(px.map((p) => p.x)), y: mean(px.map((p) => p.y)) }
  const cm = { x: mean(points.map((p) => p.plan.x)), y: mean(points.map((p) => p.plan.y)) }
  let num = 0
  let den = 0
  points.forEach((p, i) => {
    const a = { x: px[i]!.x - cp.x, y: px[i]!.y - cp.y }
    num += a.x * (p.plan.x - cm.x) + a.y * (p.plan.y - cm.y)
    den += a.x * a.x + a.y * a.y
  })
  if (!(den > 0)) throw new Error('registration 점이 서로 같다')
  const mmPerPixel = num / den
  const position = { x: Math.round(cm.x - cp.x * mmPerPixel), y: Math.round(cm.y - cp.y * mmPerPixel) }
  const residualMm = Math.max(...points.map((p, i) => distance(p.plan, { x: position.x + px[i]!.x * mmPerPixel, y: position.y + px[i]!.y * mmPerPixel })))
  return { mmPerPixel, position, residualMm }
}

// ---- 응답 좌표 옮기기와 조각 합치기 ----

type Response = FloorplanResponse

/** 응답 좌표를 (x·sx + dx, y·sy + dy)로 옮긴다. 길이는 두 배율의 평균을 곱한다 */
export function transformResponse(r: Response, sx: number, sy: number, dx = 0, dy = 0): Response {
  const p = (q: { x: number; y: number }) => ({ x: q.x * sx + dx, y: q.y * sy + dy })
  const s = (sx + sy) / 2
  return {
    dimensions: r.dimensions.map((d) => ({ ...d, start: p(d.start), end: p(d.end) })),
    walls: r.walls.map((w) => ({ ...w, start: p(w.start), end: p(w.end), thickness: w.thickness * s })),
    openings: r.openings.map((o) => ({ ...o, center: p(o.center), width: o.width * s, hinge: o.hinge && p(o.hinge), opensToward: o.opensToward && p(o.opensToward) })),
    rooms: r.rooms.map((x) => ({ ...x, at: p(x.at) })),
    fixtures: r.fixtures.map((f) => ({ ...f, box: { ...p(f.box), width: f.box.width * sx, height: f.box.height * sy } })),
  }
}

/** 기능 결과(보낸 이미지 좌표)를 원래(자른) 이미지 좌표로. 조각이면 조각 자리로 옮긴다 */
export function toOriginalFrame(replayed: Replayed): Response {
  const result = replayed.finished as { image: ImageSize; original: ImageSize; response: Response }
  const sx = result.original.width / result.image.width
  const sy = result.original.height / result.image.height
  const tile = replayed.call.tile
  if (!tile) return transformResponse(result.response, sx, sy)
  return transformResponse(result.response, sx / tile.zoom, sy / tile.zoom, tile.box.x, tile.box.y)
}

/**
 * 전체 응답에 조각 응답에서 새로 찾은 것만 더한다(시제품 규칙). 같은 것으로 보는 거리는 이미지 긴 변의 1.5%다.
 * 조각 안쪽 경계에 닿은 벽은 잘린 것이라 버린다.
 */
export function mergeTiles(full: Response, tiles: readonly { response: Response; box: { x: number; y: number; width: number; height: number } }[], image: ImageSize): Response {
  const near = Math.max(image.width, image.height) * 0.015
  const out: { [K in keyof Response]: Response[K][number][] } = {
    dimensions: [...full.dimensions], walls: [...full.walls], openings: [...full.openings], rooms: [...full.rooms], fixtures: [...full.fixtures],
  }
  tiles.forEach(({ response, box }, t) => {
    const onInnerEdge = (q: Point) =>
      (box.x > 0 && q.x - box.x < 2) || (box.y > 0 && q.y - box.y < 2)
      || (box.x + box.width < image.width && box.x + box.width - q.x < 2) || (box.y + box.height < image.height && box.y + box.height - q.y < 2)
    for (const d of response.dimensions) {
      const dup = out.dimensions.some((e) => (e.valueMm === d.valueMm || e.text === d.text)
        && Math.min(distance(e.start, d.start) + distance(e.end, d.end), distance(e.start, d.end) + distance(e.end, d.start)) <= 2 * near)
      if (!dup) out.dimensions.push({ ...d, id: `t${t}-${d.id}`, chain: d.chain === null ? null : `t${t}-${d.chain}` })
    }
    for (const w of response.walls) {
      if (onInnerEdge(w.start) || onInnerEdge(w.end)) continue
      const covered = out.walls.some((e) => distanceToSegment(w.start, e) <= near && distanceToSegment(w.end, e) <= near)
      if (!covered) out.walls.push(w)
    }
    for (const o of response.openings) if (!out.openings.some((e) => distance(e.center, o.center) <= near)) out.openings.push(o)
    for (const r of response.rooms) {
      if (!out.rooms.some((e) => normalizeRoomName(e.text) === normalizeRoomName(r.text) && distance(e.at, r.at) <= 3 * near)) out.rooms.push(r)
    }
    for (const f of response.fixtures) {
      const c = { x: f.box.x + f.box.width / 2, y: f.box.y + f.box.height / 2 }
      if (!out.fixtures.some((e) => e.kind === f.kind && distance({ x: e.box.x + e.box.width / 2, y: e.box.y + e.box.height / 2 }, c) <= near)) out.fixtures.push(f)
    }
  })
  return out
}

/**
 * 화소 다듬기(계획 2.6의 '어두운 굵은 선 쪽으로 벽을 붙이기') 시제품. 벽 중심선에 수직으로 ±반경을 훑어
 * 어두운 띠의 가운데로 옮긴다. 띠가 뚜렷하지 않으면(가장 어두운 곳이 바탕과 비슷하면) 두지 않는다. 각도와 길이는 바꾸지 않는다.
 */
export function refineWalls(r: Response, pixels: { data: Uint8ClampedArray; width: number; height: number }): Response {
  const gray = (x: number, y: number) => {
    const xi = Math.round(x)
    const yi = Math.round(y)
    if (xi < 0 || yi < 0 || xi >= pixels.width || yi >= pixels.height) return 255
    const i = (yi * pixels.width + xi) * 4
    return 0.299 * pixels.data[i]! + 0.587 * pixels.data[i + 1]! + 0.114 * pixels.data[i + 2]!
  }
  const walls = r.walls.map((w) => {
    const len = distance(w.start, w.end)
    if (len < 4) return w
    const u = { x: (w.end.x - w.start.x) / len, y: (w.end.y - w.start.y) / len }
    const n = { x: -u.y, y: u.x }
    const radius = Math.max(6, Math.round(w.thickness))
    const steps = Math.max(4, Math.floor(len / 2))
    const profile: number[] = []
    for (let k = -radius; k <= radius; k++) {
      let dark = 0
      for (let s = 0; s <= steps; s++) {
        const t = 0.1 + 0.8 * (s / steps)
        dark += 255 - gray(w.start.x + u.x * len * t + n.x * k, w.start.y + u.y * len * t + n.y * k)
      }
      profile.push(dark / (steps + 1))
    }
    const peak = Math.max(...profile)
    const floor = Math.min(...profile)
    if (peak - floor < 40) return w
    const peakAt = profile.indexOf(peak)
    let lo = peakAt
    let hi = peakAt
    const half = floor + (peak - floor) / 2
    while (lo > 0 && profile[lo - 1]! >= half) lo -= 1
    while (hi < profile.length - 1 && profile[hi + 1]! >= half) hi += 1
    const shift = (lo + hi) / 2 - radius
    return { ...w, start: { x: w.start.x + n.x * shift, y: w.start.y + n.y * shift }, end: { x: w.end.x + n.x * shift, y: w.end.y + n.y * shift } }
  })
  return { ...r, walls }
}

// ---- 채점 ----

interface Segment { start: Point; end: Point }

/** 끝점 허용 오차 안에서 짝 짓기(한 정답에 한 초안). 가까운 쌍부터 고른다 */
function matchSegments(truth: readonly Segment[], draft: readonly Segment[], tol: number): number {
  const pairs: { i: number; j: number; d: number }[] = []
  truth.forEach((t, i) => draft.forEach((d, j) => {
    const cost = Math.min(Math.max(distance(t.start, d.start), distance(t.end, d.end)), Math.max(distance(t.start, d.end), distance(t.end, d.start)))
    if (cost <= tol) pairs.push({ i, j, d: cost })
  }))
  pairs.sort((a, b) => a.d - b.d)
  const ti = new Set<number>()
  const dj = new Set<number>()
  for (const p of pairs) if (!ti.has(p.i) && !dj.has(p.j)) { ti.add(p.i); dj.add(p.j) }
  return ti.size
}

/** 정답 벽 길이 가운데 초안 벽 중심선에서 tol 안인 부분의 비율(벽을 나눠 그려도 재는 보조 지표) */
function lengthCoverage(truth: readonly Segment[], draft: readonly Segment[], tol: number): number {
  let total = 0
  let covered = 0
  for (const t of truth) {
    const len = distance(t.start, t.end)
    const n = Math.max(2, Math.ceil(len / 50))
    for (let i = 0; i < n; i++) {
      const s = (i + 0.5) / n
      const p = { x: t.start.x + (t.end.x - t.start.x) * s, y: t.start.y + (t.end.y - t.start.y) * s }
      total += len / n
      if (draft.some((d) => distanceToSegment(p, d) <= tol)) covered += len / n
    }
  }
  return total > 0 ? covered / total : 0
}

const ratio = (a: number, b: number) => (b > 0 ? a / b : null)

export interface FloorplanScore {
  readonly scale: { readonly suggested: number | null; readonly truth: number; readonly errorPct: number | null }
  readonly walls: Record<'150' | '300', { readonly recall: number | null; readonly precision: number | null }> & {
    /** 문서 치수로 정한 벽(출처 document)만 본 재현율(150mm) */
    readonly documentedRecall150: number | null
    readonly lengthCoverage150: number
    readonly truth: number
    readonly draft: number
  }
  readonly openings: { readonly recall: number | null; readonly precision: number | null; readonly truth: number; readonly draft: number }
  readonly dimensions: { readonly readRecall: number | null; readonly readPrecision: number | null; readonly hiddenComputed: number | null }
  readonly rooms: { readonly found: number | null; readonly nameAccuracy: number | null; readonly typeAccuracy: number | null }
  readonly fixtures: { readonly recall: number | null; readonly precision: number | null }
  /**
   * 정답까지 고칠 수 / 정답 요소 수(벽 150mm, 문·창, 방, 설비). 고칠 수는 빠진 요소, 지울 요소,
   * 찾은 방의 틀린 종류·이름(값마다 하나)을 더한 것이다.
   */
  readonly editRatio: number | null
}

const DOORS = new Set(['door', 'sliding-door', 'passage'])

/** 초안과 정답 장면을 비교한다. 초안은 draftFloorplan 결과다 */
export function scoreDraft(draft: FloorplanDraft, truthScene: Scene, truth: FloorplanTruth, truthMmPerPixel: number): FloorplanScore {
  const L = truth.levelId
  const items = draft.suggestions.items
  const adds = (kind: string) => items.filter((i): i is Extract<typeof i, { type: 'add' }> => i.type === 'add' && i.kind === kind)
  const dWalls = adds('walls').map((i) => i.entity as unknown as Segment)
  const tWalls = Object.values(truthScene.walls).filter((w) => w.levelId === L)
  const documented = tWalls.filter((w) => w.provenance?.start?.source === 'document')
  const m150 = matchSegments(tWalls, dWalls, 150)
  const m300 = matchSegments(tWalls, dWalls, 300)

  // 문·창: 가운데가 500mm 안이고 문 무리·창 무리가 같으면 맞힌 것
  const tOpen = Object.values(truthScene.openings).flatMap((o) => {
    const w = truthScene.walls[o.position.wallId]
    return w && w.levelId === L ? [{ group: DOORS.has(o.kind) ? 'door' : 'window', at: openingSpan(w, o).center }] : []
  })
  const dOpen = adds('openings').map((i) => {
    const e = i.entity as { kind: string; position: { x: number; y: number } }
    return { group: DOORS.has(e.kind) ? 'door' : 'window', at: { x: e.position.x, y: e.position.y } }
  })
  const mOpen = greedyPoints(tOpen, dOpen, 500, (a, b) => a.group === b.group)

  // 치수: 읽은 값(출처 ai)과 정답 보이는 값의 다중집합 일치, 가려진 값은 계산한 값(출처 document)과
  const visible = truth.dimensions.filter((d) => !d.hidden).map((d) => d.valueMm)
  const hidden = truth.dimensions.filter((d) => d.hidden).map((d) => d.valueMm)
  const read = draft.dimensions.filter((d) => d.source === 'ai' && d.valueMm !== null).map((d) => d.valueMm!)
  const computed = draft.dimensions.filter((d) => d.source === 'document' && d.valueMm !== null).map((d) => d.valueMm!)
  const readHits = multisetHits(visible, read)
  const hiddenHits = multisetHits(hidden, computed)

  // 방: 정답 방 영역 안에 초안 방 글자 자리가 있으면 찾은 것. 이름(도면 글자)과 종류를 따로 본다
  const regions = roomRegions(truthScene, L).regions
  const dRooms = adds('rooms').map((i) => i.entity as { name: string; type: string; anchor: Point })
  const tRooms = Object.values(truthScene.rooms).filter((r) => r.levelId === L)
  let found = 0
  let nameTotal = 0
  let nameOk = 0
  let typeOk = 0
  /** 찾은 방 가운데 도면 이름이 있는데 다르게 읽은 수 */
  let nameWrong = 0
  const usedRooms = new Set<number>()
  for (const t of tRooms) {
    const face = regions.get(t.id) ?? null
    const j = dRooms.findIndex((d, k) => !usedRooms.has(k) && (face ? faceContains(face, d.anchor) : distance(d.anchor, t.anchor) <= 1000))
    const text = Object.hasOwn(truth.roomText, t.id) ? truth.roomText[t.id]! : t.name
    if (text !== null) nameTotal += 1
    if (j < 0) continue
    usedRooms.add(j)
    found += 1
    if (text !== null && normalizeRoomName(dRooms[j]!.name) === normalizeRoomName(text)) nameOk += 1
    else if (text !== null) nameWrong += 1
    if (dRooms[j]!.type === t.type) typeOk += 1
  }

  // 설비: 같은 종류이고 가운데가 600mm 안
  const tFix = Object.values(truthScene.fixtures).filter((f) => f.levelId === L).map((f) => ({ kind: f.kind, at: f.position }))
  const dFix = adds('fixtures').map((i) => {
    const e = i.entity as { kind: string; position: Point }
    return { kind: e.kind, at: e.position }
  })
  const mFix = greedyPoints(tFix, dFix, 600, (a, b) => a.kind === b.kind)

  const truthTotal = tWalls.length + tOpen.length + tRooms.length + tFix.length
  // 방은 빠진 방·없는 방 하나씩, 찾은 방은 종류와 (도면에 이름이 있으면) 이름이 틀린 값마다 하나씩 고친다.
  const roomFixes = (tRooms.length - found) + (dRooms.length - found) + (found - typeOk) + nameWrong
  const fixes = (tWalls.length - m150) + (dWalls.length - m150) + (tOpen.length - mOpen) + (dOpen.length - mOpen)
    + roomFixes + (tFix.length - mFix) + (dFix.length - mFix)

  const suggested = draft.scale.suggested ?? null
  return {
    scale: { suggested, truth: truthMmPerPixel, errorPct: suggested === null ? null : (Math.abs(suggested - truthMmPerPixel) / truthMmPerPixel) * 100 },
    walls: {
      '150': { recall: ratio(m150, tWalls.length), precision: ratio(m150, dWalls.length) },
      '300': { recall: ratio(m300, tWalls.length), precision: ratio(m300, dWalls.length) },
      documentedRecall150: ratio(matchSegments(documented, dWalls, 150), documented.length),
      lengthCoverage150: lengthCoverage(tWalls, dWalls, 150),
      truth: tWalls.length, draft: dWalls.length,
    },
    openings: { recall: ratio(mOpen, tOpen.length), precision: ratio(mOpen, dOpen.length), truth: tOpen.length, draft: dOpen.length },
    dimensions: { readRecall: ratio(readHits, visible.length), readPrecision: ratio(readHits, read.length), hiddenComputed: ratio(hiddenHits, hidden.length) },
    rooms: { found: ratio(found, tRooms.length), nameAccuracy: ratio(nameOk, nameTotal), typeAccuracy: ratio(typeOk, tRooms.length) },
    fixtures: { recall: ratio(mFix, tFix.length), precision: ratio(mFix, dFix.length) },
    editRatio: ratio(fixes, truthTotal),
  }
}

function greedyPoints<T extends { at: Point }>(truth: readonly T[], draft: readonly T[], tol: number, same: (a: T, b: T) => boolean): number {
  const pairs: { i: number; j: number; d: number }[] = []
  truth.forEach((t, i) => draft.forEach((d, j) => {
    const dist = distance(t.at, d.at)
    if (dist <= tol && same(t, d)) pairs.push({ i, j, d: dist })
  }))
  pairs.sort((a, b) => a.d - b.d)
  const ti = new Set<number>()
  const dj = new Set<number>()
  for (const p of pairs) if (!ti.has(p.i) && !dj.has(p.j)) { ti.add(p.i); dj.add(p.j) }
  return ti.size
}

function multisetHits(truth: readonly number[], got: readonly number[]): number {
  const left = [...got]
  let hits = 0
  for (const t of truth) {
    const i = left.indexOf(t)
    if (i >= 0) { hits += 1; left.splice(i, 1) }
  }
  return hits
}

/** 정답 층과 배경만 남긴 장면(초안을 넣을 빈 층) */
export function inputScene(truthScene: Scene, levelId: string, underlay: { width: number; height: number; position: Point; mmPerPixel: number }): Scene {
  const level = truthScene.levels[levelId]
  if (!level) throw new Error(`정답 장면에 층 ${levelId}가 없다`)
  let scene = emptyScene()
  scene = applyChanges(scene, addEntity(scene, 'levels', {
    id: levelId, name: level.name, elevation: level.elevation, ceilingHeight: level.ceilingHeight,
    underlay: { imageId: 'eval-underlay', ...underlay },
  }))
  return scene
}

export interface FloorplanCaseScore {
  readonly method: FloorplanMethod
  readonly mode: 'calibrated' | 'suggested'
  /** draftFloorplan이 쓴 축척. suggested 모드에서 manual이면 치수로 축척을 내지 못한 것이다 */
  readonly scaleStatus: 'calibrated' | 'suggested' | 'manual'
  /**
   * 점수. suggested 모드에서 축척을 내지 못하면(manual) null이다. 그때 초안은 배경의 정답 축척으로 그려져
   * calibrated와 같은 점수가 나오는데, 제품에서는 어림 축척이라 그 점수가 나오지 않기 때문이다.
   */
  readonly score: FloorplanScore | null
  readonly notices: readonly string[]
}

/**
 * 사례 하나, 모델 하나를 방식별로 채점한다. full은 전체 응답, tiles는 조각을 더한 응답, refine은 화소 다듬기를 거친 응답이다.
 * 축척은 두 모드로 잰다: calibrated(사용자가 FP-3으로 맞춤, 정답 축척), suggested(치수로 낸 축척을 씀).
 */
export async function scoreFloorplanCase(
  ws: Workspace, c: FloorplanCase, full: Replayed, tiles: readonly Replayed[], originalBytes: Uint8Array, originalSize: ImageSize,
): Promise<FloorplanCaseScore[]> {
  if (!c.truth) return []
  const truth = floorplanTruthSchema.parse(JSON.parse(readFileSync(samplePath(ws, c.truth), 'utf8')))
  const truthScene = loadTruthScene(ws, truth.scene)
  const reg = register(truth.registration, c.crop ?? { x: 0, y: 0 })
  const base = toOriginalFrame(full)
  const tileResponses = tiles.map((t) => ({ response: toOriginalFrame(t), box: t.call.tile!.box }))
  let pixels: Awaited<ReturnType<typeof decodePixels>> | null = null
  const out: FloorplanCaseScore[] = []
  for (const method of c.methods) {
    let response = method.startsWith('tiles') ? mergeTiles(base, tileResponses, originalSize) : base
    if (method.endsWith('refine')) {
      pixels ??= await decodePixels(originalBytes)
      response = refineWalls(response, pixels)
    }
    for (const mode of ['calibrated', 'suggested'] as const) {
      const scene = inputScene(truthScene, truth.levelId, { width: originalSize.width, height: originalSize.height, position: reg.position, mmPerPixel: reg.mmPerPixel })
      const draft = draftFloorplan({ scene, levelId: truth.levelId, response, image: originalSize, calibrated: mode === 'calibrated', id: 'eval' })
      const noScale = mode === 'suggested' && draft.scale.status === 'manual'
      out.push({
        method, mode, scaleStatus: draft.scale.status,
        score: noScale ? null : scoreDraft(draft, truthScene, truth, reg.mmPerPixel),
        notices: draft.notices.map((n) => n.code),
      })
    }
  }
  return out
}
