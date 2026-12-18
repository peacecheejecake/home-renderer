import { applyChanges, type Change } from './changes.ts'
import { updateEntity, type EditOrigin } from './commands.ts'
import { SceneError } from './errors.ts'
import { bodyOutline, unitVector, wallOutline } from './geometry.ts'
import { bodyPoint, partSolids, placementSolids, type Solid } from './parts.ts'
import { findEntity, type Fixture, type Placement, type Point, type Scene, type Size } from './schema.ts'
import { bodySnapLines, sceneSnapLines, snapToGrid, type SnapGuide, type SnapLine, type SnapSettings } from './snap.ts'
import { TOLERANCE, containsPoint, distance, distanceToSegment, levelTopology, roundPoint } from './topology.ts'
import { sameValue } from './values.ts'
import { wallSides, type WallSide } from './wall-sides.ts'

/**
 * 물체 맞춤, 방향 고정, 상대 위치, 올리기 계산(M2-3). 화면을 모르는 순수 계산이라 평면도, 3D, MCP가 함께 쓴다.
 * 결과 좌표는 mm 정수다. 기울어진 선에서는 반올림 때문에 1mm 안쪽으로 어긋날 수 있고, 이는 TOLERANCE 안이다.
 */

// ── 작은 벡터 계산 ──

const add = (p: Point, d: Point, t: number): Point => ({ x: p.x + d.x * t, y: p.y + d.y * t })
const plus = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y })
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
const times = (a: Point, t: number): Point => ({ x: a.x * t, y: a.y * t })
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}
const nearest = <T extends { distance: number }>(items: readonly T[]): T | undefined =>
  items.reduce<T | undefined>((best, item) => (!best || item.distance < best.distance ? item : best), undefined)
/** 각도를 0 이상 360 미만으로, 소수 셋째 자리까지 */
const normalizeAngle = (degrees: number) => ((Math.round(degrees * 1000) / 1000) % 360 + 360) % 360 + 0

/** 볼록 다각형 두 개가 겹친 깊이. 분리축마다 겹친 길이 중 가장 작은 값이다. 0 이하면 떨어져 있거나 맞닿아 있다. */
function overlapDepth(a: readonly Point[], b: readonly Point[]): number {
  let depth = Infinity
  for (const polygon of [a, b]) {
    for (let i = 0; i < polygon.length; i++) {
      const p = polygon[i]!
      const q = polygon[(i + 1) % polygon.length]!
      const length = distance(p, q)
      if (length === 0) continue
      const axis = { x: -(q.y - p.y) / length, y: (q.x - p.x) / length }
      const range = (points: readonly Point[]) => {
        const values = points.map((point) => dot(point, axis))
        return [Math.min(...values), Math.max(...values)] as const
      }
      const [aMin, aMax] = range(a)
      const [bMin, bMax] = range(b)
      depth = Math.min(depth, Math.min(aMax, bMax) - Math.max(aMin, bMin))
    }
  }
  return depth
}

// ── 방향 고정 ──

/** 끄는 방향 고정. 평면도의 가로(x)나 세로(y)로만 움직인다. null이면 고정하지 않는다. */
export type AxisLock = 'x' | 'y' | null

/** Shift로 고정할 때 쓸 축: from에서 to까지 많이 움직인 쪽. 같으면 가로다. */
export function dragAxis(from: Point, to: Point): 'x' | 'y' {
  return Math.abs(to.y - from.y) > Math.abs(to.x - from.x) ? 'y' : 'x'
}

/** 끈 끝점을 고정한 축 위로 옮긴다. 다른 축은 from의 값 그대로다. */
export function lockDrag(from: Point, to: Point, lock: AxisLock): Point {
  if (lock === 'x') return { x: to.x, y: from.y }
  if (lock === 'y') return { x: from.x, y: to.y }
  return { ...to }
}

// ── 벽면 ──

/**
 * 방 안에서 보이는 벽면 한 조각. 다른 벽에 가려진 부분을 빼고, 마주 보는 방이 바뀌는 곳에서 나눈다.
 * 한 줄로 이어진 벽(나뉜 벽)의 같은 쪽 면은 두께가 같으면 한 조각으로 합친다.
 * 문·창이 있는 자리도 조각에 든다.
 */
export interface WallFacePiece {
  /** 이 조각을 이루는 벽과 그 벽의 면. start에서 end 쪽 순서다. */
  faces: { wallId: string; side: WallSide }[]
  /** 마주 보는 방. 방을 지정하지 않은 영역이거나 집 바깥이면 null */
  roomId: string | null
  /** 벽면 위의 양 끝. 방향은 첫 벽의 start에서 end 쪽이다. 정수가 아닐 수 있다. */
  start: Point
  end: Point
  /** 벽에서 방 쪽으로 향하는 단위 벡터 */
  normal: Point
}

/** 면이 다른 벽에 가려졌는지 볼 때 벽면에서 더 떨어지는 거리 */
const PROBE = 0.1

/** 한 층의 보이는 벽면 조각들 */
export function visibleWallFaces(scene: Scene, levelId: string): WallFacePiece[] {
  const walls = Object.values(scene.walls).filter((w) => w.levelId === levelId && distance(w.start, w.end) > 0)
  if (walls.length === 0) return []
  const sides = wallSides(scene, levelId)
  const { corners } = levelTopology(scene, levelId)
  const pieces: WallFacePiece[] = []
  for (const wall of walls) {
    const length = distance(wall.start, wall.end)
    const u = unit(wall.start, wall.end)
    const blockers = [
      ...walls.filter((w) => w.id !== wall.id).map((w) => wallOutline(w)),
      ...corners.map((c) => c.outline),
    ].filter((outline) => outline.length > 0)
    for (const side of ['left', 'right'] as const) {
      const sign = side === 'left' ? -1 : 1
      const normal = { x: -sign * u.y, y: sign * u.x }
      const half = wall.thickness / 2
      const probe = (t: number) => add(add(wall.start, u, t), normal, half + PROBE)
      // 가려진 구간: 면을 따라가는 선이 다른 벽 속에 있는 곳
      const covered: [number, number][] = []
      for (const outline of blockers) {
        const cuts = [0, length, ...crossings(probe(0), probe(length), outline).map((r) => r * length)].sort((a, b) => a - b)
        for (let i = 1; i < cuts.length; i++) {
          const [from, to] = [cuts[i - 1]!, cuts[i]!]
          if (to > from && containsPoint(outline, probe((from + to) / 2))) covered.push([from, to])
        }
      }
      const visible = subtract([[0, length]], covered)
      const stretches = sides.get(wall.id)?.[side] ?? []
      for (const [from, to] of visible) {
        for (const stretch of stretches) {
          const a = Math.max(from, stretch.offset)
          const b = Math.min(to, stretch.offset + stretch.width)
          if (b - a <= TOLERANCE) continue
          const face = (t: number) => add(add(wall.start, u, t), normal, half)
          pieces.push({ faces: [{ wallId: wall.id, side }], roomId: stretch.roomId, start: face(a), end: face(b), normal })
        }
      }
    }
  }
  return mergeCollinear(pieces)
}

/** 선분 from→to가 다각형의 변과 만나는 곳의 비율(0~1) */
function crossings(from: Point, to: Point, polygon: readonly Point[]): number[] {
  const d = minus(to, from)
  const found: number[] = []
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!
    const e = minus(b, a)
    const c = cross(d, e)
    if (Math.abs(c) < 1e-12) return
    const t = cross(minus(a, from), e) / c
    const s = cross(minus(a, from), d) / c
    if (t > 0 && t < 1 && s >= 0 && s <= 1) found.push(t)
  })
  return found
}

/** 구간 목록에서 다른 구간들을 뺀다. */
function subtract(ranges: [number, number][], holes: readonly [number, number][]): [number, number][] {
  let result = ranges
  for (const [h0, h1] of holes) {
    result = result.flatMap(([a, b]): [number, number][] => {
      if (h1 <= a || h0 >= b) return [[a, b]]
      const parts: [number, number][] = [[a, Math.min(b, h0)], [Math.max(a, h1), b]]
      return parts.filter(([x, y]) => y > x)
    })
  }
  return result
}

/** 같은 직선 위에서 끝이 맞닿은, 같은 방을 보는 조각을 합친다. 나뉜 벽의 면이 하나로 보이게 하기 위해서다. */
function mergeCollinear(pieces: WallFacePiece[]): WallFacePiece[] {
  const result = pieces.map((p) => ({ ...p, faces: [...p.faces] }))
  let merged = true
  while (merged) {
    merged = false
    outer: for (let i = 0; i < result.length; i++) {
      for (let j = 0; j < result.length; j++) {
        if (i === j) continue
        const a = result[i]!
        const b = result[j]!
        if (a.roomId !== b.roomId || dot(a.normal, b.normal) < 1 - 1e-9) continue
        if (Math.abs(dot(minus(b.start, a.start), a.normal)) > TOLERANCE / 2) continue
        const along = unit(a.start, a.end)
        const [bStart, bEnd] = dot(minus(b.end, b.start), along) >= 0 ? [b.start, b.end] : [b.end, b.start]
        if (distance(a.end, bStart) <= TOLERANCE) {
          result[i] = { ...a, end: bEnd, faces: [...a.faces, ...b.faces] }
        } else continue
        result.splice(j, 1)
        merged = true
        break outer
      }
    }
  }
  return result
}

/** 벽 가운데 맞춤선이 방 안으로 뻗는 길이. 문·창, 다른 물체와 나란히 맞추는 거리와 같다. */
const ALIGN_RANGE = 3000

/**
 * 보이는 벽면 조각의 가운데에서 방 쪽으로 수직으로 뻗은 중심선. 물체의 중심선이나 끝선이 여기에 맞는다.
 * 벽면에 붙이는 맞춤(extend 0)보다 늦게 맞으므로 벽에 붙이기를 방해하지 않는다.
 */
export function wallCenterLines(faces: readonly WallFacePiece[]): SnapLine[] {
  return faces.map((face) => {
    const middle = { x: (face.start.x + face.end.x) / 2, y: (face.start.y + face.end.y) / 2 }
    // extend가 0이면 닿는 면으로 취급되므로 아주 조금 늘인다.
    return { start: middle, end: add(middle, face.normal, ALIGN_RANGE), role: 'center', extend: 1 }
  })
}

// ── 물체 맞춤 ──

/** 상대 위치의 정렬 */
export type Alignment = 'start' | 'center' | 'end'

/** 물체 하나를 맞춘 결과 */
export interface BodySnap<P extends Point = Point> {
  /** 맞춘 뒤의 바닥면 중심. x, y 말고는(바닥에서의 높이 등) 넘겨받은 값 그대로다. */
  position: P
  /** 화면에 보일 기준선 */
  guides: SnapGuide[]
  /** 맞은 대상 선 */
  targets: SnapLine[]
}

export interface BodySnapOptions {
  snap: SnapSettings
  /** 맞춤 거리(mm). 화면 거리를 배율로 나눈 값이다. */
  reach: number
  /** 함께 움직이는 것(자기 자신 등)의 id. 맞춤 대상에서 뺀다. */
  ignore?: readonly string[]
  /** 이미 벽면에 붙은 방향(단위 벡터). 그 방향으로는 다시 움직이지 않는다. */
  fixed?: Point | null
  /**
   * 방향 고정. 넘겨받은 위치에서 이 축으로만 움직여 맞는 자리를 찾고, 다른 축의 값은 그대로 둔다.
   * 넘겨받는 위치는 lockDrag로 이미 축 위에 놓은 것이어야 한다. fixed와 함께 쓰면 그 방향과 수직인 축일 때만 움직인다.
   * 다른 축은 반올림도 하지 않으므로, 길이를 mm 정수로 지키려면 그 축의 값을 정수로 넘긴다(끌기 시작한 물체의 위치는 정수다).
   */
  lock?: AxisLock
  /** 벽면 가운데에도 맞출지. 기본은 맞춘다. */
  wallCenters?: boolean
  /** 미리 계산한 visibleWallFaces. 끄는 동안 매번 계산하지 않게 넘길 수 있다. */
  faces?: readonly WallFacePiece[]
}

interface Hit {
  line: SnapLine
  target: SnapLine
  normal: Point
  gap: number
  /** 맞추려면 더 옮겨야 하는 양 */
  move: Point
  distance: number
}

/**
 * 움직이는 선마다 나란한 대상 선과의 거리를 잰다. axis가 있으면 그 방향으로만 움직여 닿을 때의 이동 거리로 재고,
 * 그 방향으로 닿을 수 없는 선(축과 나란한 선)은 뺀다. axis가 없으면 snapLines와 같은 계산이다.
 */
function findHits(moving: readonly SnapLine[], targets: readonly SnapLine[], reach: number, axis: Point | null): Hit[] {
  return moving.flatMap((line) => {
    const d = unit(line.start, line.end)
    return targets.flatMap((target) => {
      const direction = unit(target.start, target.end)
      if (Math.abs(cross(d, direction)) > 1e-3 || (target.extend === 0 && line.role === 'center')) return []
      const normal = { x: -direction.y, y: direction.x }
      const gap = dot(minus(target.start, line.start), normal)
      let move = times(normal, gap)
      let size = Math.abs(gap)
      if (axis) {
        const along = dot(normal, axis)
        if (Math.abs(along) < 1e-3) return []
        move = times(axis, gap / along)
        size = Math.abs(gap / along)
      }
      if (size > reach) return []
      const length = distance(target.start, target.end)
      // 축으로만 움직이면 대상 선을 따라서도 움직이므로 옮긴 뒤의 자리에서 범위를 본다.
      const shifted = axis ? move : { x: 0, y: 0 }
      const spans = [line.start, line.end].map((p) => dot(minus(plus(p, shifted), target.start), direction))
      const slack = target.extend || reach
      if (Math.max(...spans) < -slack || Math.min(...spans) > length + slack) return []
      // 같은 거리라면 끝선은 끝선에, 중심선은 중심선에 맞추는 쪽이 자연스럽다.
      const mixed = line.role === target.role ? 0 : 1e-3
      return [{ line, target, normal, gap, move, distance: size + mixed }]
    })
  })
}

/** 닿는 면(extend 0)을 먼저, 그다음 가까운 것 */
const best = (hits: readonly Hit[]) => nearest(hits.filter((h) => h.target.extend === 0)) ?? nearest(hits)

function guideOf({ line, target }: Hit, delta: Point): SnapGuide {
  const direction = unit(target.start, target.end)
  const ends = [target.start, target.end, add(line.start, delta, 1), add(line.end, delta, 1)]
    .map((p) => dot(minus(p, target.start), direction))
  return { start: add(target.start, direction, Math.min(...ends)), end: add(target.start, direction, Math.max(...ends)) }
}

/**
 * 물체를 벽면, 벽면의 가운데, 문·창, 설비, 배치의 끝선과 중심선에 맞춘다. 맞지 않은 방향은 격자에 맞춘다.
 * 서로 다른 두 방향까지 함께 맞추고, 벽면에 닿는 맞춤이 멀리서 나란히 맞추는 것보다 먼저다.
 * 방향을 고정하면 고정한 축으로만 움직이며 다른 축의 값은 1mm도 바꾸지 않는다.
 * x, y 말고는 바꾸지 않으므로 바닥에서의 높이는 언제나 그대로다.
 * wallCenters가 false이고 lock이 없으면 editor-2d의 설비 편집이 쓰던 계산과 결과가 같다.
 */
export function snapBody<P extends Point>(
  scene: Scene, levelId: string, body: { position: P; rotation: number; size: Pick<Size, 'width' | 'depth'> },
  options: BodySnapOptions,
): BodySnap<P> {
  const { snap, reach, ignore = [], fixed = null, lock = null, wallCenters = true } = options
  const at = body.position
  const done = (p: Point, hits: Hit[] = [], guides: SnapGuide[] = []): BodySnap<P> =>
    ({ position: { ...at, x: p.x, y: p.y }, guides, targets: hits.map((h) => h.target) })
  const round = (n: number) => Math.round(n) + 0

  if (!snap.enabled) {
    if (lock) return done({ ...at, [lock]: round(at[lock]) })
    return done(roundPoint(at))
  }
  const faces = wallCenters ? options.faces ?? visibleWallFaces(scene, levelId) : []
  const targets = [...sceneSnapLines(scene, levelId, ignore), ...wallCenterLines(faces)]
    .filter((l) => (l.extend === 0 ? snap.line : snap.axis))
  const moving = bodySnapLines({ position: { x: at.x, y: at.y, elevation: 0 }, rotation: body.rotation, size: { ...body.size, height: 1 } })

  if (lock) {
    const axis = lock === 'x' ? { x: 1, y: 0 } : { x: 0, y: 1 }
    // 붙은 벽면에서 떨어지는 방향으로 고정했으면 움직이지 않는다.
    if (fixed && Math.abs(dot(axis, fixed)) > 1e-6) return done({ x: at.x, y: at.y })
    const first = best(findHits(moving, targets, reach, axis))
    const value = first ? at[lock] + dot(first.move, axis) : snapToGrid(at[lock], snap, reach)
    const p = { x: at.x, y: at.y, [lock]: round(value) }
    return first ? done(p, [first], [guideOf(first, first.move)]) : done(p)
  }

  const hits = findHits(moving, targets, reach, null)
  const first = best(hits)
  const second = first && best(hits.filter((h) => Math.abs(cross(h.normal, first.normal)) > 0.1))
  const used = first ? (second ? [first, second] : [first]) : []
  let delta = first ? first.move : { x: 0, y: 0 }
  if (first && second) {
    const c = cross(first.normal, second.normal)
    delta = {
      x: (first.gap * second.normal.y - second.gap * first.normal.y) / c,
      y: (second.gap * first.normal.x - first.gap * second.normal.x) / c,
    }
  }
  const allowed = fixed ? minus(delta, times(fixed, dot(delta, fixed))) : delta
  const p = plus(at, allowed)
  const normals = [...used.map((h) => h.normal), ...(fixed ? [fixed] : [])]
  const free = (axis: Point) => normals.every((n) => Math.abs(dot(n, axis)) < 1e-6)
  if (free({ x: 1, y: 0 })) p.x = snapToGrid(p.x, snap, reach)
  if (free({ x: 0, y: 1 })) p.y = snapToGrid(p.y, snap, reach)
  return done(roundPoint(p), used, used.map((h) => guideOf(h, delta)))
}

// ── 상대 위치 ──

/** 상대 위치로 놓을 때 알릴 것. 모두 자리는 정해지며, 배치를 막지 않는다. */
export interface RelativeNote {
  /**
   * TOO_WIDE: 가구가 벽면 조각보다 넓다. 정렬한 대로 놓아 벽면 밖으로 나간다.
   * NO_ROOM: 띄울 거리(inset)까지 넣을 자리가 없어 벽면 끝에 맞췄다.
   * HITS_WALL: 놓은 자리가 벽과 겹친다(방이 좁거나 가구가 벽면보다 넓을 때).
   */
  code: 'TOO_WIDE' | 'NO_ROOM' | 'HITS_WALL'
  message: string
}

export interface RelativePlacement {
  /** 바닥면 중심. 바닥에서의 높이는 부르는 쪽이 정한다. */
  position: Point
  rotation: number
  notes: RelativeNote[]
}

export interface AgainstWallRequest {
  wallId: string
  /** 벽의 어느 면인지(start에서 end를 볼 때). 없으면 아래 조건에 맞는 면 중에서 고른다. */
  side?: WallSide
  /** 이 방을 보는 조각만 쓴다. */
  roomId?: string
  /** 여러 조각이 남으면 이 점에서 가장 가까운 것. 없으면 가장 긴 것(방을 보는 조각 우선)이다. */
  near?: Point
  size: Pick<Size, 'width' | 'depth'>
  /** 벽면 조각의 어느 쪽에 맞출지. start는 조각에서 벽의 start에 가까운 끝이다. 기본은 center다. */
  align?: Alignment
  /** 벽면에서 뒷면까지 띄울 거리(mm). 기본 0 */
  gap?: number
  /** start나 end로 맞출 때 그 끝에서 띄울 거리(mm). center에서는 쓰지 않는다. 기본 0 */
  inset?: number
}

const formatMm = (mm: number) => `${Math.round(mm).toLocaleString('ko-KR')}mm`

function checkDistances(...values: (number | undefined)[]) {
  for (const v of values) {
    if (v !== undefined && !(Number.isFinite(v) && v >= 0)) throw new SceneError('INVALID', '띄울 거리는 0 이상이어야 합니다')
  }
}
function checkSize(size: Pick<Size, 'width' | 'depth'>) {
  if (![size.width, size.depth].every((v) => Number.isFinite(v) && v > 0)) throw new SceneError('INVALID', '가구의 크기가 잘못됐습니다')
}

/** 놓을 자리가 벽과 겹치면 알린다. 맞닿거나 반올림으로 1mm 안쪽에 든 것은 겹침이 아니다. */
function wallHits(scene: Scene, levelId: string, outline: readonly Point[]): RelativeNote[] {
  const hit = Object.values(scene.walls).filter((w) => w.levelId === levelId && distance(w.start, w.end) > 0
    && overlapDepth(wallOutline(w), outline) > TOLERANCE)
  return hit.length === 0 ? [] : [{ code: 'HITS_WALL', message: `놓을 자리가 벽(${hit.map((w) => w.id).join(', ')})과 겹칩니다.` }]
}

/**
 * 벽면에 뒷면을 붙여 놓을 자리. 앞면이 방 쪽을 본다. 벽이 기울어져 있으면 그만큼 돌린다.
 * 벽면은 다른 벽에 가려지지 않고 보이는 조각 기준이라, 모서리에서 두께가 다른 벽이 만나도 안쪽 면에 맞는다.
 * 벽이 없거나 조건에 맞는 면이 없으면 NOT_FOUND, 크기나 거리가 잘못됐으면 INVALID 오류다.
 */
export function placeAgainstWall(scene: Scene, request: AgainstWallRequest): RelativePlacement {
  const { wallId, side, roomId, near, size, align = 'center', gap = 0, inset = 0 } = request
  checkSize(size)
  checkDistances(gap, inset)
  const wall = findEntity(scene, 'walls', wallId)
  if (!wall) throw new SceneError('NOT_FOUND', `벽 ${wallId}이 없습니다`)
  const pieces = visibleWallFaces(scene, wall.levelId).filter((p) =>
    p.faces.some((f) => f.wallId === wallId && (side === undefined || f.side === side))
    && (roomId === undefined || p.roomId === roomId))
  const piece = near
    ? nearest(pieces.map((p) => ({ p, distance: distanceToSegment(near, p) })))?.p
    : [...pieces].sort((a, b) => Number(b.roomId !== null) - Number(a.roomId !== null)
      || distance(b.start, b.end) - distance(a.start, a.end))[0]
  if (!piece) throw new SceneError('NOT_FOUND', `벽 ${wallId}에 조건에 맞는 보이는 면이 없습니다`)

  const length = distance(piece.start, piece.end)
  const along = unit(piece.start, piece.end)
  const half = size.width / 2
  const notes: RelativeNote[] = []
  let center = align === 'start' ? inset + half : align === 'end' ? length - inset - half : length / 2
  if (size.width > length + TOLERANCE) {
    notes.push({ code: 'TOO_WIDE', message: `가구 너비 ${formatMm(size.width)}가 벽면 ${formatMm(length)}보다 넓습니다.` })
  } else if (center - half < -TOLERANCE || center + half > length + TOLERANCE) {
    center = Math.max(half, Math.min(length - half, center))
    notes.push({ code: 'NO_ROOM', message: `띄울 거리를 둘 자리가 없어 벽면 끝에서 ${formatMm(length - size.width)} 띄웠습니다.` })
  }
  const position = roundPoint(add(add(piece.start, along, center), piece.normal, gap + size.depth / 2))
  const rotation = normalizeAngle((Math.atan2(-piece.normal.x, piece.normal.y) * 180) / Math.PI)
  const outline = bodyOutline({ position: { ...position, elevation: 0 }, rotation, size: { ...size, height: 1 } })
  return { position, rotation, notes: [...notes, ...wallHits(scene, wall.levelId, outline)] }
}

/** 물체의 한 면. 앞면을 보고 섰을 때의 왼쪽과 오른쪽이다. */
export type BodySide = 'left' | 'right' | 'front' | 'back'

export interface BesideRequest {
  /** 기준이 되는 배치나 설비 */
  targetId: string
  /** 기준 물체의 어느 면 옆에 놓을지 */
  side: BodySide
  size: Pick<Size, 'width' | 'depth'>
  /**
   * 기준 물체의 그 면을 따라 어디에 맞출지. 기본은 start다.
   * 왼쪽·오른쪽 면이면 start는 뒷면, end는 앞면을 맞춘다(벽에 붙은 가구 옆에 놓으면 뒷면이 벽에 붙는다).
   * 앞·뒷면이면 start는 왼쪽, end는 오른쪽 끝을 맞춘다.
   */
  align?: Alignment
  /** 기준 물체와 띄울 거리(mm). 기본 0 */
  gap?: number
}

/**
 * 다른 가구나 설비 옆에 같은 방향으로 놓을 자리. 기준 물체가 없으면 NOT_FOUND 오류다.
 * 벽과 겹치면 HITS_WALL로 알린다. 다른 가구와의 충돌은 간격·충돌 계산이 알린다.
 */
export function placeBeside(scene: Scene, request: BesideRequest): RelativePlacement {
  const { targetId, side, size, align = 'start', gap = 0 } = request
  checkSize(size)
  checkDistances(gap)
  const target = findEntity(scene, 'placements', targetId) ?? findEntity(scene, 'fixtures', targetId)
  if (!target) throw new SceneError('NOT_FOUND', `${targetId}이 없습니다`)
  const sideways = side === 'left' || side === 'right'
  // 기준 물체 좌표에서: 면에 수직인 축의 거리와 면을 따라가는 축의 거리
  const out = (sideways ? target.size.width + size.width : target.size.depth + size.depth) / 2 + gap
  const [mine, theirs] = sideways ? [size.depth, target.size.depth] : [size.width, target.size.width]
  const shift = align === 'start' ? (mine - theirs) / 2 : align === 'end' ? (theirs - mine) / 2 : 0
  const sign = side === 'right' || side === 'front' ? 1 : -1
  const local = sideways ? { x: sign * out, y: shift } : { x: shift, y: sign * out }
  const position = roundPoint(bodyPoint(target, local))
  const rotation = target.rotation
  const outline = bodyOutline({ position: { ...position, elevation: 0 }, rotation, size: { ...size, height: 1 } })
  return { position, rotation, notes: wallHits(scene, target.levelId, outline) }
}

// ── 올리기 ──

type Base = Placement | Fixture

function solidsOf(scene: Scene, body: Base): Solid[] {
  return 'item' in body ? placementSolids(scene, body).solids : partSolids(undefined, body.size)
}

/** 부품의 평면 범위(원기둥은 감싸는 사각형)를 장면 좌표로 */
function solidOutline(body: Base, solid: Solid): Point[] {
  const { min, max } = solid
  return [[min.x, min.y], [max.x, min.y], [max.x, max.y], [min.x, max.y]].map(([x, y]) => bodyPoint(body, { x: x!, y: y! }))
}

/** below의 부품 중 footprint와 겹치는(맞닿기만 한 것은 빼고) 것의 윗면 높이들 */
function topsUnder(scene: Scene, below: Base, footprint: readonly Point[]): number[] {
  return solidsOf(scene, below)
    .filter((s) => overlapDepth(solidOutline(below, s), footprint) > TOLERANCE)
    .map((s) => below.position.elevation + s.max.z)
}

/**
 * body를 below 위에 올릴 때의 바닥에서의 높이(mm 정수). body가 놓일 자리 아래에 있는 부품 중 가장 높은 윗면이다.
 * 부품이 없으면 below의 전체 상자 윗면이다. 평면에서 겹치지 않으면(맞닿기만 해도) null이다.
 */
export function stackElevation(
  scene: Scene, belowId: string, body: { position: Point; rotation: number; size: Pick<Size, 'width' | 'depth'> },
): number | null {
  const below = findEntity(scene, 'placements', belowId) ?? findEntity(scene, 'fixtures', belowId)
  if (!below) throw new SceneError('NOT_FOUND', `${belowId}이 없습니다`)
  const footprint = bodyOutline({ position: { x: body.position.x, y: body.position.y, elevation: 0 }, rotation: body.rotation, size: { ...body.size, height: 1 } })
  const tops = topsUnder(scene, below, footprint)
  return tops.length === 0 ? null : Math.round(Math.max(...tops))
}

/**
 * upper가 lower 위에 얹혀 있는지: 같은 층이고, 평면에서 겹치는 lower의 부품 중 하나의 윗면에 upper의 바닥이 있다.
 * 옆에 맞닿아 나란히 있는 것(벽걸이 장 등)이나 위에 떠 있는 것은 얹힌 것이 아니다.
 */
function restsOn(scene: Scene, upper: Placement, lower: Base): boolean {
  if (upper.id === lower.id || upper.levelId !== lower.levelId) return false
  return topsUnder(scene, lower, bodyOutline(upper)).some((top) => Math.abs(top - upper.position.elevation) <= TOLERANCE)
}

/**
 * baseId(배치나 설비) 위에 얹힌 배치들. 얹힌 것 위에 또 얹힌 것도 모두, 가까운 것부터 돌려준다.
 * 부모 관계를 저장하지 않고 매번 위치로 계산한다. 서로 얹힌 것처럼 보이는 경우가 있어도 한 번씩만 본다.
 */
export function stackedOn(scene: Scene, baseId: string): string[] {
  const base = findEntity(scene, 'placements', baseId) ?? findEntity(scene, 'fixtures', baseId)
  if (!base) return []
  const candidates = Object.values(scene.placements).filter((p) => p.levelId === base.levelId)
  const seen = new Set([baseId])
  const found: string[] = []
  const queue: Base[] = [base]
  while (queue.length > 0) {
    const lower = queue.shift()!
    for (const upper of candidates) {
      if (seen.has(upper.id) || !restsOn(scene, upper, lower)) continue
      seen.add(upper.id)
      found.push(upper.id)
      queue.push(upper)
    }
  }
  return found
}

/** 옮긴 뒤의 자세. 없는 필드는 그대로다. */
export interface BodyPose {
  position?: { x: number; y: number; elevation: number }
  rotation?: number
}

/** 함께 옮길 배치 하나의 새 자세 */
export interface CarriedBody {
  id: string
  position: { x: number; y: number; elevation: number }
  rotation: number
}

/**
 * baseId를 next로 옮기거나 돌릴 때, 위에 얹힌 배치들이 함께 움직인 자리. 기준 물체와 한 덩어리로 움직인다.
 * 좌표는 mm 정수, 바닥에서의 높이는 기준 물체가 오르내린 만큼 바뀌고 0 아래로 내려가지 않는다.
 */
export function carryStacked(scene: Scene, baseId: string, next: BodyPose): CarriedBody[] {
  const base = findEntity(scene, 'placements', baseId) ?? findEntity(scene, 'fixtures', baseId)
  if (!base) throw new SceneError('NOT_FOUND', `${baseId}이 없습니다`)
  const to = { position: next.position ?? base.position, rotation: next.rotation ?? base.rotation }
  const { x: cos, y: sin } = unitVector(base.rotation)
  const lift = to.position.elevation - base.position.elevation
  return stackedOn(scene, baseId).map((id) => {
    const body = scene.placements[id]!
    const d = minus(body.position, base.position)
    const local = { x: d.x * cos + d.y * sin, y: -d.x * sin + d.y * cos }
    const p = roundPoint(bodyPoint(to, local))
    return {
      id,
      position: { ...p, elevation: Math.max(0, Math.round(body.position.elevation + lift)) + 0 },
      rotation: normalizeAngle(body.rotation + to.rotation - base.rotation),
    }
  })
}

/**
 * baseId를 옮기거나 돌리고, 얹힌 배치를 함께 옮기는 변경. 기준 물체는 배치나 설비다.
 * 기준 물체를 지키느라(사용자 값) 옮기지 못하면 아무것도 바꾸지 않는다. 얹힌 것 중 지켜야 하는 것은 그대로 두고 onSkip으로 알린다.
 */
export function moveWithStacked(scene: Scene, baseId: string, next: BodyPose, origin: EditOrigin = { source: 'user' }): Change[] {
  const kind = findEntity(scene, 'placements', baseId) ? 'placements' as const : 'fixtures' as const
  const base = findEntity(scene, kind, baseId)
  if (!base) throw new SceneError('NOT_FOUND', `${baseId}이 없습니다`)
  const carried = carryStacked(scene, baseId, next)
  const patchOf = (current: { position: unknown; rotation: number }, wanted: BodyPose) => Object.fromEntries(
    Object.entries(wanted).filter(([field, value]) => value !== undefined
      && !sameValue((current as Record<string, unknown>)[field], value)))
  const basePatch = patchOf(base, {
    ...(next.position && { position: { ...next.position } }),
    ...(next.rotation !== undefined && { rotation: normalizeAngle(next.rotation) }),
  })
  if (Object.keys(basePatch).length === 0) return []
  const changes = updateEntity(scene, kind, baseId, basePatch, origin)
  if (changes.length === 0) return []
  let after = applyChanges(scene, changes)
  for (const body of carried) {
    const patch = patchOf(after.placements[body.id]!, { position: body.position, rotation: body.rotation })
    if (Object.keys(patch).length === 0) continue
    const more = updateEntity(after, 'placements', body.id, patch, origin)
    changes.push(...more)
    after = applyChanges(after, more)
  }
  return changes
}
