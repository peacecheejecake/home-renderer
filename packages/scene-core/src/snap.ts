import { bodyOutline, openingOutline, wallOutline } from './geometry.ts'
import { findEntity, type Fixture, type Placement, type Point, type Scene } from './schema.ts'
import { TOLERANCE, distance, distanceToSegment, roundPoint } from './topology.ts'

/**
 * 맞춤 계산. 화면을 모르므로 맞춤 거리(reach)는 mm로 받는다. 호출하는 쪽이 화면 거리를 배율로 나눠 준다.
 * 결과의 좌표는 mm 정수라 기울어진 선에서는 1mm 안쪽으로 벗어날 수 있고, 이는 TOLERANCE 안이다.
 */

export interface SnapSettings {
  enabled: boolean
  /** 선의 끝점 */
  endpoint: boolean
  /** 선과 선, 선과 기준선이 만나는 점 */
  intersection: boolean
  /** 벽과 경계선 위의 점 */
  line: boolean
  /** 수평·수직·직각, 그리고 다른 끝점과 나란한 자리 */
  axis: boolean
  grid: boolean
  /** 격자 간격(mm) */
  gridSize: number
}

export const DEFAULT_SNAP: SnapSettings = {
  enabled: true, endpoint: true, intersection: true, line: true, axis: true, grid: true, gridSize: 50,
}

export type SnapType = 'endpoint' | 'intersection' | 'line' | 'axis' | 'grid'

/** 맞춰진 기준선. 화면에 표시할 구간이다. */
export interface SnapGuide {
  start: Point
  end: Point
}

export interface SnapTargets {
  points: readonly Point[]
  /** thickness가 있으면, 맞춤 거리 밖이어도 두께 안에서는 중심선에 맞춘다. */
  segments: readonly { start: Point; end: Point; thickness?: number }[]
  /** 수평·수직을 맞출 기준점. 그리던 선의 시작점이나 끄는 모서리와 이어진 반대쪽 끝이다. */
  origins?: readonly Point[]
  /** origins에서 뻗는 추가 방향(단위 벡터). 앞서 그린 기울어진 벽과의 직각 등에 쓴다. */
  directions?: readonly Point[]
}

export interface PointSnap {
  point: Point
  /** 아무것에도 맞지 않았으면 null */
  type: SnapType | null
  guides: SnapGuide[]
}

interface Guide {
  /** 벽과 경계선은 0, 기준점의 축은 1, 다른 끝점과 나란한 선은 2 */
  rank: 0 | 1 | 2
  through: Point
  /** 단위 벡터 */
  direction: Point
  /** 유한한 선이면 through에서 끝까지의 길이 */
  length: number | null
  foot: Point
  distance: number
}

const X = { x: 1, y: 0 }
const Y = { x: 0, y: 1 }
const add = (p: Point, d: Point, t: number): Point => ({ x: p.x + d.x * t, y: p.y + d.y * t })
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}

const nearest = <T extends { distance: number }>(items: readonly T[]): T | undefined =>
  items.reduce<T | undefined>((best, item) => (!best || item.distance < best.distance ? item : best), undefined)

/** 격자에 맞춘 값. 맞춤 거리보다 멀면 그대로 둔다. */
export function snapToGrid(
  value: number, { enabled, grid, gridSize }: SnapSettings, reach: number,
): number {
  if (!enabled || !grid || !(gridSize > 0)) return value
  const rounded = Math.round(value / gridSize) * gridSize
  return Math.abs(rounded - value) <= reach ? rounded : value
}

/**
 * 점을 맞춘다. 앞의 것이 맞춤 거리 안에 있으면 뒤의 것은 더 가까워도 쓰지 않는다.
 * 1. 끝점
 * 2. 벽(경계선)끼리, 또는 벽과 기준선이 만나는 점
 * 3. 벽 위의 점
 * 4. 기준선끼리 만나는 점
 * 5. 기준선(수평·수직·직각, 다른 끝점과 나란한 선)
 * 6. 격자
 * 벽을 기준선보다 앞에 두어, 벽 가까이에서 놓은 점이 벽에 닿지 않고 방이 열린 채 남는 일을 막는다.
 */
export function snapPoint(raw: Point, targets: SnapTargets, settings: SnapSettings, reach: number): PointSnap {
  if (!settings.enabled) return { point: roundPoint(raw), type: null, guides: [] }
  const origins = targets.origins ?? []
  const points = targets.points.filter((p) => !origins.some((o) => distance(o, p) <= TOLERANCE))
  if (settings.endpoint) {
    const end = nearest(points.map((p) => ({ p, distance: distance(p, raw) })))
    if (end && end.distance <= reach) return { point: { ...end.p }, type: 'endpoint', guides: [] }
  }

  const guide = (
    rank: Guide['rank'], through: Point, direction: Point, length: number | null, limit: number,
  ): Guide[] => {
    const t = dot(minus(raw, through), direction)
    const foot = add(through, direction, length === null ? t : Math.max(0, Math.min(length, t)))
    const d = distance(foot, raw)
    return d <= limit ? [{ rank, through, direction, length, foot, distance: d }] : []
  }
  const walls = targets.segments.flatMap(({ start, end, thickness = 0 }) =>
    distance(start, end) > 0
      ? guide(0, start, unit(start, end), distance(start, end), Math.max(reach, thickness / 2))
      : [])
  const axes = settings.axis
    ? [
        ...origins.flatMap((o) => [
          X, Y, ...(targets.directions ?? []),
          // 기울어진 벽에 수직으로 닿는 자리
          ...walls.map((w) => ({ x: -w.direction.y, y: w.direction.x })),
        ].flatMap((d) => guide(1, o, d, null, reach))),
        // 나란한 선은 어디에나 있어 다른 맞춤을 방해하기 쉬우므로 더 가까이 왔을 때만 맞춘다.
        ...points.flatMap((p) => [X, Y].flatMap((d) => guide(2, p, d, null, reach * 0.6))),
      ]
    : []

  const shown = (guides: readonly Guide[], point: Point): SnapGuide[] =>
    guides.map((g) =>
      g.length === null
        ? { start: { ...g.through }, end: point }
        : { start: { ...g.through }, end: roundPoint(add(g.through, g.direction, g.length)) })
  const crossings = (first: readonly Guide[], second: readonly Guide[]) =>
    nearest(first.flatMap((a) => second.flatMap((b) => {
      const c = cross(a.direction, b.direction)
      if (a === b || Math.abs(c) < 1e-3) return []
      const t = cross(minus(b.through, a.through), b.direction) / c
      const p = add(a.through, a.direction, t)
      const inside = [a, b].every((g) => {
        const s = dot(minus(p, g.through), g.direction)
        return g.length === null || (s >= -TOLERANCE && s <= g.length + TOLERANCE)
      })
      const d = distance(p, raw)
      // 두꺼운 벽은 맞춤 거리 밖에서도 잡히므로, 그 벽까지의 거리에 맞춰 모서리까지 본다.
      // 여러 기준선이 같은 거리에서 만나면 기준점의 축을 먼저 쓴다.
      return inside && d <= Math.max(reach, a.distance * 1.5) ? [{ p, a, b, distance: d + (a.rank + b.rank) * 1e-6 }] : []
    })))
  const met = (found: ReturnType<typeof crossings>): PointSnap | null => {
    if (!found) return null
    const point = roundPoint(found.p)
    return { point, type: 'intersection', guides: shown([found.a, found.b], point) }
  }
  const along = (g: Guide, type: SnapType): PointSnap => {
    // 남은 한 방향은 격자에 맞춘다.
    const p = { ...g.foot }
    if (g.direction.y === 0) p.x = snapToGrid(p.x, settings, reach)
    else if (g.direction.x === 0) p.y = snapToGrid(p.y, settings, reach)
    const s = dot(minus(p, g.through), g.direction)
    const point = roundPoint(g.length === null || (s >= 0 && s <= g.length) ? p : g.foot)
    return { point, type, guides: shown([g], point) }
  }

  if (settings.intersection) {
    const found = met(crossings(walls, walls)) ?? met(crossings(walls, axes))
    if (found) return found
  }
  const wall = settings.line && nearest(walls)
  if (wall) return along(wall, 'line')
  if (settings.intersection) {
    const found = met(crossings(axes, axes))
    if (found) return found
  }
  const axis = nearest(axes.filter((a) => a.rank === 1)) ?? nearest(axes)
  if (axis) return along(axis, 'axis')

  const point = roundPoint({ x: snapToGrid(raw.x, settings, reach), y: snapToGrid(raw.y, settings, reach) })
  const gridded = settings.grid && settings.gridSize > 0 && point.x % settings.gridSize === 0 && point.y % settings.gridSize === 0
  return { point, type: gridded ? 'grid' : null, guides: [] }
}

/** 한 층의 벽과 경계선을 맞춤 대상으로 바꾼다. ignore는 함께 움직이는 선의 id다. */
export function lineSnapTargets(
  scene: Scene, levelId: string, ignore: readonly string[] = [],
): Pick<SnapTargets, 'points' | 'segments'> {
  const lines = [...Object.values(scene.walls), ...Object.values(scene.dividers)]
    .filter((line) => line.levelId === levelId && !ignore.includes(line.id))
  return { points: lines.flatMap((l) => [l.start, l.end]), segments: lines }
}

/** 물체의 끝선과 중심선, 또는 그것을 맞출 대상 */
export interface SnapLine {
  start: Point
  end: Point
  role: 'edge' | 'center'
  /**
   * 선을 양쪽으로 이만큼(mm) 늘인 자리까지 맞춘다. 0이면 물체가 실제로 닿을 수 있는 면이고,
   * 끝선만 맞으며 다른 대상보다 먼저 맞는다.
   */
  extend: number
}

type Body = Pick<Fixture | Placement, 'position' | 'rotation' | 'size'>
/** 문·창이나 다른 물체와 나란히 맞추는 거리. 더 먼 것까지 맞추면 엉뚱한 기준선이 자꾸 잡힌다. */
const ALIGN_RANGE = 3000
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** 물체의 끝선 네 개와 중심선 두 개 */
export function bodySnapLines(body: Body, extend = ALIGN_RANGE): SnapLine[] {
  const [a, b, c, d] = bodyOutline(body) as [Point, Point, Point, Point]
  const line = (start: Point, end: Point, role: SnapLine['role']) => ({ start, end, role, extend })
  return [
    line(a, b, 'edge'), line(b, c, 'edge'), line(c, d, 'edge'), line(d, a, 'edge'),
    line(middle(a, b), middle(c, d), 'center'), line(middle(d, a), middle(b, c), 'center'),
  ]
}

/** 한 층에서 물체를 맞출 선들: 벽의 양쪽 면, 문·창의 끝선과 중심선, 다른 설비와 배치의 끝선과 중심선 */
export function sceneSnapLines(scene: Scene, levelId: string, ignore: readonly string[] = []): SnapLine[] {
  const faces = Object.values(scene.walls).flatMap((wall): SnapLine[] => {
    if (wall.levelId !== levelId) return []
    const outline = wallOutline(wall)
    if (outline.length === 0) return []
    const [a, b, c, d] = outline as [Point, Point, Point, Point]
    return [{ start: a, end: b, role: 'edge', extend: 0 }, { start: d, end: c, role: 'edge', extend: 0 }]
  })
  const openings = Object.values(scene.openings).flatMap((opening): SnapLine[] => {
    const wall = findEntity(scene, 'walls', opening.position.wallId)
    if (wall?.levelId !== levelId) return []
    const outline = openingOutline(wall, opening)
    if (outline.length === 0) return []
    const [a, b, c, d] = outline as [Point, Point, Point, Point]
    return [
      { start: a, end: d, role: 'edge', extend: ALIGN_RANGE }, { start: b, end: c, role: 'edge', extend: ALIGN_RANGE },
      { start: middle(a, b), end: middle(d, c), role: 'center', extend: ALIGN_RANGE },
    ]
  })
  const bodies = [...Object.values(scene.fixtures), ...Object.values(scene.placements)]
    .filter((body) => body.levelId === levelId && !ignore.includes(body.id))
    .flatMap((body) => bodySnapLines(body))
  return [...faces, ...openings, ...bodies]
}

export interface LineSnap {
  /** 더 옮겨야 하는 거리. 반올림하지 않은 값이다. */
  delta: Point
  guides: SnapGuide[]
  /** 맞춘 방향(단위 벡터). 비어 있으면 맞은 것이 없고, 둘이면 위치가 완전히 정해졌다. */
  normals: Point[]
}

/**
 * 움직이는 선들을 나란한 대상 선에 맞춘다. 서로 다른 두 방향까지 함께 맞춘다.
 * 물체는 bodySnapLines를, 크기를 바꿀 때는 움직이는 끝선 하나만 넘긴다.
 */
export function snapLines(moving: readonly SnapLine[], targets: readonly SnapLine[], reach: number): LineSnap {
  const found = moving.flatMap((line) => {
    const d = unit(line.start, line.end)
    return targets.flatMap((target) => {
      const direction = unit(target.start, target.end)
      if (Math.abs(cross(d, direction)) > 1e-3 || (target.extend === 0 && line.role === 'center')) return []
      const normal = { x: -direction.y, y: direction.x }
      const gap = dot(minus(target.start, line.start), normal)
      if (Math.abs(gap) > reach) return []
      const length = distance(target.start, target.end)
      const spans = [line.start, line.end].map((p) => dot(minus(p, target.start), direction))
      const slack = target.extend || reach
      if (Math.max(...spans) < -slack || Math.min(...spans) > length + slack) return []
      // 같은 거리라면 끝선은 끝선에, 중심선은 중심선에 맞추는 쪽이 자연스럽다.
      const mixed = line.role === target.role ? 0 : 1e-3
      return [{ line, target, normal, gap, contact: target.extend === 0, distance: Math.abs(gap) + mixed }]
    })
  })
  const best = (items: typeof found) => nearest(items.filter((f) => f.contact)) ?? nearest(items)
  const first = best(found)
  if (!first) return { delta: { x: 0, y: 0 }, guides: [], normals: [] }
  const second = best(found.filter((f) => Math.abs(cross(f.normal, first.normal)) > 0.1))
  let delta = { x: first.normal.x * first.gap, y: first.normal.y * first.gap }
  if (second) {
    const c = cross(first.normal, second.normal)
    delta = {
      x: (first.gap * second.normal.y - second.gap * first.normal.y) / c,
      y: (second.gap * first.normal.x - first.gap * second.normal.x) / c,
    }
  }
  const used = second ? [first, second] : [first]
  return {
    delta,
    normals: used.map((f) => f.normal),
    guides: used.map(({ line, target }) => {
      const direction = unit(target.start, target.end)
      const ends = [target.start, target.end, add(line.start, delta, 1), add(line.end, delta, 1)]
        .map((p) => dot(minus(p, target.start), direction))
      return {
        start: add(target.start, direction, Math.min(...ends)), end: add(target.start, direction, Math.max(...ends)),
      }
    }),
  }
}

export interface WallAttachment {
  wallId: string
  position: Point
  rotation: number
}

/**
 * p에서 가장 가까운 벽면에 뒷면을 붙이고 앞면이 방 안쪽을 보게 놓는다. p가 있는 쪽 면에 붙는다.
 * 벽면이 reach보다 멀면 null이다. 폭이 벽보다 좁으면 벽의 끝을 넘지 않게 당긴다.
 */
export function attachToWall(
  scene: Scene, levelId: string, p: Point, size: { width: number; depth: number }, reach: number,
): WallAttachment | null {
  let best: (WallAttachment & { distance: number }) | null = null
  for (const wall of Object.values(scene.walls)) {
    const length = distance(wall.start, wall.end)
    if (wall.levelId !== levelId || length === 0) continue
    const gap = Math.max(0, distanceToSegment(p, wall) - wall.thickness / 2)
    if (gap > reach || (best && gap >= best.distance)) continue
    const u = unit(wall.start, wall.end)
    const offset = minus(p, wall.start)
    const sign = cross(u, offset) < 0 ? -1 : 1
    const normal = { x: -u.y * sign, y: u.x * sign }
    const half = Math.min(size.width, length) / 2
    const t = Math.max(half, Math.min(length - half, dot(offset, u)))
    const position = roundPoint(add(add(wall.start, u, t), normal, (wall.thickness + size.depth) / 2))
    const rotation = ((Math.atan2(-normal.x, normal.y) * 180) / Math.PI + 360) % 360
    best = { wallId: wall.id, position, rotation, distance: gap }
  }
  if (!best) return null
  const { distance: _, ...attachment } = best
  return attachment
}

/** 문·창의 한쪽 끝이나 가운데처럼 한 방향으로만 움직이는 값을 맞춘다. 맞는 것이 없으면 null. */
export function snapValue(value: number, candidates: readonly number[], reach: number): number | null {
  const best = nearest(candidates.map((at) => ({ at, distance: Math.abs(at - value) })))
  return best && best.distance <= reach ? best.at : null
}

