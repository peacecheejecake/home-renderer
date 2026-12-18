import {
  SceneError, TOLERANCE, addEntity, applyChanges, attachToWall, calibrateUnderlay, distance,
  distanceToSegment, drawLine, findEntity, fitOpening, freeSpans, innerLengthEnd, joinOpenEnds, joinPoint, lineSnapTargets, linesPushedTogether,
  lockDrag, moveCorner, moveLine, moveWithStacked, openingPosition, openingSpan, placeBeside, placeFurniture, planToUnderlay, pushWalls,
  removeEntity, resizeOpening, roomRegions, roundPoint, sceneSnapLines, settleRooms, snapBody, snapLines, snapPoint, snapToGrid, snapValue,
  stackElevation, stackedOn, unitVector, updateEntity, validateScene, visibleWallFaces, wallHeight, wallLengths,
  type AxisLock, type BodySide, type Change, type Divider, type ElementRef, type Fixture, type FurnitureVersion, type Issue, type IssueCode,
  type LineKind, type LineRef, type Opening, type Placement, type Point, type PointSnap, type Scene, type Size, type SnapGuide,
  type SnapSettings, type SnapType, type Wall, type WallFacePiece, type WallLengths, type WallSide,
} from '@home-renderer/scene-core'
import { fixtureCatalog, openingCatalog, withParticle, type FixtureKind, type OpeningKind } from './catalog.ts'

/**
 * 입력 하나를 장면의 변경으로 바꾸는 순수 함수들. 끄는 동안에는 미리보기로, 놓을 때는 결과로 같은 계산을 쓴다.
 * 넘겨받은 장면에서 매번 처음부터 계산하므로, 조작 중에 장면이 바뀌어도 낡은 값이 섞이지 않는다.
 */

export interface EditContext {
  scene: Scene
  levelId: string
  snap: SnapSettings
  /** 맞춤 거리(mm). 화면 거리를 배율로 나눈 값이다. */
  reach: number
  /** 설비와 가구를 끌 때 고정할 방향. 없으면 고정하지 않는다. */
  lock?: AxisLock | undefined
  /** 설비와 가구를 옮기거나 돌릴 때 위에 얹힌 가구를 함께 옮길지. 기본은 함께 옮긴다. */
  carry?: boolean | undefined
}

export interface Measure {
  at: Point
  text: string
  /** 길이를 잰 기준. 글자 위에 작게 쓴다. */
  note?: string
}

export interface Edit {
  /** 실행 취소 목록 등에 보여줄 이름 */
  label: string
  /** 문제가 있으면 비어 있다. */
  changes: Change[]
  /** 적용할 수 없는 이유 */
  problem: string | null
  /** 가려던 곳까지 가지 못하고 갈 수 있는 데까지만 간 이유. 변경은 그대로 적용할 수 있다. */
  notice: string | null
  /** 지금 옮기고 있는 벽과 경계선. 한 줄로 이어져 함께 움직이는 것도 들어 있다. */
  moving: readonly LineRef[]
  guides: SnapGuide[]
  /** 맞춰진 점과 종류 */
  mark: { point: Point; type: SnapType | null } | null
  /** 손가락에 가려지기 쉬운, 지금 맞추고 있는 점 */
  focus: Point | null
  measures: Measure[]
  /** 지금 상태를 한 줄로 쓴 것 */
  caption: string
  /** 적용할 수 없을 때 표시할, 옮기려던 선 */
  ghost: SnapGuide | null
  /** 적용한 뒤 선택할 요소 */
  select?: ElementRef
}

/** 끌 수 있는 것. 점이 아니라 요소와 부위로 가리켜, 끄는 중에 장면이 바뀌어도 따라간다. */
export type Target =
  | { type: 'line'; kind: LineKind; id: string }
  | { type: 'corner'; kind: LineKind; id: string; end: 'start' | 'end' }
  | { type: 'opening'; id: string }
  | { type: 'opening-end'; id: string; end: 'start' | 'end' }
  | { type: 'fixture'; id: string }
  | { type: 'fixture-side'; id: string; side: 'left' | 'right' | 'front' | 'back' }
  | { type: 'fixture-rotate'; id: string }
  | { type: 'placement'; id: string }
  /** 빈 공간만 크기를 바꾼다. 가구의 크기는 사본이 정한다. */
  | { type: 'placement-side'; id: string; side: BodySide }
  | { type: 'placement-rotate'; id: string }
  | { type: 'underlay' }

export const lineLabel: Record<LineKind, string> = { walls: '벽', dividers: '경계선' }
export const formatLength = (mm: number) => `${Math.round(mm).toLocaleString('ko-KR')}mm`

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
const plus = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y })
const times = (a: Point, t: number): Point => ({ x: a.x * t, y: a.y * t })
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
const mid = (a: Point, b: Point) => times(plus(a, b), 0.5)
const unit = (a: Point, b: Point) => times(minus(b, a), 1 / (distance(a, b) || 1))
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y

const edit = (label: string, changes: Change[], rest: Partial<Edit> = {}): Edit => ({
  label, changes, problem: null, notice: null, moving: [], guides: [], mark: null, focus: null, measures: [], caption: '', ghost: null, ...rest,
})
const refuse = (base: Edit, problem: string): Edit => ({ ...base, changes: [], problem, measures: [] })

/** pushWalls가 거절하는 이유들 */
const pushReasons: [RegExp, string][] = [
  [/에 걸립니다/, '다른 벽이나 경계선에 걸립니다.'],
  [/끝을 (지나칩|벗어납)니다|이어져 있던 벽을 벗어납니다/, '이어진 벽의 끝을 지나치게 됩니다.'],
  [/길이가 남지 않습니다/, '벽의 길이가 남지 않습니다.'],
  [/에 부딪힙니다/, '따라 늘어나는 벽이 다른 벽에 부딪힙니다.'],
  [/모두 덮습니다/, '따라 늘어나는 벽이 경계선을 모두 덮습니다.'],
  [/떨어집니다/, '이어진 벽이 떨어지게 됩니다.'],
]

/** 명령이 거절한 이유를 화면에 쓸 말로 바꾼다. 명령의 오류 글에는 검사 결과가 그대로 들어 있어 보여주기 어렵다. */
function attempt(base: Edit, run: () => Change[]): Edit {
  try {
    return { ...base, changes: run() }
  } catch (error) {
    if (!(error instanceof SceneError)) throw error
    if (error.code === 'NOT_FOUND') return refuse(base, '대상이 없어져 적용할 수 없습니다.')
    const pushed = pushReasons.find(([pattern]) => pattern.test(error.message))
    if (pushed) return refuse(base, pushed[1])
    return refuse(base, error.message.includes('길이가 0')
      ? '선의 길이가 0이 됩니다.' : '위치나 크기가 쓸 수 있는 범위를 벗어납니다.')
  }
}

const reasons: Partial<Record<IssueCode, string>> = {
  ZERO_LENGTH: '선의 길이가 0이 됩니다.',
  OVERLAPPING_LINES: '다른 벽이나 경계선과 같은 자리에 겹칩니다.',
  OPENING_OUTSIDE_WALL: '문이나 창이 벽 밖으로 나가게 됩니다.',
  OPENINGS_OVERLAP: '문이나 창이 서로 겹치게 됩니다.',
  ROOM_NOT_ENCLOSED: '방이 닫히지 않게 됩니다.',
  ROOMS_SHARE_REGION: '나뉘어 있던 방이 합쳐집니다.',
}

const issueCache = new WeakMap<Scene, Set<string>>()
const issueKey = ({ code, targets }: Issue) => `${code} ${targets.map((t) => t.id).sort().join(' ')}`
function issuesOf(scene: Scene): Set<string> {
  let keys = issueCache.get(scene)
  if (!keys) issueCache.set(scene, (keys = new Set(validateScene(scene).map(issueKey))))
  return keys
}

/** 변경이 새로 일으키는 구조 문제. 전부터 있던 문제 때문에 고치지 못하게 되는 일은 없어야 한다. */
export function findProblem(scene: Scene, changes: readonly Change[]): string | null {
  if (changes.length === 0) return null
  const after = applyChanges(scene, changes)
  for (const change of changes) {
    if (change.type !== 'patch' || (change.kind !== 'walls' && change.kind !== 'dividers')) continue
    const line = findEntity(after, change.kind, change.id)
    // 이보다 짧은 선은 영역 계산에서 없는 것으로 다뤄진다.
    if (line && distance(line.start, line.end) <= TOLERANCE) return reasons.ZERO_LENGTH!
  }
  const before = issuesOf(scene)
  for (const issue of validateScene(after)) {
    const reason = reasons[issue.code]
    if (reason && !before.has(issueKey(issue))) return reason
  }
  return null
}

const checked = (scene: Scene, result: Edit): Edit => {
  const problem = result.problem ?? findProblem(scene, result.changes)
  return problem ? refuse(result, problem) : result
}

const linesOf = (scene: Scene, levelId: string): (Wall | Divider)[] =>
  [...Object.values(scene.walls), ...Object.values(scene.dividers)].filter((l) => l.levelId === levelId)

/** 변경으로 옮겨진 벽의 길이 표시. skip의 선은 길이가 그대로면 뺀다. */
function changedLengths(scene: Scene, changes: readonly Change[], skip: readonly LineRef[] = []): Measure[] {
  const after = applyChanges(scene, changes)
  const ids = new Set(changes.flatMap((c) => (c.type === 'patch' && (c.kind === 'walls' || c.kind === 'dividers') ? [c.id] : [])))
  return [...ids].flatMap((id) => {
    const line = findEntity(after, 'walls', id) ?? findEntity(after, 'dividers', id)
    const old = findEntity(scene, 'walls', id) ?? findEntity(scene, 'dividers', id)
    const unchanged = line && old && Math.abs(distance(line.start, line.end) - distance(old.start, old.end)) < 1.5
    return line && !(unchanged && skip.some((l) => l.id === id)) ? [{
      at: mid(line.start, line.end), text: formatLength(distance(line.start, line.end)), ...('thickness' in line && { note: CENTER }),
    }] : []
  })
}

// ── 벽 길이의 기준 ──

/** 길이를 입력할 때의 기준. left와 right는 그리는 방향을 바라볼 때의 면이고, inner는 방 안쪽으로 보이는 면을 고른다. */
export type LengthBasis = 'center' | 'inner' | WallSide

const CENTER = '중심선'
const opposite = (side: WallSide): WallSide => (side === 'left' ? 'right' : 'left')

/** 벽의 한쪽 면이 화면에서 어느 쪽인지. 양쪽 면의 이름은 항상 반대다. */
export function sideName(start: Point, end: Point, side: WallSide): string {
  const sign = side === 'left' ? 1 : -1
  const [x, y] = [sign * (end.y - start.y), -sign * (end.x - start.x)]
  if (Math.abs(x) >= Math.abs(y)) return x < 0 ? '왼쪽 면' : '오른쪽 면'
  return y < 0 ? '위쪽 면' : '아래쪽 면'
}

/** 화면에 같은 숫자로 보이면 좌우를 나누어 쓰지 않는다. */
const sameLength = ({ left, right }: WallLengths) => Math.round(left.length) === Math.round(right.length)

/**
 * 중심선 길이와 안목 길이를 한 줄로 쓴 것. 좌우가 다르면 짧은 쪽부터 어느 면인지 함께 쓴다.
 * only를 주면 그 면만 쓴다. 그리는 동안에는 자리가 좁아 지금 재는 면만 보여준다.
 */
export function lengthsText(
  { start, end, thickness }: Pick<Wall, 'start' | 'end' | 'thickness'>, lengths: WallLengths, only?: WallSide,
): string {
  const shorter: WallSide = lengths.right.length <= lengths.left.length ? 'right' : 'left'
  const inner = sameLength(lengths) ? formatLength(lengths.left.length)
    : (only ? [only] : [shorter, opposite(shorter)]).map((side) => `${sideName(start, end, side)} ${formatLength(lengths[side].length)}`).join(', ')
  const open = lengths.open.start || lengths.open.end ? ` (열린 끝은 ${formatLength(thickness)} 벽으로 계산)` : ''
  return `${CENTER} ${formatLength(lengths.center)} · 안목 ${inner}${open}`
}

/**
 * 방 안쪽으로 볼 면. 이어 그린 선이 꺾여 온 쪽이 방 안쪽이다. 그래야 오목한 모서리를 지나도 면이 바뀌지 않는다.
 * 꺾인 적이 없으면 짧은 쪽이다. 모서리에서는 방 안쪽 면이 더 짧다.
 */
function innerSide(path: readonly Point[], toward: Point, lengths: WallLengths): WallSide {
  const points = [...path, toward]
  let turned = 0
  for (let i = 2; i < points.length; i++) {
    const [a, b] = [minus(points[i - 1]!, points[i - 2]!), minus(points[i]!, points[i - 1]!)]
    turned += Math.atan2(cross(a, b), dot(a, b))
  }
  if (Math.abs(turned) > 1e-3) return turned > 0 ? 'right' : 'left'
  return lengths.left.length < lengths.right.length ? 'left' : 'right'
}

// ── 벽과 경계선 그리기 ──

export interface DrawInput {
  kind: LineKind
  thickness: number
  /** 이어 그릴 점. 첫 점을 찍기 전이면 null */
  anchor: Point | null
  /** 닫을 수 있는 시작점. 두 구간 이상 그렸을 때만 있다. */
  start: Point | null
  /** 앞서 그린 구간의 방향(단위 벡터) */
  previous: Point | null
  raw: Point
  /** 숫자로 입력한 길이. 방향만 커서를 따른다. */
  length: number | null
  /** length의 기준이자 크게 보여줄 길이. 없으면 중심선이다. 경계선은 두께가 없어 항상 중심선이다. */
  basis?: LengthBasis
  /** 이어 그린 점들. 마지막이 anchor다. 방 안쪽이 어느 면인지 고를 때 쓴다. */
  path?: readonly Point[]
}

export interface DrawEdit extends Edit {
  point: Point
  closes: boolean
  /** 전부 기존 선과 겹쳐 새로 만들 것이 없는 경우 */
  covered: boolean
  /** 끝이 기존 벽이나 경계선에 닿았는지 */
  lands: boolean
  /** 그리는 벽의 중심선과 안목 길이. 경계선이거나 첫 점을 찍기 전이면 없다. */
  lengths: string | null
  /** 양쪽 면을 모두 쓴 것 */
  summary: string | null
  /** 안목 기준이면 길이를 잰 면 */
  face: SnapGuide | null
}

export const angleText = (a: Point, b: Point) => {
  const degrees = (Math.round((Math.atan2(b.y - a.y, b.x - a.x) * 1800) / Math.PI) / 10 + 360) % 360
  return `${degrees.toLocaleString('ko-KR')}°`
}

export function drawEdit(ctx: EditContext, input: DrawInput): DrawEdit {
  const { scene, levelId, snap, reach } = ctx
  const { kind, anchor, start, raw, length } = input
  const label = `${lineLabel[kind]} 그리기`
  const targets = lineSnapTargets(scene, levelId)
  const slanted = input.previous && input.previous.x !== 0 && input.previous.y !== 0 ? input.previous : null
  const found = snapPoint(raw, {
    ...targets,
    points: start ? [...targets.points, start] : targets.points,
    origins: anchor ? [anchor] : [],
    directions: slanted ? [slanted, { x: -slanted.y, y: slanted.x }] : [],
  }, length === null ? snap : { ...snap, grid: false }, reach)

  const basis = kind === 'walls' ? input.basis ?? 'center' : 'center'
  const sideFor = (end: Point, scene: Scene, ignore: readonly string[] = []): WallSide => (basis === 'left' || basis === 'right' ? basis
    : innerSide(input.path ?? [anchor!], end, wallLengths(scene, { levelId, start: anchor!, end, thickness: input.thickness }, ignore)))
  let point = found.point
  let typed: Point | null = null
  if (anchor && length !== null) {
    const toward = distance(found.point, anchor) > TOLERANCE ? found.point : raw
    const u = unit(anchor, toward)
    const wall = { levelId, start: anchor, thickness: input.thickness }
    typed = basis === 'center' ? roundPoint(plus(anchor, times(u, length)))
      : innerLengthEnd(scene, wall, u, sideFor(plus(anchor, times(u, length)), scene), length)
    point = typed
  }
  // 맞춤을 꺼도 시작점에서 벽 두께 안으로 돌아오면 닫는다. 눈에는 닫혀 보이는데 방이 열린 채 남는 일을 막는다.
  const returned = start !== null && distance(point, start) <= (kind === 'walls' ? input.thickness / 2 : TOLERANCE)
  point = returned ? { ...start } : joinPoint(scene, levelId, point, anchor)
  // 입력한 길이로 놓은 점은 맞춤의 결과가 아니다.
  const snapped: PointSnap = typed && !same(point, found.point) ? { point, type: null, guides: [] } : { ...found, point }
  const lands = linesOf(scene, levelId).some((l) => distanceToSegment(point, l) <= TOLERANCE)
  const closes = start !== null && distance(point, start) <= TOLERANCE
  const common = {
    point, closes, lands, covered: false, guides: snapped.guides, mark: { point, type: snapped.type }, focus: point,
    lengths: null, summary: null, face: null,
  }
  if (!anchor) return { ...edit(label, []), ...common }

  const line = { levelId, start: anchor, end: point }
  const drawn = (join: boolean) => checked(scene, attempt(edit(label, []), () => {
    if (kind === 'dividers') return settleRooms(scene, levelId, drawLine(scene, 'dividers', line))
    const changes = drawLine(scene, 'walls', { ...line, thickness: input.thickness })
    for (const id of join ? addedIds(changes) : []) changes.push(...joinOpenEnds(applyChanges(scene, changes), id))
    return settleRooms(scene, levelId, changes)
  }))
  // 열린 끝을 잇는 것은 덤이므로, 그 때문에 벽을 그리지 못하게 되면 잇지 않는다.
  const joined = drawn(true)
  const { changes, problem } = joined.problem ? drawn(false) : joined

  const angle = angleText(anchor, point)
  const ghost = { start: anchor, end: point }
  const matched = typed && !same(typed, point) ? ' (닿은 벽에 이어지도록 맞춤)' : ''
  const base = { ...edit(label, changes, { problem, ghost }), ...common, covered: !problem && changes.length === 0 }
  const size = formatLength(distance(anchor, point))
  const center: Measure = { at: mid(anchor, point), text: `${size} · ${angle}`, ...(kind === 'walls' && { note: CENTER }) }
  const show = (measure: Measure, caption: string, note = '') => ({
    caption: `${caption}, 각도 ${angle}${matched || note}`, measures: problem ? [] : [measure] })
  if (kind === 'dividers') return { ...base, ...show(center, `길이 ${size}`) }

  // 그린 벽에 이어진 열린 끝까지 반영된 장면에서 잰다.
  const after = applyChanges(scene, changes)
  const own = addedIds(changes)
  const wall = { ...line, thickness: input.thickness }
  const lengths = wallLengths(after, wall, own)
  const side = sideFor(point, after, own)
  const shown = { ...base, lengths: lengthsText(wall, lengths, side), summary: lengthsText(wall, lengths) }
  if (basis === 'center') return { ...shown, ...show(center, `길이 ${size}`) }
  const face = lengths[side]
  // 1mm 남짓은 좌표를 정수로 맞추면서 생긴다.
  const note = !matched && typed && Math.abs(face.length - length!) > 1.5 ? ' (닿은 벽에 이어지도록 맞춤)' : ''
  const where = sameLength(lengths) ? '' : `${sideName(anchor, point, side)} `
  return {
    ...shown, face: { start: face.start, end: face.end },
    ...show(
      { at: mid(face.start, face.end), text: `${formatLength(face.length)} · ${angle}`, note: `안목 ${where}`.trim() },
      `안목 ${where}${formatLength(face.length)}`, note),
  }
}

const addedIds = (changes: readonly Change[]) =>
  changes.flatMap((c) => (c.type === 'put' && c.kind === 'walls' ? [c.entity.id] : []))

// ── 벽과 경계선 옮기기 ──

const snapRank: (SnapType | null)[] = ['endpoint', 'intersection', 'line', 'axis', 'grid', null]

/**
 * 벽 하나를 끄는 동안 이어서 쓰는 계산. 같은 계산을 되풀이하지 않으려는 것일 뿐이라, 무엇을 먼저 계산했는지에 따라 결과가 달라지면 안 된다.
 * 어떤 자리에 놓을 수 없다는 것은 그 너머에 대해 아무것도 말해 주지 않으므로 한계는 기억하지 않는다.
 */
interface PushMemo {
  /** 옮길 거리별로 놓을 수 없는 이유. 놓을 수 있으면 null */
  problems: Map<number, string | null>
  /** 마지막으로 계산한 자리와 마지막으로 보여준 자리 */
  tried: Placed | null
  shown: Placed | null
}
interface Placed { delta: Point; result: Edit }
const pushMemos = new WeakMap<Scene, Map<string, PushMemo>>()
function pushMemo(scene: Scene, id: string): PushMemo {
  let memos = pushMemos.get(scene)
  if (!memos) pushMemos.set(scene, (memos = new Map()))
  let memo = memos.get(id)
  if (!memo) memos.set(id, (memo = { problems: new Map(), tried: null, shown: null }))
  return memo
}

/** 좌표를 mm로 맞추고 조금 어긋난 것을 봐주는 탓에, 갈 수 있는 길의 중간에도 1~3mm씩 안 되는 자리가 있다. 그보다 넓어야 막힌 것이다. */
const GAP = 4
/** 검사가 봐주는 만큼 물러나야 벽끼리 파묻히지 않고, 처음부터 막힌 벽이 1mm 옮겨지지 않는다. */
const STOP_MARGIN = 3

/**
 * 놓을 수 없는 size 대신 머물, 제자리와 size 사이의 거리. 제자리에서 2의 거듭제곱만큼씩 나아간다.
 * 밟는 자리가 size와 관계없이 정해져 있어, 막힌 뒤에 더 끌어도 벽이 흔들리지 않고 이미 계산한 자리를 다시 쓴다.
 */
function retreat(problemAt: (size: number) => string | null, size: number): { size: number; blocked: boolean } {
  const ahead = Array.from({ length: GAP }, (_, i) => i + 1)
  const isOpen = (t: number) => [0, ...ahead].some((d) => t + d < size && problemAt(t + d) === null)
  let free = 0
  for (let step = 2 ** Math.floor(Math.log2(Math.max(1, size))); step >= 1; step /= 2) {
    if (free + step < size && isOpen(free + step)) free += step
  }
  if (ahead.some((d) => problemAt(size + d) === null)) return { size: free, blocked: false }
  const back = Math.max(0, free - STOP_MARGIN)
  return { size: problemAt(back) === null ? back : free, blocked: true }
}

const settled = (result: Edit, reason: string, blocked: boolean): Edit => ({
  ...result, guides: [], mark: null, notice: `${reason} ${blocked ? '더 옮길 수 없습니다.' : '가장 가까운 자리에 놓습니다.'}`,
})

const countText = (lines: readonly LineRef[]) => (['walls', 'dividers'] as const)
  .map((kind) => ({ kind, count: lines.filter((l) => l.kind === kind).length }))
  .filter(({ count }) => count > 0).map(({ kind, count }) => `${lineLabel[kind]} ${count}개`).join('와 ')

function moveLineEdit(ctx: EditContext, kind: LineKind, id: string, from: Point, to: Point): Edit | null {
  const { scene, levelId, snap, reach } = ctx
  const line = findEntity(scene, kind, id)
  if (!line || line.levelId !== levelId) return null
  // 가로지르는 벽 없이 한 줄로 이어진 벽은 따로 옮기면 기울어지므로 함께 옮긴다.
  const moving: LineRef[] = kind === 'walls' && distance(line.start, line.end) > TOLERANCE
    ? linesPushedTogether(scene, [{ kind, id }]) : [{ kind, id }]
  const run = moving.map((l) => findEntity(scene, l.kind, l.id)!)
  const others = linesOf(scene, levelId).filter((l) => !moving.some((m) => m.id === l.id))
  const onRun = (p: Point) => run.some((l) => distanceToSegment(p, l) <= TOLERANCE)
  const attached = run.length > 1 || others.some((other) => onRun(other.start) || onRun(other.end)
    || [line.start, line.end].some((p) => distanceToSegment(p, other) <= TOLERANCE))
  const raw = minus(to, from)

  /** delta만큼 옮긴 결과 */
  const place = (delta: Point): Edit => {
    const moved = { start: plus(line.start, delta), end: plus(line.end, delta) }
    const base = edit(`${lineLabel[kind]} 옮기기`, [], {
      moving, ghost: moved, focus: mid(moved.start, moved.end),
      caption: `${moving.length > 1 ? `이어진 ${countText(moving)}가 함께 ` : ''}${formatLength(Math.hypot(delta.x, delta.y))} 이동`,
    })
    if (delta.x === 0 && delta.y === 0) return base
    const placed = (join: boolean) => checked(scene, attempt(base, () => {
      const changes = kind === 'walls' && attached ? pushWalls(scene, moving, delta, undefined, { measure: false }) : moveLine(scene, kind, id, delta)
      if (join) joinEnds(scene, levelId, moving, changes)
      return settleRooms(scene, levelId, changes)
    }))
    // 열린 끝을 잇는 것은 덤이므로, 그 때문에 벽을 옮기지 못하게 되면 잇지 않는다.
    const joined = placed(true)
    const result = joined.problem && kind === 'walls' ? placed(false) : joined
    return result.problem ? result
      : { ...result, measures: changedLengths(scene, result.changes, moving.filter((l) => l.id !== id)) }
  }

  if (attached) {
    // 이어진 벽이 비뚤어지지 않도록 벽에 수직으로만 옮긴다.
    const u = unit(line.start, line.end)
    const n = { x: -u.y, y: u.x }
    const wanted = dot(raw, n)
    const tries: { shift: number; guides: SnapGuide[] }[] = []
    if (snap.enabled && snap.axis) {
      const still = others.flatMap((l) => [l.start, l.end]).filter((p) => !onRun(p))
      const at = snapValue(wanted, still.map((p) => dot(minus(p, line.start), n)), reach)
      const aligned = at === null ? undefined : still.find((p) => dot(minus(p, line.start), n) === at)
      if (at !== null && aligned) tries.push({ shift: at, guides: [{ start: aligned, end: plus(line.start, times(n, at)) }] })
    }
    if (n.x === 0 || n.y === 0) {
      const origin = dot(line.start, n)
      tries.push({ shift: snapToGrid(origin + wanted, snap, reach) - origin, guides: [] })
    }
    if (kind === 'dividers') {
      const [best] = [...tries, { shift: wanted, guides: [] }]
      return { ...place(roundPoint(times(n, best!.shift))), guides: best!.guides }
    }

    const memo = pushMemo(scene, id)
    const find = (shift: number): Placed => {
      const delta = roundPoint(times(n, shift))
      return [memo.shown, memo.tried].find((old) => old && same(old.delta, delta)) ?? { delta, result: place(delta) }
    }
    // 벽을 따라 움직이거나 막힌 채로 더 끄는 동안에는 결과가 같다. 같은 변경을 돌려줘야 화면도 다시 그리지 않는다.
    const show = (shift: number): Edit => (memo.shown = find(shift)).result
    const problemAt = (shift: number): string | null => {
      let problem = memo.problems.get(shift)
      if (problem === undefined) memo.problems.set(shift, (problem = (memo.tried = find(shift)).result.problem))
      return problem
    }
    // 맞춘 자리에 놓을 수 없으면 맞추지 않은 자리를 본다. 벽 가까이까지 옮길 때 맞춤이 그 벽으로 끌어당기기 때문이다.
    const exact = Math.round(wanted)
    const usable = [...tries, { shift: exact, guides: [] }].find(({ shift }) => problemAt(shift) === null)
    if (usable) return { ...show(usable.shift), guides: usable.guides }
    const sign = Math.sign(exact)
    const stay = retreat((size) => problemAt(sign * size), Math.abs(exact))
    return settled(show(sign * stay.size), problemAt(exact)!, stay.blocked)
  }

  const targets = lineSnapTargets(scene, levelId, [id])
  const [best] = [line.start, line.end]
    .map((p) => ({ p, found: snapPoint(plus(p, raw), { ...targets, origins: [p] }, snap, reach) }))
    .sort((a, b) => snapRank.indexOf(a.found.type) - snapRank.indexOf(b.found.type))
  const { p, found } = best!
  const snapped = place(roundPoint(minus(found.point, p)))
  if (!snapped.problem || kind === 'dividers') {
    return { ...snapped, guides: found.guides, mark: found.type ? { point: found.point, type: found.type } : null }
  }
  const free = place(roundPoint(raw))
  if (!free.problem) return free
  const size = Math.hypot(raw.x, raw.y)
  const along = (t: number) => place(roundPoint(times(raw, t / size)))
  const stay = retreat((t) => along(t).problem, size)
  return settled(along(stay.size), free.problem, stay.blocked)
}

/** 옮긴 선의 열린 끝이 다른 벽의 두께 안에 들어갔으면 그 벽까지 잇는 변경을 changes에 더한다. */
function joinEnds(scene: Scene, levelId: string, moved: readonly LineRef[], changes: Change[]) {
  for (const { kind, id } of moved) {
    for (const [end, other] of [['start', 'end'], ['end', 'start']] as const) {
      const after = applyChanges(scene, changes)
      const now = findEntity(after, kind, id)!
      const joined = joinPoint(after, levelId, now[end], now[other], [id])
      if (same(joined, now[end])) continue
      // 옮기기만 한 벽이 기울지 않도록, 제 선을 따라 닿을 때만 잇는다.
      const off = Math.abs(cross(minus(joined, now[other]), unit(now[other], now[end])))
      if (kind === 'walls' && off > TOLERANCE) continue
      changes.push(...moveCorner(after, levelId, now[end], joined, kind === 'dividers' ? kind : undefined))
    }
  }
}

function moveCornerEdit(
  ctx: EditContext, { kind, id, end }: Extract<Target, { type: 'corner' }>, from: Point, to: Point,
): Edit | null {
  const { scene, levelId, snap, reach } = ctx
  const line = findEntity(scene, kind, id)
  if (!line || line.levelId !== levelId) return null
  const corner = line[end]
  const only = kind === 'dividers' ? kind : undefined
  const movable = linesOf(scene, levelId).filter((l) => !only || findEntity(scene, only, l.id))
  const arms = movable.filter((l) => [l.start, l.end].some((p) => distance(p, corner) <= TOLERANCE))
  // 움직이는 선의 중간에 닿은 선도 따라오므로 맞춤 대상이 아니다.
  const followers = movable.filter((l) => arms.some((a) => [l.start, l.end].some((p) => distanceToSegment(p, a) <= TOLERANCE)))
  const ignore = [...arms, ...followers].map((l) => l.id)
  const far = arms.map((l) => (distance(l.start, corner) <= TOLERANCE ? l.end : l.start))
  const found = snapPoint(plus(corner, minus(to, from)), { ...lineSnapTargets(scene, levelId, ignore), origins: far }, snap, reach)
  const point = joinPoint(scene, levelId, found.point, far.length === 1 ? far[0]! : null, ignore)
  const base = edit(kind === 'walls' ? '모서리 옮기기' : '경계선 끝 옮기기', [], {
    guides: found.guides, mark: { point, type: found.type }, focus: point, ghost: far[0] ? { start: far[0], end: point } : null,
  })
  if (same(point, corner)) return base
  const result = checked(scene, attempt(base, () =>
    settleRooms(scene, levelId, moveCorner(scene, levelId, corner, point, only))))
  if (result.problem) return result
  const measures = changedLengths(scene, result.changes)
  return { ...result, measures, caption: `길이 ${measures.map((m) => m.text).join(', ')}` }
}

// ── 문·창 ──

/** 문·창의 끝과 가운데를 맞출 자리. 벽의 start에서 잰 거리다. */
function wallStops({ scene, levelId }: EditContext, wall: Wall, ignoreId?: string) {
  const length = distance(wall.start, wall.end)
  const u = unit(wall.start, wall.end)
  const edges = [0, length]
  const centers = [length / 2]
  for (const o of Object.values(scene.openings)) {
    if (o.position.wallId !== wall.id || o.id === ignoreId) continue
    const span = openingSpan(wall, o)
    edges.push(span.offset, span.offset + o.width)
    centers.push(span.offset + o.width / 2)
  }
  for (const other of Object.values(scene.walls)) {
    if (other.levelId !== levelId || other.id === wall.id) continue
    for (const p of [other.start, other.end]) {
      if (distanceToSegment(p, wall) > TOLERANCE) continue
      const t = dot(minus(p, wall.start), u)
      edges.push(t - other.thickness / 2, t + other.thickness / 2)
    }
  }
  return { edges, centers, length, u }
}

/** 벽을 가로지르는 짧은 기준선 */
const tick = (wall: Wall, u: Point, t: number): SnapGuide => {
  const p = plus(wall.start, times(u, t))
  const half = wall.thickness / 2 + 150
  return { start: plus(p, { x: -u.y * half, y: u.x * half }), end: plus(p, { x: u.y * half, y: -u.x * half }) }
}

function slideOffset(ctx: EditContext, wall: Wall, width: number, offset: number, ignoreId?: string) {
  if (!ctx.snap.enabled) return { offset, stops: [] as number[] }
  const { edges, centers } = wallStops(ctx, wall, ignoreId)
  const stops = [
    ...(ctx.snap.endpoint ? edges.flatMap((at) => [{ at, offset: at }, { at, offset: at - width }]) : []),
    ...(ctx.snap.axis ? centers.map((at) => ({ at, offset: at - width / 2 })) : []),
  ]
  const snapped = snapValue(offset, stops.map((s) => s.offset), ctx.reach)
  if (snapped === null) return { offset: snapToGrid(offset, ctx.snap, ctx.reach), stops: [] }
  return { offset: snapped, stops: stops.filter((s) => s.offset === snapped).map((s) => s.at) }
}

/** 문·창의 양옆에 남은 벽과 폭 */
function openingMeasures(scene: Scene, wall: Wall, opening: Opening): Measure[] {
  const { offset, width, center } = openingSpan(wall, opening)
  const u = unit(wall.start, wall.end)
  const at = (t: number) => plus(wall.start, times(u, t))
  const space = freeSpans(scene, wall, opening, opening.id)
    .find((s) => s.from <= offset + width / 2 && s.to >= offset + width / 2)
  const gaps = space ? [[space.from, offset], [offset + width, space.to]] as const : []
  return [
    { at: center, text: formatLength(width) },
    ...gaps.filter(([a, b]) => b - a >= 1).map(([a, b]) => ({ at: at((a + b) / 2), text: formatLength(b - a) })),
  ]
}

const openingCaption = (measures: readonly Measure[]) =>
  `폭 ${measures[0]?.text ?? ''}${measures.length > 1 ? `, 옆 여유 ${measures.slice(1).map((m) => m.text).join(' / ')}` : ''}`

function moveOpeningEdit(ctx: EditContext, id: string, from: Point, to: Point): Edit | null {
  const { scene } = ctx
  const opening = findEntity(scene, 'openings', id)
  const wall = opening && findEntity(scene, 'walls', opening.position.wallId)
  if (!wall) return null
  const u = unit(wall.start, wall.end)
  const before = openingSpan(wall, opening)
  const wanted = slideOffset(ctx, wall, opening.width, before.offset + dot(minus(to, from), u), id)
  const base = edit(`${openingCatalog[opening.kind].label} 옮기기`, [])
  const offset = fitOpening(scene, wall, opening, wanted.offset + Math.ceil(opening.width / 2), id)
  if (offset === null) return refuse(base, '벽에 들어갈 자리가 없습니다.')
  // 눌렀다 놓기만 했는데 좌표가 중심선으로 옮겨지지 않게 한다.
  const moved = dot(minus(to, from), u) !== 0 && Math.abs(offset - before.offset) >= 0.5
  const position = moved ? openingPosition(wall, offset, opening.width) : opening.position
  const measures = openingMeasures(scene, wall, { ...opening, position })
  return attempt({
    ...base, measures, caption: openingCaption(measures), focus: openingSpan(wall, { ...opening, position }).center,
    guides: wanted.stops.filter((s) => s >= offset - 1 && s <= offset + opening.width + 1).map((s) => tick(wall, u, s)),
  }, () => (moved ? updateEntity(scene, 'openings', id, { position }) : []))
}

function resizeOpeningEdit(ctx: EditContext, id: string, end: 'start' | 'end', from: Point, to: Point): Edit | null {
  const { scene, snap, reach } = ctx
  const opening = findEntity(scene, 'openings', id)
  const wall = opening && findEntity(scene, 'walls', opening.position.wallId)
  if (!wall) return null
  const { edges, u } = wallStops(ctx, wall, id)
  const before = openingSpan(wall, opening)
  const current = end === 'start' ? before.offset : before.offset + before.width
  let at = current + dot(minus(to, from), u)
  const stop = snap.enabled && snap.endpoint ? snapValue(at, edges, reach) : null
  at = stop ?? snapToGrid(at, snap, reach)
  const base = edit(`${openingCatalog[opening.kind].label} 폭 바꾸기`, [])
  const next = resizeOpening(scene, opening, end, at)
  if (!next) return refuse(base, '문이나 창이 벽을 벗어나 있어 폭을 바꿀 수 없습니다.')
  const position = openingPosition(wall, next.offset, next.width)
  const span = openingSpan(wall, { position, width: next.width })
  const measures = openingMeasures(scene, wall, { ...opening, position, width: next.width })
  return attempt({
    ...base, measures, caption: openingCaption(measures), focus: end === 'start' ? span.start : span.end,
    guides: stop === null ? [] : [tick(wall, u, stop)],
  }, () => (next.width === opening.width ? [] : updateEntity(scene, 'openings', id, { position, width: next.width })))
}

/** 이보다 좁은 자리에는 문·창을 새로 놓지 않는다. */
const NARROWEST = 300

export function placeOpeningEdit(ctx: EditContext, kind: OpeningKind, raw: Point, id: string): Edit {
  const { scene, levelId, reach } = ctx
  const { label, ...shape } = openingCatalog[kind]
  const base = edit(`${label} 놓기`, [], { select: { kind: 'openings', id } })
  const [near] = Object.values(scene.walls)
    .filter((w) => w.levelId === levelId && distance(w.start, w.end) > 0)
    .map((wall) => ({ wall, gap: Math.max(0, distanceToSegment(raw, wall) - wall.thickness / 2) }))
    .sort((a, b) => a.gap - b.gap)
  if (!near || near.gap > reach * 2) return refuse(base, `${withParticle(label, '은', '는')} 벽 위에 놓을 수 있습니다. 벽을 눌러 주세요.`)
  const { wall } = near
  const limit = wallHeight(scene, wall) ?? Infinity
  const sillHeight = Math.min(shape.sillHeight, Math.max(0, limit - 100))
  const height = Math.max(1, Math.min(shape.height, limit - sillHeight))
  const widest = Math.max(0, ...freeSpans(scene, wall, { sillHeight, height }).map((s) => Math.floor(s.to - s.from)))
  const width = Math.min(shape.width, widest)
  if (width < NARROWEST) return refuse(base, '이 벽에는 남은 자리가 없습니다.')
  const u = unit(wall.start, wall.end)
  const offset = minus(raw, wall.start)
  const wanted = slideOffset(ctx, wall, width, dot(offset, u) - width / 2)
  const at = fitOpening(scene, wall, { width, height, sillHeight }, wanted.offset + Math.ceil(width / 2))
  if (at === null) return refuse(base, '이 벽에는 남은 자리가 없습니다.')
  const opening: Opening = {
    id, kind, width, height, sillHeight, position: openingPosition(wall, at, width),
    // 누른 쪽으로 열리게 놓는다.
    ...(kind === 'door' && { swing: { hinge: 'start' as const, side: cross(u, offset) < 0 ? 'left' as const : 'right' as const } }),
  }
  const measures = openingMeasures(scene, wall, opening)
  return attempt({
    ...base, measures, caption: openingCaption(measures), focus: openingSpan(wall, opening).center,
    guides: wanted.stops.filter((s) => s >= at - 1 && s <= at + width + 1).map((s) => tick(wall, u, s)),
  }, () => addEntity(scene, 'openings', opening))
}

export function flipDoorEdit(scene: Scene, id: string, part: 'hinge' | 'side'): Edit | null {
  const opening = findEntity(scene, 'openings', id)
  if (opening?.kind !== 'door') return null
  const swing = opening.swing ?? { hinge: 'start', side: 'left' }
  const next = !opening.swing ? swing
    : part === 'hinge' ? { ...swing, hinge: swing.hinge === 'start' ? 'end' as const : 'start' as const }
    : { ...swing, side: swing.side === 'left' ? 'right' as const : 'left' as const }
  const label = part === 'hinge' ? '경첩 위치 바꾸기' : '여는 방향 바꾸기'
  return attempt(edit(label, []), () => updateEntity(scene, 'openings', id, { swing: next }))
}

// ── 설비와 가구 ──

/** 설비와 배치(가구, 빈 공간). 옮기기, 돌리기, 벽에 붙이기를 같은 계산으로 한다. */
export type BodyKind = 'fixtures' | 'placements'
type Body = Fixture | Placement

const sizeText = ({ size }: Pick<Fixture, 'size'>) => `${formatLength(size.width)} × ${formatLength(size.depth)}`
const bodyMeasure = (body: Pick<Fixture, 'size' | 'position'>): Measure[] => [{ at: body.position, text: sizeText(body) }]

/** 화면에 쓸 이름 */
export function bodyName(kind: BodyKind, body: Body): string {
  if (body.name) return body.name
  if (kind === 'fixtures') return '설비'
  return (body as Placement).item.type === 'void' ? '빈 공간' : '가구'
}

const findBody = (scene: Scene, kind: BodyKind, id: string): Body | undefined => findEntity(scene, kind, id)

const faceCache = new WeakMap<Scene, Map<string, WallFacePiece[]>>()
/** 장면이 같으면 다시 계산하지 않는다. 끄는 동안에는 장면이 그대로이므로 한 번만 계산된다. */
export function wallFaces(scene: Scene, levelId: string): WallFacePiece[] {
  let byLevel = faceCache.get(scene)
  if (!byLevel) faceCache.set(scene, (byLevel = new Map()))
  let faces = byLevel.get(levelId)
  if (!faces) byLevel.set(levelId, (faces = visibleWallFaces(scene, levelId)))
  return faces
}

/**
 * 놓을 자리를 벽면, 벽면의 가운데, 다른 물체에 맞추고, 맞지 않은 방향은 격자에 맞춘다(scene-core의 snapBody).
 * 설비는 벽 가운데에 맞추지 않는다. 싱크대나 변기는 벽 가운데가 아니라 배관 자리에 놓이고, 지금까지의 설비 편집과 결과가 같아야 하기 때문이다.
 */
function snapAt(ctx: EditContext, kind: BodyKind, body: Pick<Fixture, 'position' | 'rotation' | 'size'>, ignore: readonly string[], fixed: Point | null = null) {
  const { scene, levelId, snap, reach, lock = null } = ctx
  const centers = kind === 'placements'
  return snapBody(scene, levelId, body, {
    snap, reach, ignore, fixed, lock, wallCenters: centers,
    ...(centers && snap.enabled && { faces: wallFaces(scene, levelId) }),
  })
}

/** 위에 얹혀 함께 움직일 배치 */
const carriedBy = (ctx: Pick<EditContext, 'scene' | 'carry'>, id: string) => (ctx.carry === false ? [] : stackedOn(ctx.scene, id))

/** 옮기거나 돌린 변경. 함께 옮기면 위에 얹힌 배치도 같이 움직인다. */
function poseChanges(scene: Scene, kind: BodyKind, id: string, pose: { position?: Body['position']; rotation?: number }, carry: boolean): Change[] {
  return carry ? moveWithStacked(scene, id, pose) : updateEntity(scene, kind, id, pose)
}

const carriedText = (count: number) => (count > 0 ? `, 위에 얹힌 ${count}개 함께` : '')
const lockText = (lock: AxisLock | undefined) => (lock === 'x' ? ' (가로 고정)' : lock === 'y' ? ' (세로 고정)' : '')

function moveBodyEdit(ctx: EditContext, kind: BodyKind, id: string, from: Point, to: Point): Edit | null {
  const { scene } = ctx
  const body = findBody(scene, kind, id)
  if (!body) return null
  const carried = carriedBy(ctx, id)
  // 방향을 고정하면 끈 끝점을 그 축 위로 옮긴다. 다른 축은 1mm도 움직이지 않는다.
  const end = lockDrag(from, to, ctx.lock ?? null)
  // 고정한 축이 아닌 쪽은 원래 값을 그대로 쓴다. (정수 + 실수) - 같은 실수는 부동소수점 때문에 정수로 돌아오지 않을 수 있다.
  const lock = ctx.lock ?? null
  const wanted = {
    ...body.position,
    x: lock === 'y' ? body.position.x : body.position.x + end.x - from.x,
    y: lock === 'x' ? body.position.y : body.position.y + end.y - from.y,
  }
  const { position, guides } = snapAt(ctx, kind, { ...body, position: wanted }, [id, ...carried])
  const next = { ...body.position, ...position }
  const moved = !same(from, end) && !same(next, body.position)
  return attempt(edit(`${bodyName(kind, body)} 옮기기`, [], {
    guides, focus: next,
    caption: `${formatLength(distance(next, body.position))} 이동${carriedText(moved ? carried.length : 0)}${lockText(ctx.lock)}`,
  }), () => (moved ? poseChanges(scene, kind, id, { position: next }, ctx.carry !== false) : []))
}

const MIN_BODY = 10
function resizeBodyEdit(ctx: EditContext, kind: BodyKind, id: string, side: BodySide, from: Point, to: Point): Edit | null {
  const { scene, levelId, snap, reach } = ctx
  const body = findBody(scene, kind, id)
  if (!body) return null
  const name = bodyName(kind, body)
  if ('item' in body && body.item.type !== 'void') return refuse(edit(`${name} 크기 바꾸기`, []), '가구의 크기는 바꿀 수 없습니다. 다른 변형으로 바꿔 주세요.')
  const field = side === 'left' || side === 'right' ? 'width' : 'depth'
  const out = sideDirection(body.rotation, side)
  const old = body.size[field]
  let size = old + dot(minus(to, from), out)
  const edge = plus(body.position, times(out, size - old / 2))
  const along = times({ x: -out.y, y: out.x }, body.size[field === 'width' ? 'depth' : 'width'] / 2)
  let guides: SnapGuide[] = []
  if (snap.enabled) {
    const targets = sceneSnapLines(scene, levelId, [id]).filter((l) => (l.extend === 0 ? snap.line : snap.axis))
    const found = snapLines([{ start: minus(edge, along), end: plus(edge, along), role: 'edge', extend: 0 }], targets, reach)
    guides = found.guides
    size = found.normals.length > 0 ? size + dot(found.delta, out) : snapToGrid(size, snap, reach)
  }
  size = Math.max(MIN_BODY, Math.round(size))
  // 반대쪽 면은 제자리에 둔다. 중심이 mm 정수라 0.5mm까지 어긋날 수 있다.
  const position = { ...body.position, ...roundPoint(plus(body.position, times(out, (size - old) / 2))) }
  const next = { ...body, position, size: { ...body.size, [field]: size } }
  return attempt(edit(`${name} 크기 바꾸기`, [], {
    guides, measures: bodyMeasure(next), caption: sizeText(next), focus: plus(position, times(out, size / 2)),
  }), () => (size === old ? [] : updateEntity(scene, kind, id, { position, size: next.size })))
}

/** 물체의 한쪽 면이 향하는 방향. 회전이 0이면 앞면은 +y다. */
export function sideDirection(rotation: number, side: BodySide): Point {
  return unitVector(rotation + { right: 0, front: 90, left: 180, back: 270 }[side])
}

const ROTATION_STEP = 15
const normalizeAngle = (degrees: number) => ((Math.round(degrees * 1000) / 1000) % 360 + 360) % 360

function rotateBodyEdit(ctx: EditContext, kind: BodyKind, id: string, from: Point, to: Point): Edit | null {
  const body = findBody(ctx.scene, kind, id)
  if (!body) return null
  const angle = (p: Point) => (Math.atan2(p.y - body.position.y, p.x - body.position.x) * 180) / Math.PI
  const step = ctx.snap.enabled ? ROTATION_STEP : 1
  const turned = same(from, to) ? body.rotation
    : normalizeAngle(Math.round((body.rotation + angle(to) - angle(from)) / step) * step)
  return turnBodyEdit(ctx.scene, kind, id, turned, ctx.carry !== false)
}

/** 제자리에서 돌린다. 가구는 위에 얹힌 것도 함께 돌린다. */
export function turnBodyEdit(scene: Scene, kind: BodyKind, id: string, rotation: number, carry = true): Edit | null {
  const body = findBody(scene, kind, id)
  if (!body) return null
  const next = normalizeAngle(rotation)
  const text = `${next.toLocaleString('ko-KR')}°`
  const count = carry && next !== body.rotation ? stackedOn(scene, id).length : 0
  return attempt(edit(`${bodyName(kind, body)} 돌리기`, [], {
    focus: body.position, caption: `회전 ${text}${carriedText(count)}`, measures: [{ at: body.position, text }],
  }), () => (next === body.rotation ? [] : poseChanges(scene, kind, id, { rotation: next }, carry)))
}

export const turnFixtureEdit = (scene: Scene, id: string, rotation: number) => turnBodyEdit(scene, 'fixtures', id, rotation)

/** 거리와 관계없이 가장 가까운 벽면에 뒷면을 붙인다. */
export function attachBodyEdit(scene: Scene, kind: BodyKind, id: string, carry = true): Edit | null {
  const body = findBody(scene, kind, id)
  if (!body) return null
  const base = edit(`${bodyName(kind, body)} 벽에 붙이기`, [])
  const placed = attachToWall(scene, body.levelId, body.position, body.size, Infinity)
  if (!placed) return refuse(base, '붙일 벽이 없습니다.')
  const position = { ...body.position, ...placed.position }
  const rotation = normalizeAngle(placed.rotation)
  return attempt(base, () => (same(position, body.position) && rotation === body.rotation
    ? [] : poseChanges(scene, kind, id, { position, rotation }, carry)))
}

export const attachFixtureEdit = (scene: Scene, id: string) => attachBodyEdit(scene, 'fixtures', id)

/** 커서가 벽 가까이 있으면 뒷면을 벽에 붙여 앞면이 방을 보게 하고, 아니면 커서를 중심으로 놓는다. */
function placeAt(ctx: EditContext, kind: BodyKind, size: Size, raw: Point) {
  const { scene, levelId, snap, reach } = ctx
  const wall = snap.enabled && snap.line ? attachToWall(scene, levelId, raw, size, reach * 2) : null
  const rotation = wall ? normalizeAngle(wall.rotation) : 0
  const start = { position: { ...(wall?.position ?? raw), elevation: 0 }, rotation, size }
  const { position, guides } = snapAt({ ...ctx, lock: null }, kind, start, [], wall && sideDirection(rotation, 'back'))
  return { position: { x: position.x, y: position.y }, rotation, guides }
}

export function placeFixtureEdit(ctx: EditContext, kind: FixtureKind, raw: Point, id: string): Edit {
  const { scene, levelId } = ctx
  const { label, size } = fixtureCatalog[kind]
  const { position, rotation, guides } = placeAt(ctx, 'fixtures', size, raw)
  const fixture = { id, levelId, kind, name: label, rotation, size, position: { ...position, elevation: 0 } }
  return attempt(edit(`${label} 놓기`, [], {
    guides, focus: position, measures: bodyMeasure(fixture), caption: sizeText(fixture), select: { kind: 'fixtures', id },
  }), () => addEntity(scene, 'fixtures', fixture))
}

/** 평면도에 놓을 것. 가구는 장면에 넣을 확정 사본으로 받는다(가구 목록에서 고른 변형). */
export type PlaceItem =
  | { type: 'furniture'; version: FurnitureVersion }
  | { type: 'void'; size: Size; name?: string | undefined }

export const placeItemName = (item: PlaceItem) => (item.type === 'furniture' ? item.version.name || '가구' : item.name || '빈 공간')

/** 가구나 빈 공간을 놓는다. 가구는 사본과 배치가 한 변경 목록이다. elevation은 바닥에서의 높이다. */
export function placeItemEdit(ctx: EditContext, item: PlaceItem, raw: Point, id: string, elevation = 0): Edit {
  const { scene, levelId } = ctx
  const name = placeItemName(item)
  const size = item.type === 'furniture' ? item.version.size : item.size
  const { position, rotation, guides } = placeAt(ctx, 'placements', size, raw)
  const at = { ...position, elevation: Math.max(0, Math.round(elevation)) }
  const body = { position: at, size }
  return attempt(edit(`${name} 놓기`, [], {
    guides, focus: position, measures: bodyMeasure(body), caption: sizeText(body), select: { kind: 'placements', id },
  }), () => item.type === 'furniture'
    ? placeFurniture(scene, item.version, { id, levelId, position: at, rotation })
    : addEntity(scene, 'placements', { id, levelId, name, position: at, rotation, size: item.size, item: { type: 'void' } }))
}

/** 같은 가구를 옆에 하나 더 놓는다. 벽에 걸리지 않는 쪽을 오른쪽, 왼쪽, 앞, 뒤 순서로 찾는다. */
export function duplicateEdit(scene: Scene, id: string, newId: string): Edit | null {
  const body = findEntity(scene, 'placements', id)
  if (!body) return null
  const name = bodyName('placements', body)
  const sides: BodySide[] = ['right', 'left', 'front', 'back']
  const spots = sides.map((side) => placeBeside(scene, { targetId: id, side, size: body.size, gap: 0 }))
  const spot = spots.find((s) => s.notes.length === 0) ?? spots[0]!
  const copy = { id: newId, levelId: body.levelId, name: body.name, position: { ...spot.position, elevation: body.position.elevation }, rotation: spot.rotation }
  return attempt(edit(`${name} 복제`, [], { select: { kind: 'placements', id: newId }, caption: `${withParticle(name, '을', '를')} 옆에 하나 더 놓았습니다.` }), () =>
    body.item.type === 'furniture'
      ? placeFurniture(scene, body.item.variantVersionId, copy)
      : addEntity(scene, 'placements', { ...copy, size: body.size, item: { type: 'void' } }))
}

/** 아래에 있는 가구나 설비 중 가장 높은 윗면에 올린다. 위에 얹힌 것도 함께 올라간다. */
export function stackUpEdit(scene: Scene, id: string): Edit | null {
  const body = findEntity(scene, 'placements', id)
  if (!body) return null
  const name = bodyName('placements', body)
  const above = new Set([id, ...stackedOn(scene, id)])
  const bases = [...Object.values(scene.placements), ...Object.values(scene.fixtures)]
    .filter((b) => b.levelId === body.levelId && !above.has(b.id))
  let best: { id: string; elevation: number } | null = null
  for (const base of bases) {
    const elevation = stackElevation(scene, base.id, body)
    if (elevation !== null && (!best || elevation > best.elevation)) best = { id: base.id, elevation }
  }
  const base = edit(`${name} 위에 올리기`, [])
  if (!best) return refuse(base, '아래에 올릴 가구가 없습니다. 다른 가구 위로 옮긴 뒤 눌러 주세요.')
  const { elevation } = best
  const under = findEntity(scene, 'placements', best.id) ?? findEntity(scene, 'fixtures', best.id)!
  return attempt({ ...base, caption: `${under.name || '아래 가구'} 윗면(바닥에서 ${formatLength(elevation)})에 올렸습니다.` }, () =>
    elevation === body.position.elevation ? [] : moveWithStacked(scene, id, { position: { ...body.position, elevation } }))
}

/** 바닥에 내린다. 위에 얹힌 것도 함께 내려간다. */
export function stackDownEdit(scene: Scene, id: string): Edit | null {
  const body = findEntity(scene, 'placements', id)
  if (!body) return null
  return attempt(edit(`${bodyName('placements', body)} 바닥에 내리기`, []), () =>
    body.position.elevation === 0 ? [] : moveWithStacked(scene, id, { position: { ...body.position, elevation: 0 } }))
}

/** 한 면의 간격이 wanted가 되도록 그 면의 방향으로 옮긴다. gap은 지금의 간격이다. */
export function gapEdit(scene: Scene, id: string, face: BodySide, gap: number, wanted: number, carry = true): Edit | null {
  const body = findEntity(scene, 'placements', id)
  if (!body) return null
  const out = sideDirection(body.rotation, face)
  const position = { ...body.position, ...roundPoint(plus(body.position, times(out, gap - wanted))) }
  return attempt(edit(`${bodyName('placements', body)} 간격 맞추기`, [], { focus: position }), () =>
    same(position, body.position) ? [] : poseChanges(scene, 'placements', id, { position }, carry))
}

// ── 평면도 배경 ──

function moveUnderlayEdit({ scene, levelId }: EditContext, from: Point, to: Point): Edit | null {
  const underlay = findEntity(scene, 'levels', levelId)?.underlay
  if (!underlay) return null
  const position = roundPoint(plus(underlay.position, minus(to, from)))
  return attempt(edit('배경 옮기기', [], { focus: to, caption: `${formatLength(distance(position, underlay.position))} 이동` }), () =>
    same(position, underlay.position) ? [] : updateEntity(scene, 'levels', levelId, { underlay: { ...underlay, position } }))
}

/** first와 second는 배경 이미지의 픽셀 좌표다. */
export function scaleEdit(scene: Scene, levelId: string, first: Point, second: Point, realDistance: number): Edit {
  const base = edit('축척 맞추기', [])
  const underlay = findEntity(scene, 'levels', levelId)?.underlay
  if (!underlay) return refuse(base, '배경 이미지가 없습니다.')
  return attempt(base, () => updateEntity(scene, 'levels', levelId, {
    underlay: calibrateUnderlay(underlay, first, second, realDistance),
  }))
}

/** 화면에서 누른 자리를 배경의 픽셀 좌표로 바꾼다. 이미지 밖이면 null. */
export function underlayPixel(scene: Scene, levelId: string, p: Point): Point | null {
  const underlay = findEntity(scene, 'levels', levelId)?.underlay
  if (!underlay) return null
  const pixel = planToUnderlay(underlay, p)
  return pixel.x >= 0 && pixel.y >= 0 && pixel.x <= underlay.width && pixel.y <= underlay.height ? pixel : null
}

// ── 삭제 ──

export const openingsOn = (scene: Scene, wallId: string) =>
  Object.values(scene.openings).filter((o) => o.position.wallId === wallId).length

/** 지운 뒤의 안내는 caption에 있다. 층은 지우지 않는다. */
export function removeEdit(scene: Scene, { kind, id }: ElementRef, name: string): Edit | null {
  const entity = findEntity(scene, kind, id)
  if (!entity || kind === 'levels') return null
  const count = kind === 'walls' ? openingsOn(scene, id) : 0
  const notes = [count > 0
    ? `${withParticle(name, '과', '와')} 딸린 문·창 ${count}개를 지웠습니다.` : `${withParticle(name, '을', '를')} 지웠습니다.`]
  const base = edit(`${name} 삭제`, [])
  const result = attempt(base, () => {
    const changes = removeEntity(scene, kind, id)
    return (kind === 'walls' || kind === 'dividers') && 'levelId' in entity
      ? settleRooms(scene, entity.levelId, changes) : changes
  })
  if ((kind === 'walls' || kind === 'dividers') && 'levelId' in entity && !result.problem) {
    const before = roomRegions(scene, entity.levelId).regions
    const after = roomRegions(applyChanges(scene, result.changes), entity.levelId).regions
    const opened = [...after].filter(([room, face]) => !face && before.get(room))
    if (opened.length > 0) {
      notes.push(`닫히지 않게 된 방: ${opened.map(([room]) => scene.rooms[room]!.name || '이름 없는 방').join(', ')}.`)
    }
    const shared = [...after].filter(([room, face]) => face && [...after].some(([other, f]) =>
      other !== room && f === face && before.get(other) !== before.get(room)))
    if (shared.length > 0) {
      notes.push(`한 공간이 된 방: ${shared.map(([room]) => scene.rooms[room]!.name || '이름 없는 방').join(', ')}. 필요 없는 방은 지워 주세요.`)
    }
  }
  return { ...result, caption: notes.join(' ') }
}

/** 요소를 from에서 to까지 끌었을 때의 변경. 대상이 없어졌으면 null. */
export function dragEdit(ctx: EditContext, target: Target, from: Point, to: Point): Edit | null {
  switch (target.type) {
    case 'line': return moveLineEdit(ctx, target.kind, target.id, from, to)
    case 'corner': return moveCornerEdit(ctx, target, from, to)
    case 'opening': return moveOpeningEdit(ctx, target.id, from, to)
    case 'opening-end': return resizeOpeningEdit(ctx, target.id, target.end, from, to)
    case 'fixture': return moveBodyEdit(ctx, 'fixtures', target.id, from, to)
    case 'fixture-side': return resizeBodyEdit(ctx, 'fixtures', target.id, target.side, from, to)
    case 'fixture-rotate': return rotateBodyEdit(ctx, 'fixtures', target.id, from, to)
    case 'placement': return moveBodyEdit(ctx, 'placements', target.id, from, to)
    case 'placement-side': return resizeBodyEdit(ctx, 'placements', target.id, target.side, from, to)
    case 'placement-rotate': return rotateBodyEdit(ctx, 'placements', target.id, from, to)
    case 'underlay': return moveUnderlayEdit(ctx, from, to)
  }
}
