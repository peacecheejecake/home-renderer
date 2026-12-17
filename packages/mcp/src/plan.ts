import {
  SceneError, TOLERANCE, areaOf, distance, distanceToSegment, faceContains, findEntity, levelOutlines, wallHeight, wallLengths,
  type FaceOutline, type LineKind, type Point, type Room, type Scene, type WallFace,
} from '@home-renderer/scene-core'
import { SIDES, type Side } from './input.ts'

/**
 * 방과 벽의 이웃 관계. "거실의 오른쪽 벽", "거실과 침실 사이"처럼 사람이 부르는 자리를 장면에서 찾는 데 쓴다.
 * 장면은 바뀌지 않는 값이므로 장면마다 한 번만 계산한다.
 */

export const OUTSIDE = 'outside'
/** 닫혀 있지만 방을 지정하지 않은 공간 */
export const UNNAMED = 'unnamed'

/** 방 하나를 둘러싼 선의 한 토막. 다른 선이 닿는 곳마다 나뉜다. */
export interface Edge {
  /** 방이 진행 방향의 오른쪽에 오는 순서 */
  a: Point
  b: Point
  kind: LineKind
  id: string
  face: FaceOutline
  /** 방에서 볼 때 이 벽이 있는 쪽. 기울어진 벽이면 null */
  side: Side | null
  /** 벽 너머의 공간. 바깥이면 null */
  beyond: FaceOutline | null
}

export interface Plan {
  levelId: string
  faces: FaceOutline[]
  bodies: Point[][]
  edges: Edge[]
  /** 영역마다 그 안에 기준점이 있는 방들. 둘 이상이면 구조 문제다. */
  rooms: Map<FaceOutline, Room[]>
  faceOf: Map<string, FaceOutline>
}

const cache = new WeakMap<Scene, Map<string, Plan>>()

export function planOf(scene: Scene, levelId: string): Plan {
  const levels = cache.get(scene) ?? new Map<string, Plan>()
  cache.set(scene, levels)
  const plan = levels.get(levelId) ?? buildPlan(scene, levelId)
  levels.set(levelId, plan)
  return plan
}

const key = (p: Point, q: Point) => `${p.x},${p.y}>${q.x},${q.y}`

function buildPlan(scene: Scene, levelId: string): Plan {
  const { faces, bodies } = levelOutlines(scene, levelId)
  const rooms = new Map<FaceOutline, Room[]>()
  const faceOf = new Map<string, FaceOutline>()
  for (const room of Object.values(scene.rooms)) {
    const face = room.levelId === levelId && faces.find((f) => faceContains(f, room.anchor))
    if (!face) continue
    rooms.set(face, [...rooms.get(face) ?? [], room])
    faceOf.set(room.id, face)
  }
  const steps = faces.flatMap((face) => [face.outline, ...face.holes].flatMap((loop) =>
    loop.map((a, i) => ({ face, a, b: loop[(i + 1) % loop.length]! }))))
  const owner = new Map(steps.map((s) => [key(s.a, s.b), s.face]))
  const edges = steps.flatMap(({ face, a, b }): Edge[] => {
    const line = face.boundaryIds.flatMap((id) => {
      const wall = findEntity(scene, 'walls', id)
      const found = wall ?? findEntity(scene, 'dividers', id)
      // 1mm 이내의 점은 하나로 합쳐지므로 선에서 그만큼 더 벗어나 있을 수 있다.
      return found && [a, b].every((p) => distanceToSegment(p, found) <= 2 * TOLERANCE)
        ? [{ kind: wall ? 'walls' as const : 'dividers' as const, id, thickness: wall?.thickness ?? -1 }] : []
    }).sort((p, q) => q.thickness - p.thickness)[0]
    return line ? [{ a, b, kind: line.kind, id: line.id, face, side: sideOf(a, b), beyond: owner.get(key(b, a)) ?? null }] : []
  })
  return { levelId, faces, bodies, edges, rooms, faceOf }
}

/** 이보다 작게 기운 벽은 사람이 수평이나 수직으로 본다(기울기). */
const NEARLY = 0.02

/** 방이 오른쪽에 오는 순서로 a에서 b로 갈 때, 방에서 보아 이 벽이 있는 쪽 */
function sideOf(a: Point, b: Point): Side | null {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  if (Math.abs(dy) <= Math.abs(dx) * NEARLY) return dx > 0 ? 'up' : 'down'
  if (Math.abs(dx) <= Math.abs(dy) * NEARLY) return dy > 0 ? 'right' : 'left'
  return null
}

/** 결과와 안내에서 방을 부르는 말. 다음 호출에 그대로 쓸 수 있도록, 이름으로 하나를 가리킬 수 없으면 id를 쓴다. */
export function roomLabel(scene: Scene, room: Room): string {
  const name = room.name
  const isClear = name.length > 0 && name.length <= 60 && name === name.trim() && name !== OUTSIDE && name !== UNNAMED
    && !findEntity(scene, 'rooms', name) && Object.values(scene.rooms).every((r) => r === room || !sameName(r.name, name))
  return isClear ? name : room.id
}
/** 맥에서 입력한 한글은 자모가 풀려 있을 수 있다. */
export const sameName = (a: string, b: string) => a.trim().normalize('NFC') === b.trim().normalize('NFC')

export function spaceLabel(scene: Scene, plan: Plan, face: FaceOutline | null): string {
  if (!face) return OUTSIDE
  const room = plan.rooms.get(face)?.[0]
  return room ? roomLabel(scene, room) : UNNAMED
}

/** 한 직선으로 이어진 벽(들)의 구간. t는 start에서 잰 거리이며, 수평이면 왼쪽에서, 수직이면 위에서 잰다. */
export interface Span {
  levelId: string
  start: Point
  end: Point
  u: Point
  length: number
  parts: { kind: LineKind; id: string; from: number; to: number }[]
  /** 구간을 고를 때 기준으로 삼은 방. 벽의 이쪽 면을 쓴다. */
  facing: FaceOutline | null
}

const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
export const pointAt = ({ start, u }: Pick<Span, 'start' | 'u'>, t: number): Point => ({ x: start.x + u.x * t, y: start.y + u.y * t })
const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}
/** 왼쪽에서 오른쪽으로, 세로면 위에서 아래로 */
const forward = (a: Point, b: Point): [Point, Point] =>
  (sideOf(a, b) === 'left' || sideOf(a, b) === 'right' ? a.y <= b.y : a.x <= b.x) ? [a, b] : [b, a]

type Piece = { a: Point; b: Point; kind: LineKind; id: string }

/** 이어진 토막들을 직선마다 하나로 묶는다. */
export function spansOf(levelId: string, pieces: readonly Piece[], facing: FaceOutline | null): Span[] {
  const groups: { start: Point; end: Point; pieces: Piece[] }[] = []
  const rest = [...pieces]
  while (rest.length > 0) {
    const first = rest.shift()!
    const [start, end] = forward(first.a, first.b)
    const group = { start, end, pieces: [first] }
    for (let grew = true; grew;) {
      grew = false
      for (const [i, piece] of rest.entries()) {
        const [p, q] = forward(piece.a, piece.b)
        const u = unit(group.start, group.end)
        const straight = [p, q].every((r) => Math.abs(u.x * (r.y - group.start.y) - u.y * (r.x - group.start.x)) <= 2 * TOLERANCE)
          && Math.abs(dot(u, unit(p, q))) > 1 - NEARLY * NEARLY
        const [from, to] = [dot(minus(p, group.start), u), dot(minus(q, group.start), u)]
        if (!straight || from > distance(group.start, group.end) + 2 * TOLERANCE || to < -2 * TOLERANCE) continue
        if (from < 0) group.start = p
        if (to > distance(group.start, group.end)) group.end = q
        group.pieces.push(piece)
        rest.splice(i, 1)
        grew = true
        break
      }
    }
    groups.push(group)
  }
  return groups.map(({ start, end, pieces: own }) => {
    const u = unit(start, end)
    const parts = new Map<string, Span['parts'][number]>()
    for (const { a, b, kind, id } of own) {
      const [from, to] = [dot(minus(a, start), u), dot(minus(b, start), u)].sort((x, y) => x - y) as [number, number]
      const part = parts.get(id)
      if (part) Object.assign(part, { from: Math.min(part.from, from), to: Math.max(part.to, to) })
      else parts.set(id, { kind, id, from, to })
    }
    return { levelId, start, end, u, length: distance(start, end), parts: [...parts.values()].sort((a, b) => a.from - b.from), facing }
  }).sort((a, b) => b.length - a.length)
}

/** 구간의 양 끝을 부르는 말. 예: 가로 벽이면 left와 right */
export function endNames({ u }: Pick<Span, 'u'>): { start: Side[]; end: Side[] } {
  const names = { start: [] as Side[], end: [] as Side[] }
  if (Math.abs(u.x) > NEARLY) { names.start.push(u.x > 0 ? 'left' : 'right'); names.end.push(u.x > 0 ? 'right' : 'left') }
  if (Math.abs(u.y) > NEARLY) { names.start.push(u.y > 0 ? 'up' : 'down'); names.end.push(u.y > 0 ? 'down' : 'up') }
  return names
}

export const thicknessOf = (scene: Scene, { parts }: Span) =>
  Math.max(0, ...parts.map((p) => (p.kind === 'walls' ? findEntity(scene, 'walls', p.id)?.thickness ?? 0 : 0)))

/** 방이 구간의 어느 쪽에 있는지. right는 u를 따라 볼 때 오른쪽(가로 벽이면 아래, 세로 벽이면 왼쪽)이다. */
export function facingSide(plan: Plan, span: Span, face: FaceOutline): 'left' | 'right' | null {
  const edge = plan.edges.find((e) => e.face === face && span.parts.some((p) => p.id === e.id)
    && [e.a, e.b].every((p) => distanceToSegment(p, span) <= 3 * TOLERANCE))
  return edge ? (dot(minus(edge.b, edge.a), span.u) > 0 ? 'right' : 'left') : null
}

/**
 * 구간에서 눈에 보이는 벽면. 양 끝에서 만나는 벽의 두께를 뺀 안쪽이다.
 * 기준으로 삼은 방이 없으면 양쪽 면에 모두 드러난 부분이다.
 */
export function visibleFace(scene: Scene, plan: Plan, span: Span): { from: number; to: number; side: 'left' | 'right' | null; face: WallFace | null } {
  const lengths = wallLengths(
    scene, { levelId: span.levelId, start: span.start, end: span.end, thickness: Math.max(1, thicknessOf(scene, span)) }, span.parts.map((p) => p.id),
  )
  const range = (face: WallFace) => [dot(minus(face.start, span.start), span.u), dot(minus(face.end, span.start), span.u)] as const
  const side = span.facing && facingSide(plan, span, span.facing)
  if (side) {
    const [from, to] = range(lengths[side])
    return { from, to, side, face: lengths[side] }
  }
  // 이어지는 벽이 없는 끝에서는 잴 것이 없으므로 벽의 끝까지다.
  const [a, b] = [range(lengths.left), range(lengths.right)]
  const from = lengths.open.start ? 0 : Math.max(0, a[0], b[0])
  const to = lengths.open.end ? span.length : Math.min(span.length, a[1], b[1])
  return { from, to: Math.max(from, to), side: null, face: null }
}

/** 방의 폭이나 깊이가 자리마다 다른지. 벽 두께가 섞였거나 사각형이 아니면 그렇다. */
export function isUneven(scene: Scene, plan: Plan, face: FaceOutline, field: 'width' | 'depth'): boolean {
  return (field === 'width' ? ['left', 'right'] as const : ['up', 'down'] as const).some((side) => {
    const edges = plan.edges.filter((e) => e.face === face && e.side === side)
    const lines = spansOf(plan.levelId, edges, face).flatMap((span) => innerLines(scene, plan, span, side))
    return Math.max(...lines) - Math.min(...lines) >= 1
  })
}

/** 방의 안쪽 크기. 사각형이 아니면 가장 넓은 곳의 폭과 깊이다. */
export interface RoomSize {
  left: number
  right: number
  up: number
  down: number
  width: number
  depth: number
  /** 벽이 차지하는 자리를 뺀 넓이(m²) */
  area: number
  isRectangle: boolean
}
const sizes = new WeakMap<FaceOutline, RoomSize>()
const signOf = (side: Side) => (side === 'left' || side === 'up' ? 1 : -1)
const axisOf = (side: Side): 'x' | 'y' => (side === 'left' || side === 'right' ? 'x' : 'y')
const halfOf = (scene: Scene, { kind, id }: Pick<Edge, 'kind' | 'id'>) => (kind === 'walls' ? findEntity(scene, 'walls', id)!.thickness / 2 : 0)

/** 이만큼도 드러나지 않은 벽은 방의 크기를 잴 때 보지 않는다(mm). */
const NOTCH = 60

/**
 * 구간에서 방 쪽으로 드러난 면들의 좌표(side가 left/right면 x, up/down이면 y). 벽마다 두께가 다르면 여럿이다.
 * 만나는 벽에 가려져 조금만 드러난 토막은 뺀다. 그런 홈까지 재면 방이 실제로 쓰는 것보다 넓게 나온다.
 */
function innerLines(scene: Scene, plan: Plan, span: Span, side: Side, withHidden = false): number[] {
  const visible = visibleFace(scene, plan, span)
  const sign = signOf(side)
  const isVisible = (p: Span['parts'][number]) => Math.min(p.to, visible.to) - Math.max(p.from, visible.from) > NOTCH
  return span.parts.filter((p) => withHidden || isVisible(p))
    .map((p) => pointAt(span, (p.from + p.to) / 2)[axisOf(side)] + sign * halfOf(scene, p))
}

/** 방의 한쪽에서 고른 벽의 안쪽 면. 벽 두께가 섞여 있으면 roomSize와 같이 방이 가장 넓은 곳으로 잰다. */
export function innerLine(scene: Scene, plan: Plan, span: Span, side: Side): { at: number; isMixed: boolean } {
  const visible = innerLines(scene, plan, span, side)
  const lines = visible.length > 0 ? visible : innerLines(scene, plan, span, side, true)
  const sign = signOf(side)
  return { at: sign * Math.min(...lines.map((v) => sign * v)), isMixed: Math.max(...lines) - Math.min(...lines) >= 1 }
}

export function roomSize(scene: Scene, plan: Plan, face: FaceOutline): RoomSize {
  const known = sizes.get(face)
  if (known) return known
  const edges = plan.edges.filter((e) => e.face === face && onOutline(face, e))
  const half = (e: Pick<Edge, 'kind' | 'id'>) => halfOf(scene, e)
  const inner = (side: Side) => {
    const [sign, axis] = [signOf(side), axisOf(side)]
    const spans = spansOf(plan.levelId, edges.filter((e) => e.side === side), face)
    const visible = spans.flatMap((span) => innerLines(scene, plan, span, side))
    const found = visible.length > 0 ? visible : spans.flatMap((span) => innerLines(scene, plan, span, side, true))
    const slanted = edges.filter((e) => e.side === null).flatMap((e) => [e.a, e.b].map((p) => sign * p[axis] + half(e)))
    return sign * Math.min(...found.map((v) => sign * v), ...slanted)
  }
  const [left, right, up, down] = SIDES.map(inner) as [number, number, number, number]
  const turns = spansOf(plan.levelId, edges, face)
  const size = {
    left, right, up, down, width: Math.max(0, Math.round(right - left)), depth: Math.max(0, Math.round(down - up)),
    area: areaOf(face, plan.bodies) / 1e6, isRectangle: turns.length === 4 && edges.every((e) => e.side !== null),
  }
  sizes.set(face, size)
  return size
}
const onOutline = (face: FaceOutline, e: Edge) => face.outline.some((p, i) => p === e.a && face.outline[(i + 1) % face.outline.length] === e.b)

export interface FreeRange {
  from: number
  to: number
  wallId: string
}

/** 구간의 벽에서 문·창을 낼 수 있는 자리들. 다른 문·창, 닿아 있는 벽을 뺀다. */
export function freeRanges(scene: Scene, plan: Plan, span: Span, shape: { sillHeight: number; height: number }, ignoreId?: string): FreeRange[] {
  const visible = visibleFace(scene, plan, span)
  const t = (p: Point) => dot(minus(p, span.start), span.u)
  return span.parts.filter((p) => p.kind === 'walls').flatMap((part) => {
    const taken = Object.values(scene.openings).filter((o) => o.position.wallId === part.id && o.id !== ignoreId
      && o.sillHeight < shape.sillHeight + shape.height && shape.sillHeight < o.sillHeight + o.height)
      .map((o) => [t(o.position) - o.width / 2, t(o.position) + o.width / 2] as const)
    // 중간에 닿은 벽. 닿은 벽이 문·창의 아래까지만 올라오면 막지 않는다.
    const joints = Object.values(scene.walls).flatMap((w) => {
      if (w.levelId !== span.levelId || span.parts.some((p) => p.id === w.id) || (wallHeight(scene, w) ?? 0) <= shape.sillHeight) return []
      const v = unit(w.start, w.end)
      const steep = Math.abs(span.u.x * v.y - span.u.y * v.x)
      if (steep < 0.1) return []
      return [w.start, w.end].filter((p) => distanceToSegment(p, span) <= 2 * TOLERANCE).map(t)
        .concat(crossing(span, w) ?? [])
        .filter((at) => at > visible.from && at < visible.to)
        .map((at) => [at - w.thickness / 2 / steep, at + w.thickness / 2 / steep] as const)
    })
    const free: FreeRange[] = []
    let from = Math.max(part.from, visible.from)
    const end = Math.min(part.to, visible.to)
    for (const [a, b] of [...taken, ...joints].sort((p, q) => p[0] - q[0])) {
      if (a > from && from < end) free.push({ from, to: Math.min(a, end), wallId: part.id })
      from = Math.max(from, b)
    }
    if (end > from) free.push({ from, to: end, wallId: part.id })
    return free
  })
}

/** 벽이 구간을 가로지르는 곳 */
function crossing(span: Span, wall: { start: Point; end: Point }): number | null {
  const n = (p: Point) => span.u.x * (p.y - span.start.y) - span.u.y * (p.x - span.start.x)
  const [a, b] = [n(wall.start), n(wall.end)]
  if (a * b >= 0) return null
  const r = a / (a - b)
  const t = dot(minus({ x: wall.start.x + r * (wall.end.x - wall.start.x), y: wall.start.y + r * (wall.end.y - wall.start.y) }, span.start), span.u)
  return t > 0 && t < span.length ? t : null
}

/** 벽 위의 한 점을 사이에 둔 토막들. 양쪽이 모두 방이면 방마다 하나씩 나온다. */
export const edgesAt = (plan: Plan, lineId: string, p: Point): Edge[] =>
  plan.edges.filter((e) => e.id === lineId && dot(minus(p, e.a), minus(p, e.b)) <= 0)

/** 안내와 함께, 고를 수 있는 것들을 자료로 넘기는 실패 */
export class EditProblem extends SceneError {
  readonly details: Record<string, unknown>
  constructor(message: string, details: Record<string, unknown> = {}, code: 'INVALID' | 'NOT_FOUND' = 'INVALID') {
    super(code, message)
    this.details = details
  }
}
