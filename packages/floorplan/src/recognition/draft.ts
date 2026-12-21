import {
  MIN_OPENING_WIDTH, SceneError, TOLERANCE, computeTopology, createSceneSuggestions, distance, distanceToSegment, faceContains,
  cleanText, cutText, freeSpans, reviewSceneSuggestions, roomRegions, underlaySchema, underlayToPlan,
  type Face, type Fixture, type Opening, type Point, type Room, type Scene, type SceneSuggestions, type SuggestionDraft,
  type Underlay, type Wall,
} from '@home-renderer/scene-core'
import { checkChains, type ChainOptions, type ChainResult } from './chains.ts'
import { displayRoomName, matchRoomName, roomTypeOfFixture } from './rooms.ts'
import {
  FLOORPLAN_RESPONSE_VERSION,
  RECOGNITION_LIMITS, type DimensionReading, type FixtureSymbol, type FloorplanResponse, type ImageSize,
} from './response.ts'
import { DEFAULT_SCALE_TOLERANCE, estimateScale, type ScaleOptions } from './scale.ts'
import { fixWalls, type AxisGuide, type DraftWall, type WallOptions } from './walls.ts'

type RoomType = Room['type']

export interface DraftOptions extends WallOptions, ChainOptions {
  /** 축척 무리의 허용 차이(ScaleOptions.tolerance). 맞춘 축척과 제안 축척의 비교(SCALE_DIFFERS)에도 쓴다. 기본 DEFAULT_SCALE_TOLERANCE */
  readonly scaleTolerance?: number
  /** 문·창 가운데가 벽 중심선에서 이만큼(mm)보다 멀면 붙이지 않는다. 벽 두께가 더 크면 두께를 쓴다. 기본 300 */
  readonly attachMm?: number
  /** 설비 기호가 방 이름과 부딪칠 때 신뢰도에 곱하는 값. 기본 0.5 */
  readonly conflictFactor?: number
}

export interface DraftInput {
  readonly scene: Scene
  readonly levelId: string
  /** Claude 응답. 이미 floorplanResponseSchema와 checkFloorplanResponse를 통과한 값 */
  readonly response: FloorplanResponse
  /** 응답 좌표가 가리키는 이미지 크기. 서버가 줄여 보냈으면 줄인 크기다. 배경 이미지 크기로 늘려 쓴다 */
  readonly image: ImageSize
  /** 사용자가 FP-3으로 축척을 맞췄는지. 맞췄으면 그 축척을 쓰고 제안은 비교로만 보인다 */
  readonly calibrated: boolean
  /** 제안 묶음 id. 주지 않으면 새로 만든다 */
  readonly id?: string
  readonly options?: DraftOptions
}

export type ScaleStatus =
  /** 사용자가 맞춘 축척을 썼다 */
  | 'calibrated'
  /** 치수로 낸 축척을 제안하고 그것으로 좌표를 바꿨다 */
  | 'suggested'
  /** 축척을 낼 수 없어 지금 배경의 축척을 썼다. FP-3 수동 축척을 안내한다 */
  | 'manual'

export interface DimensionResult {
  readonly id: string
  readonly text: string
  /** 읽은 값이나 계산한 값. 둘 다 없으면 null */
  readonly valueMm: number | null
  /** 사슬로 계산한 값이면 출처가 document다(FP-9) */
  readonly source: 'ai' | 'document'
  /** used: 축척에 썼다, mismatch: 다른 치수와 맞지 않는다, other: 그 밖 */
  readonly status: 'used' | 'mismatch' | 'other'
  readonly confidence: number
}

export type FloorplanNotice =
  | { readonly code: 'SCALE_MANUAL'; readonly reason: 'few' | 'disagree'; readonly message: string }
  | { readonly code: 'SCALE_DIFFERS'; readonly suggested: number; readonly current: number; readonly message: string }
  | { readonly code: 'DIMENSION_MISMATCH'; readonly dimension: string; readonly valueMm: number; readonly expectedMm: number; readonly message: string }
  | { readonly code: 'CHAIN_COMPUTED'; readonly chain: string; readonly dimension: string; readonly valueMm: number; readonly message: string }
  | { readonly code: 'CHAIN_MISMATCH' | 'CHAIN_INCOMPLETE'; readonly chain: string; readonly message: string }
  | { readonly code: 'WALL_DROPPED'; readonly walls: readonly number[]; readonly message: string }
  | { readonly code: 'OPENING_DROPPED'; readonly opening: number; readonly reason: 'NO_WALL' | 'OVERLAP' | 'TOO_NARROW'; readonly message: string }
  /** 이미 있는 사용자 벽과 같은 자리의 초안 벽에 붙을 문·창을 그 사용자 벽에 붙였다 */
  | { readonly code: 'OPENING_REATTACHED'; readonly opening: number; readonly wall: string; readonly message: string }
  | { readonly code: 'ROOM_FIXTURE_CONFLICT'; readonly room: number; readonly fixtureTypes: readonly RoomType[]; readonly message: string }
  | { readonly code: 'ROOM_DUPLICATE'; readonly room: number; readonly kept: number; readonly message: string }
  | { readonly code: 'ROOM_NOT_CLOSED'; readonly room: number; readonly message: string }

export interface FloorplanDraft {
  /** 응답 형식 판 번호 */
  readonly version: number
  /** 좌표를 바꿀 때 쓴 배경. 축척을 제안했으면 그 축척이 들어 있다 */
  readonly underlay: Underlay
  readonly scale: {
    readonly status: ScaleStatus
    /** 치수로 낸 축척. 낼 수 없었으면 없다 */
    readonly suggested?: number
    /** 좌표 변환에 쓴 축척 */
    readonly mmPerPixel: number
  }
  readonly dimensions: readonly DimensionResult[]
  readonly chains: readonly Omit<ChainResult, 'parts'>[]
  /** 장면 제안(M4-4). 새 벽·문·창·방·설비, 기존 방의 이름·종류, 맞추지 않은 축척 */
  readonly suggestions: SceneSuggestions
  /** 기존 벽·설비와 같은 자리라 '이미 있음'으로 보일 초안 벽·설비의 항목 id */
  readonly existing: readonly string[]
  /**
   * 기본으로 고르지 않을 항목 id: existing의 벽·설비, 그 벽에 붙은 문·창, 벽이 닫히지 않은 곳의 새 방.
   * 닫히지 않은 방은 적용하면 ROOM_NOT_ENCLOSED 오류가 생기므로 사용자가 직접 고르게 한다.
   * existing 벽에 붙을 문·창은 그 자리의 사용자 벽에 다시 붙여 고른 상태로 둔다(OPENING_REATTACHED).
   * 사용자 벽의 다른 문·창과 겹치면 같은 것을 이미 그렸다고 보고 초안 벽에 둔 채 여기에 넣는다.
   */
  readonly unselected: readonly string[]
  /**
   * 다른 모든 항목이 기대는 항목 id. 축척 제안('scale')이 여기 있으면 초안 좌표가 그 축척으로 계산된 것이라,
   * 화면은 이 항목을 빼면 초안이 배경과 어긋난다고 알려야 한다(M4-7).
   */
  readonly required: readonly string[]
  readonly notices: readonly FloorplanNotice[]
}

const DOOR_HEIGHT = 2100
const WINDOW = { height: 1200, sill: 900 }
const FIXTURES: Record<FixtureSymbol, { kind: Fixture['kind']; name: string; height: number }> = {
  toilet: { kind: 'toilet', name: '변기', height: 400 },
  washbasin: { kind: 'washbasin', name: '세면대', height: 850 },
  bathtub: { kind: 'bathtub', name: '욕조', height: 550 },
  shower: { kind: 'shower-partition', name: '샤워 부스', height: 2000 },
  'kitchen-sink': { kind: 'kitchen-counter', name: '싱크대', height: 850 },
  'kitchen-counter': { kind: 'kitchen-counter', name: '조리대', height: 850 },
  'tall-cabinet': { kind: 'tall-cabinet', name: '키큰장', height: 2100 },
  'built-in-storage': { kind: 'built-in-storage', name: '붙박이장', height: 2100 },
  other: { kind: 'other', name: '설비', height: 900 },
}
const ROOM_TYPE_NAMES: Record<RoomType, string> = {
  living: '거실', bedroom: '침실', kitchen: '주방', bathroom: '욕실', balcony: '발코니', entrance: '현관',
  utility: '다용도실', dressing: '드레스룸', study: '서재', shaft: '설비 공간', other: '기타',
}

/**
 * Claude의 평면도 인식 응답을 장면 제안으로 만든다(FP-4, FP-5, FP-9, RM-4). 순수 함수다.
 * 장면을 바꾸지 않는다. 사용자 값 보호는 M4-4 제안 모델이 적용할 때 한다.
 * 층이나 배경이 없으면 SceneError(NOT_FOUND)를 던진다.
 */
export function draftFloorplan(input: DraftInput): FloorplanDraft {
  const { scene, levelId, calibrated } = input
  const options = input.options ?? {}
  const level = scene.levels[levelId]
  if (!level || !Object.hasOwn(scene.levels, levelId)) throw new SceneError('NOT_FOUND', `층 ${levelId}가 없습니다`)
  const current = level.underlay
  if (!current) throw new SceneError('NOT_FOUND', '평면도 배경을 먼저 깔아 주세요')
  // 읽은 글자는 알림 문장, 근거, 방 이름으로 사용자에게 보인다. 숨은·방향 문자를 처음 한 번 지운다.
  const response = cleanReadText(toUnderlayPixels(input.response, input.image, current))
  const notices: FloorplanNotice[] = []
  const drafts: SuggestionDraft[] = []

  // 축척(FP-5)
  const scaleOptions: ScaleOptions = options.scaleTolerance === undefined ? {} : { tolerance: options.scaleTolerance }
  const estimate = estimateScale(response.dimensions, scaleOptions)
  const suggested = estimate.ok && underlaySchema.safeParse({ ...current, mmPerPixel: estimate.mmPerPixel }).success
    ? estimate.mmPerPixel : undefined
  const status: ScaleStatus = calibrated ? 'calibrated' : suggested !== undefined ? 'suggested' : 'manual'
  const mmPerPixel = status === 'suggested' ? suggested! : current.mmPerPixel
  const underlay: Underlay = { ...current, mmPerPixel }
  const toPlan = (p: Point) => underlayToPlan(underlay, p)
  const scaleKnown = status !== 'manual'
  if (suggested === undefined) {
    const reason = estimate.ok ? 'disagree' : estimate.reason
    if (!calibrated) {
      notices.push({
        code: 'SCALE_MANUAL', reason,
        message: reason === 'few'
          ? '읽은 치수가 2개 미만이라 축척을 제안하지 않았습니다. 두 점과 실제 거리로 축척을 맞춰 주세요.'
          : '읽은 치수가 서로 맞지 않아 축척을 제안하지 않았습니다. 두 점과 실제 거리로 축척을 맞춰 주세요.',
      })
    }
  } else if (calibrated && Math.abs(suggested - current.mmPerPixel) > (options.scaleTolerance ?? DEFAULT_SCALE_TOLERANCE) * current.mmPerPixel) {
    notices.push({
      code: 'SCALE_DIFFERS', suggested, current: current.mmPerPixel,
      message: `맞춘 축척(${round3(current.mmPerPixel)}mm/픽셀)이 치수로 낸 축척(${round3(suggested)}mm/픽셀)과 다릅니다.`,
    })
  } else if (!calibrated) {
    const used = response.dimensions.filter((d) => estimate.ok && estimate.used.includes(d.id))
    drafts.push({
      // 맞추지 않은 배경의 축척은 깔 때 넣은 어림값이라 '직접 정한 값'으로 다루지 않는다(기본으로 고른 상태).
      type: 'update', id: 'scale', kind: 'levels', target: levelId, field: 'underlay', value: underlay, assumed: true,
      source: 'document', confidence: median(used.map((d) => d.confidence)),
      evidence: { imageId: current.imageId, text: cutText(used.map((d) => d.text).join(', '), 1000) },
    })
  }
  const mismatched = new Map((estimate.ok ? estimate.mismatches : []).map((m) => [m.id, m]))
  for (const m of mismatched.values()) {
    const d = response.dimensions.find((x) => x.id === m.id)!
    notices.push({
      code: 'DIMENSION_MISMATCH', dimension: m.id, valueMm: d.valueMm!, expectedMm: m.expectedMm,
      message: `치수 '${d.text}'가 다른 치수와 맞지 않습니다(도면 길이로는 약 ${m.expectedMm}mm).`,
    })
  }

  // 치수 사슬(FP-9)
  const chains = checkChains(response.dimensions, scaleKnown ? mmPerPixel : undefined, options)
  const computed = new Map<string, number>()
  const guides: AxisGuide[] = []
  for (const chain of chains) {
    if (chain.status === 'computed') {
      computed.set(chain.computed!.id, chain.computed!.valueMm)
      notices.push({
        code: 'CHAIN_COMPUTED', chain: chain.chain, dimension: chain.computed!.id, valueMm: chain.computed!.valueMm,
        message: `가려진 치수를 ${chain.computed!.valueMm}mm로 계산했습니다.`,
      })
    } else if (chain.status === 'mismatch' || chain.status === 'incomplete') {
      notices.push({
        code: chain.status === 'mismatch' ? 'CHAIN_MISMATCH' : 'CHAIN_INCOMPLETE', chain: chain.chain,
        message: `치수 사슬을 계산하지 않았습니다: ${chain.message ?? ''}`,
      })
    }
  }
  if (scaleKnown) guides.push(...combineGuides(chains, toPlan, options.mergeMm ?? 200))
  const dimensions: DimensionResult[] = response.dimensions.map((d) => ({
    id: d.id, text: d.text, valueMm: d.valueMm ?? computed.get(d.id) ?? null,
    source: computed.has(d.id) ? 'document' : 'ai',
    status: estimate.ok && estimate.used.includes(d.id) ? 'used' : mismatched.has(d.id) ? 'mismatch' : 'other',
    confidence: d.confidence,
  }))

  // 벽(FP-4)
  const fixed = fixWalls(
    response.walls.map((w, i) => ({
      start: toPlan(w.start), end: toPlan(w.end), thickness: wallThickness(w.thickness * mmPerPixel),
      confidence: w.confidence, sources: [i],
    })),
    guides, options,
  )
  if (fixed.dropped.length > 0) {
    notices.push({ code: 'WALL_DROPPED', walls: fixed.dropped, message: `너무 짧은 벽 ${fixed.dropped.length}개를 버렸습니다.` })
  }
  const walls = fixed.walls
  const wallKey = (i: number) => `wall-${i}`
  const existing: string[] = []
  /** existing 초안 벽 번호 → 같은 자리의 사용자 벽 */
  const sameAs = new Map<number, Wall>()
  const userWalls = Object.values(scene.walls).filter((w) => w.levelId === levelId)
  walls.forEach((w, i) => {
    const key = wallKey(i)
    const reading = response.walls[w.sources[0]!]!
    drafts.push({
      type: 'add', id: key, kind: 'walls', key,
      entity: { levelId, start: w.start, end: w.end, thickness: w.thickness },
      source: 'ai', confidence: w.confidence, evidence: { imageId: current.imageId, region: [reading.start, reading.end] },
    })
    const near = Math.max(w.thickness, options.mergeMm ?? 200) / 2
    const same = userWalls.find((u) => distanceToSegment(w.start, u) <= near && distanceToSegment(w.end, u) <= near)
    if (same) {
      existing.push(key)
      sameAs.set(i, same)
    }
  })

  // 문·창
  drafts.push(...placeOpenings(scene, response, walls, wallKey, (i) => sameAs.get(i), toPlan, mmPerPixel, level.ceilingHeight, options, notices, current.imageId))

  // 방(RM-4)과 설비
  const faces = computeTopology(walls.map((w, i) => ({ id: wallKey(i), start: w.start, end: w.end, thickness: w.thickness }))).faces
  const faceOf = (p: Point) => faces.find((f) => faceContains(f, p))
  const fixtures = response.fixtures.map((f, i) => {
    const corner = toPlan({ x: f.box.x, y: f.box.y })
    const far = toPlan({ x: f.box.x + f.box.width, y: f.box.y + f.box.height })
    const center = { x: (corner.x + far.x) / 2, y: (corner.y + far.y) / 2 }
    return { reading: f, index: i, center, width: far.x - corner.x, depth: far.y - corner.y, face: faceOf(center) }
  })
  const userFixtures = Object.values(scene.fixtures).filter((x) => x.levelId === levelId)
  for (const f of fixtures) {
    const spec = FIXTURES[f.reading.kind]
    const key = `fixture-${f.index}`
    // 같은 종류의 설비가 이미 그 자리(가운데가 이 상자 안)에 있으면 다시 인식한 것으로 보고 고르지 않는다.
    if (userFixtures.some((x) => x.kind === spec.kind
      && Math.abs(x.position.x - f.center.x) <= Math.abs(f.width) / 2 && Math.abs(x.position.y - f.center.y) <= Math.abs(f.depth) / 2)) {
      existing.push(key)
    }
    drafts.push({
      type: 'add', id: key, kind: 'fixtures', key,
      entity: {
        levelId, name: spec.name, kind: spec.kind, rotation: 0,
        position: { ...roundPoint(f.center), elevation: 0 },
        size: { width: atLeast(f.width, 1), depth: atLeast(f.depth, 1), height: spec.height },
      },
      source: 'ai', confidence: f.reading.confidence,
      evidence: { imageId: current.imageId, region: boxRegion(f.reading.box) },
    })
  }
  const unclosed: string[] = []
  drafts.push(...placeRooms(scene, levelId, response, toPlan, faceOf, fixtures, options, notices, current.imageId, unclosed))

  return {
    version: FLOORPLAN_RESPONSE_VERSION,
    underlay,
    scale: { status, mmPerPixel, ...(suggested !== undefined && { suggested }) },
    dimensions,
    chains: chains.map(({ parts: _, ...rest }) => rest),
    suggestions: createSceneSuggestions(scene, { ...(input.id !== undefined && { id: input.id }), items: drafts }),
    existing,
    unselected: [...existing, ...openingsOn(drafts, new Set(existing)), ...unclosed],
    required: drafts.some((d) => d.id === 'scale') ? ['scale'] : [],
    notices,
  }
}

/** walls의 초안 벽에 붙은 문·창 항목 id */
const openingsOn = (drafts: readonly SuggestionDraft[], walls: ReadonlySet<string>) =>
  drafts.filter((d) => d.type === 'add' && d.kind === 'openings' && walls.has(d.refs?.wallId ?? '')).map((d) => d.id!)

/** 처음 보일 때 고른 상태일 항목 id. M4-4의 기본 선택(reviewSceneSuggestions의 selected)에서 unselected를 뺀다. */
export function defaultSelection(scene: Scene, draft: Pick<FloorplanDraft, 'suggestions' | 'unselected'>): string[] {
  const skip = new Set(draft.unselected)
  return reviewSceneSuggestions(scene, draft.suggestions)
    .filter((r) => r.selected && !skip.has(r.item.id))
    .map((r) => r.item.id)
}

const round3 = (n: number) => Math.round(n * 1000) / 1000
const roundPoint = (p: Point): Point => ({ x: Math.round(p.x) + 0, y: Math.round(p.y) + 0 })
const atLeast = (n: number, min: number) => Math.max(min, Math.round(n))
const median = (values: readonly number[]) => {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length / 2
  return sorted.length % 2 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}
/** 벽 두께는 10mm 단위로, 50~1000mm 안으로 */
const wallThickness = (mm: number) => Math.min(1000, Math.max(50, Math.round(mm / 10) * 10))
const boxRegion = (b: { x: number; y: number; width: number; height: number }): Point[] => [
  { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
]

/** 응답의 읽은 글자(치수, 방 이름)를 한 줄 글로 정리한다. 남는 글자가 없으면 빈 문자열이다. */
function cleanReadText(response: FloorplanResponse): FloorplanResponse {
  const clean = (text: string) => cleanText(text, RECOGNITION_LIMITS.text) ?? ''
  return {
    ...response,
    dimensions: response.dimensions.map((d) => ({ ...d, text: clean(d.text) })),
    rooms: response.rooms.map((r) => ({ ...r, text: clean(r.text) })),
  }
}

/** 응답 좌표를 배경 이미지의 픽셀 좌표로 늘린다. 축마다 따로 늘린다. */
function toUnderlayPixels(response: FloorplanResponse, image: ImageSize, underlay: Underlay): FloorplanResponse {
  const fx = underlay.width / image.width
  const fy = underlay.height / image.height
  if (fx === 1 && fy === 1) return response
  const p = (q: Point) => ({ x: q.x * fx, y: q.y * fy })
  const along = (a: Point, b: Point) => Math.hypot((b.x - a.x) * fx, (b.y - a.y) * fy) / (Math.hypot(b.x - a.x, b.y - a.y) || 1)
  return {
    dimensions: response.dimensions.map((d) => ({ ...d, start: p(d.start), end: p(d.end) })),
    // 두께는 벽에 수직인 방향의 길이라, 벽 방향과 수직인 방향의 배율을 쓴다.
    walls: response.walls.map((w) => ({
      ...w, start: p(w.start), end: p(w.end),
      thickness: w.thickness * along({ x: 0, y: 0 }, { x: -(w.end.y - w.start.y), y: w.end.x - w.start.x }),
    })),
    openings: response.openings.map((o) => ({
      ...o, center: p(o.center), hinge: o.hinge && p(o.hinge), opensToward: o.opensToward && p(o.opensToward),
      // 폭이 어느 방향인지 아직 모르므로 두 배율의 기하 평균을 쓴다. 벽에 붙인 뒤에는 벽 방향으로 다시 재지 않는다.
      width: o.width * Math.sqrt(fx * fy),
    })),
    rooms: response.rooms.map((r) => ({ ...r, at: p(r.at) })),
    fixtures: response.fixtures.map((f) => ({
      ...f, box: { x: f.box.x * fx, y: f.box.y * fy, width: f.box.width * fx, height: f.box.height * fy },
    })),
  }
}

/** 맞는 치수 사슬의 경계(평면 좌표). 도면에서 짚은 경계와의 차이 제곱합이 가장 작게 시작점을 정한다. */
function chainGuides(chain: ChainResult, toPlan: (p: Point) => Point): AxisGuide[] {
  const { axis } = chain
  const parts = chain.parts!
  const lo = (d: DimensionReading) => Math.min(toPlan(d.start)[axis], toPlan(d.end)[axis])
  const hi = (d: DimensionReading) => Math.max(toPlan(d.start)[axis], toPlan(d.end)[axis])
  const measured = [lo(parts[0]!.reading)]
  for (let i = 1; i < parts.length; i++) measured.push((hi(parts[i - 1]!.reading) + lo(parts[i]!.reading)) / 2)
  measured.push(hi(parts.at(-1)!.reading))
  const cumulative = [0]
  for (const part of parts) cumulative.push(cumulative.at(-1)! + part.valueMm)
  const origin = measured.reduce((s, m, i) => s + m - cumulative[i]!, 0) / measured.length
  return cumulative.map((c) => ({ axis, value: origin + c }))
}

/**
 * 여러 사슬의 경계를 합친다. 사슬마다 시작점을 따로 정하면 같은 벽을 가리키는 경계가 몇 mm씩 어긋나므로,
 * 나머지가 많은 사슬부터 두고 뒤의 사슬은 앞 경계와 가까운 경계들이 겹치도록 통째로 민다.
 */
function combineGuides(chains: readonly ChainResult[], toPlan: (p: Point) => Point, tolerance: number): AxisGuide[] {
  const guides: AxisGuide[] = []
  const usable = chains.filter((c) => c.parts).sort((a, b) => b.parts!.length - a.parts!.length)
  for (const chain of usable) {
    const own = chainGuides(chain, toPlan)
    const offsets = own.flatMap((g) => {
      const near = guides.filter((h) => h.axis === g.axis && Math.abs(h.value - g.value) <= tolerance)
        .sort((a, b) => Math.abs(a.value - g.value) - Math.abs(b.value - g.value))[0]
      return near ? [near.value - g.value] : []
    })
    const shift = offsets.length > 0 ? offsets.reduce((s, o) => s + o, 0) / offsets.length : 0
    guides.push(...own.map((g) => ({ axis: g.axis, value: g.value + shift })))
  }
  return guides
}

function placeOpenings(
  scene: Scene, response: FloorplanResponse, walls: readonly DraftWall[], wallKey: (i: number) => string,
  userWallOf: (i: number) => Wall | undefined,
  toPlan: (p: Point) => Point, mmPerPixel: number, ceiling: number, options: DraftOptions,
  notices: FloorplanNotice[], imageId: string,
): SuggestionDraft[] {
  const attach = options.attachMm ?? 300
  /** wall: 겹침을 따질 벽(초안 벽 key 또는 사용자 벽 id) */
  const placed: { index: number; wall: string; from: number; to: number; draft: SuggestionDraft; confidence: number; user?: true }[] = []
  response.openings.forEach((o, index) => {
    const center = toPlan(o.center)
    const nearest = walls
      .map((w, i) => ({ w, i, gap: distanceToSegment(center, w) }))
      .filter(({ w, gap }) => gap <= Math.max(attach, w.thickness))
      .sort((a, b) => a.gap - b.gap)[0]
    if (!nearest) {
      notices.push({ code: 'OPENING_DROPPED', opening: index, reason: 'NO_WALL', message: '붙일 벽이 없어 문·창 하나를 버렸습니다.' })
      return
    }
    const kind: Opening['kind'] = o.kind
    const window = kind === 'window'
    const sillHeight = window ? Math.min(WINDOW.sill, Math.max(0, ceiling - WINDOW.height)) : 0
    const height = Math.max(1, Math.min(window ? WINDOW.height : DOOR_HEIGHT, ceiling - sillHeight))
    /** 벽 위의 자리. 벽이 짧아 폭이 들어가지 않으면 null */
    const fit = (line: Pick<Wall, 'start' | 'end'>) => {
      const length = distance(line.start, line.end)
      // 반올림한 위치를 벽에 다시 투영해도 벽 끝을 넘지 않도록 양쪽에 1mm씩 남긴다.
      // 문·창 폭은 10mm 단위로 둔다(도면 표기와 제품 치수가 그렇다).
      const width = Math.min(Math.round((o.width * mmPerPixel) / 10) * 10, Math.floor(length) - 2)
      if (width < MIN_OPENING_WIDTH) return null
      const dx = (line.end.x - line.start.x) / length
      const dy = (line.end.y - line.start.y) / length
      const t = (center.x - line.start.x) * dx + (center.y - line.start.y) * dy
      const middle = Math.min(Math.max(t, Math.ceil(width / 2) + 1), length - Math.floor(width / 2) - 1)
      const at = roundPoint({ x: line.start.x + dx * middle, y: line.start.y + dy * middle })
      let swing: Opening['swing']
      if (kind === 'door' && o.hinge && o.opensToward) {
        const hinge = toPlan(o.hinge)
        const toward = toPlan(o.opensToward)
        const hingeAt = (hinge.x - line.start.x) * dx + (hinge.y - line.start.y) * dy
        // 화면 좌표(y 아래)에서 벽 방향과의 외적이 양수면 진행 방향의 오른쪽이다(wallOutline과 같은 기준).
        const cross = dx * (toward.y - at.y) - dy * (toward.x - at.x)
        swing = { hinge: hingeAt < middle ? 'start' : 'end', side: cross > 0 ? 'right' : 'left' }
      }
      return { width, at, middle, swing, from: middle - Math.ceil(width / 2), to: middle + Math.floor(width / 2) }
    }
    const key = `opening-${index}`
    const made = { source: 'ai' as const, confidence: o.confidence, evidence: { imageId, region: [o.center] } }
    // 사용자 벽과 같은 자리의 초안 벽이면 사용자 벽에 붙인다. 그 벽의 다른 문·창과 겹치지 않을 때만이다.
    const user = userWallOf(nearest.i)
    const onUser = user && distanceToSegment(center, user) <= Math.max(attach, user.thickness) ? fit(user) : null
    if (user && onUser && freeSpans(scene, user, { sillHeight, height })
      .some((span) => span.from - TOLERANCE <= onUser.from && onUser.to <= span.to + TOLERANCE)) {
      placed.push({
        index, wall: user.id, user: true, from: onUser.from, to: onUser.to, confidence: o.confidence,
        draft: {
          type: 'add', id: key, kind: 'openings', key,
          entity: { position: { wallId: user.id, ...onUser.at }, kind, width: onUser.width, height, sillHeight, ...(onUser.swing && { swing: onUser.swing }) },
          ...made,
        },
      })
      return
    }
    const onDraft = fit(nearest.w)
    if (!onDraft) {
      notices.push({ code: 'OPENING_DROPPED', opening: index, reason: 'TOO_NARROW', message: '벽이 짧아 문·창 하나를 버렸습니다.' })
      return
    }
    placed.push({
      index, wall: wallKey(nearest.i), from: onDraft.from, to: onDraft.to, confidence: o.confidence,
      draft: {
        type: 'add', id: key, kind: 'openings', key,
        entity: { position: { wallId: '', ...onDraft.at }, kind, width: onDraft.width, height, sillHeight, ...(onDraft.swing && { swing: onDraft.swing }) },
        refs: { wallId: wallKey(nearest.i) },
        ...made,
      },
    })
  })
  // 같은 벽에서 겹친 문·창은 신뢰도가 높은 것만 남긴다.
  const kept: typeof placed = []
  for (const p of [...placed].sort((a, b) => b.confidence - a.confidence || a.index - b.index)) {
    if (kept.some((k) => k.wall === p.wall && k.from < p.to && p.from < k.to)) {
      notices.push({ code: 'OPENING_DROPPED', opening: p.index, reason: 'OVERLAP', message: '다른 문·창과 겹쳐 하나를 버렸습니다.' })
      continue
    }
    kept.push(p)
    if (p.user) notices.push({ code: 'OPENING_REATTACHED', opening: p.index, wall: p.wall, message: '이미 그린 벽에 문·창 하나를 붙였습니다.' })
  }
  return kept.sort((a, b) => a.index - b.index).map((k) => k.draft)
}

function placeRooms(
  scene: Scene, levelId: string, response: FloorplanResponse, toPlan: (p: Point) => Point,
  faceOf: (p: Point) => Face | undefined,
  fixtures: readonly { reading: { kind: FixtureSymbol }; face: Face | undefined }[], options: DraftOptions,
  notices: FloorplanNotice[], imageId: string, unclosed: string[],
): SuggestionDraft[] {
  const factor = options.conflictFactor ?? 0.5
  const existingRegions = roomRegions(scene, levelId).regions
  const existingRooms = Object.values(scene.rooms).filter((r) => r.levelId === levelId)
  const drafts: SuggestionDraft[] = []
  const claimed = new Map<Face | string, number>()
  // 한 영역에 이름이 여럿이면 신뢰도가 높은 이름이 자리를 차지한다.
  const order = response.rooms.map((r, i) => ({ r, i })).sort((a, b) => b.r.confidence - a.r.confidence || a.i - b.i)
  for (const { r, i } of order) {
    const anchor = roundPoint(toPlan(r.at))
    const face = faceOf(anchor)
    const match = matchRoomName(r.text)
    // 사전에 있으면 사전을, 없으면 Claude가 짐작한 종류를 쓴다.
    const type: RoomType = match?.type ?? r.type
    const hints = [...new Set(fixtures
      .filter((f) => face !== undefined && f.face === face)
      .map((f) => roomTypeOfFixture(f.reading.kind))
      .filter((t): t is RoomType => t !== null))]
    const existing = existingRooms.find((room) => {
      const region = existingRegions.get(room.id)
      return region ? faceContains(region, anchor) : false
    }) ?? (face && existingRooms.find((room) => faceContains(face, room.anchor)))
    const name = displayRoomName(r.text) || ROOM_TYPE_NAMES[type]
    const claim = existing?.id ?? face ?? `label-${i}`
    const kept = claimed.get(claim)
    if (kept !== undefined) {
      notices.push({ code: 'ROOM_DUPLICATE', room: i, kept, message: `'${name}'는 같은 방의 다른 이름이라 쓰지 않았습니다.` })
      continue
    }
    claimed.set(claim, i)
    let confidence = r.confidence
    if (hints.length > 0 && !hints.includes(type)) {
      confidence *= factor
      notices.push({
        code: 'ROOM_FIXTURE_CONFLICT', room: i, fixtureTypes: hints,
        message: `'${name}' 안의 설비 기호(${hints.map((t) => ROOM_TYPE_NAMES[t]).join(', ')})와 맞지 않아 신뢰도를 낮췄습니다.`,
      })
    }
    if (!face && !existing) {
      notices.push({ code: 'ROOM_NOT_CLOSED', room: i, message: `'${name}' 둘레의 벽이 닫히지 않았습니다.` })
    }
    const made = { source: 'ai' as const, confidence, evidence: { imageId, region: [r.at], text: r.text } }
    if (existing) {
      drafts.push(
        { type: 'update', id: `room-${i}-name`, kind: 'rooms', target: existing.id, field: 'name', value: name, ...made },
        { type: 'update', id: `room-${i}-type`, kind: 'rooms', target: existing.id, field: 'type', value: type, ...made },
      )
    } else {
      const key = `room-${i}`
      if (!face) unclosed.push(key)
      drafts.push({ type: 'add', id: key, kind: 'rooms', key, entity: { levelId, name, type, anchor }, ...made })
    }
  }
  return drafts.sort((a, b) => (a.id ?? '').localeCompare(b.id ?? '', 'en', { numeric: true }))
}
