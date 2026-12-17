import { ClipType, FillRule, PolyTreeD, booleanOpDWithPolyTree, type PolyPathD } from 'clipper2-ts'
import type { Opening, Point, Scene, Wall } from './schema.ts'

/** 이 거리(mm) 안에 있으면 벽 끝이 다른 벽에 닿은 것으로 본다. */
export const TOLERANCE = 1

export interface Segment {
  id: string
  start: Point
  end: Point
  thickness: number
}

export interface Face {
  /** 영역을 둘러싼 벽과 가상 경계선의 id */
  boundaryIds: string[]
  /** 그중 바깥 테두리를 이루는 것 */
  outlineIds: string[]
  /** 벽 중심선 기준 외곽 */
  outline: Point[]
  holes: Point[][]
  /**
   * 영역에서 벽이 차지하는 자리를 뺀 나머지. 바닥을 그리거나 실면적을 잴 때 쓴다.
   * 벽 두께보다 좁은 곳이 있으면 여러 조각으로 나뉘거나 하나도 없을 수 있다.
   * 영역을 닫지 않는 벽(가벽, 독립 벽)의 자리도 뺀다. 좌표는 정수가 아닐 수 있다.
   */
  inner: Piece[]
  /** inner의 넓이(mm²) */
  area: number
}

/** 구멍이 있을 수 있는 다각형. outline은 signedArea가 양수, holes는 음수인 방향으로 돈다. */
export interface Piece {
  outline: Point[]
  holes: Point[][]
}

/** 바닥 다각형과 넓이를 뺀 영역 */
export type FaceOutline = Omit<Face, 'inner' | 'area'>

export interface Topology {
  faces: Face[]
  /** 다른 벽과 만나지 않는 끝점 */
  openEnds: { id: string; point: Point }[]
  /** 서로 겹쳐 놓인 선의 id 쌍 */
  overlaps: [string, string][]
  corners: WallCorner[]
}

/**
 * 벽들이 꺾여 만나는 곳에서 벽의 사각형(wallOutline)만으로는 비는 조각.
 * 벽을 그릴 때 wallId 벽의 일부로 함께 그려야 모서리가 파이지 않는다.
 */
export interface WallCorner {
  wallId: string
  /** signedArea가 양수인 다각형. 좌표는 정수가 아닐 수 있다. */
  outline: Point[]
}

interface Edge {
  from: string
  to: string
  segment: Segment
}

const key = (p: Point) => `${p.x},${p.y}`
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

export const roundPoint = (p: Point): Point => ({ x: Math.round(p.x) + 0, y: Math.round(p.y) + 0 })

export function signedArea(points: readonly Point[]): number {
  let sum = 0
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]!
    sum += p.x * q.y - q.x * p.y
  })
  return sum / 2
}

export function containsPoint(polygon: readonly Point[], p: Point): boolean {
  let inside = false
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside
    }
  })
  return inside
}

export function distanceToSegment(p: Point, s: Pick<Segment, 'start' | 'end'>): number {
  const dx = s.end.x - s.start.x
  const dy = s.end.y - s.start.y
  const t = ((p.x - s.start.x) * dx + (p.y - s.start.y) * dy) / (dx * dx + dy * dy)
  const c = Math.max(0, Math.min(1, t))
  return Math.hypot(p.x - s.start.x - c * dx, p.y - s.start.y - c * dy)
}

/** 만날 수 없을 만큼 떨어져 있는지. 대부분의 쌍이 그러므로 거리를 재기 전에 거른다. 여유는 계산 오차보다 크게 둔다. */
function isApart(a: Segment, b: Segment): boolean {
  const gap = 2 * TOLERANCE
  return Math.max(a.start.x, a.end.x) + gap < Math.min(b.start.x, b.end.x) || Math.max(b.start.x, b.end.x) + gap < Math.min(a.start.x, a.end.x)
    || Math.max(a.start.y, a.end.y) + gap < Math.min(b.start.y, b.end.y) || Math.max(b.start.y, b.end.y) + gap < Math.min(a.start.y, a.end.y)
}

/** 두 선이 만나는 점들. 겹친 평행선이면 최대 두 점이 나온다. */
function meetingPoints(a: Segment, b: Segment): Point[] {
  const touching = [
    ...[a.start, a.end].filter((p) => distanceToSegment(p, b) <= TOLERANCE),
    ...[b.start, b.end].filter((p) => distanceToSegment(p, a) <= TOLERANCE),
  ]
  if (touching.length > 0) return touching
  const ax = a.end.x - a.start.x
  const ay = a.end.y - a.start.y
  const bx = b.end.x - b.start.x
  const by = b.end.y - b.start.y
  const cross = ax * by - ay * bx
  if (cross === 0) return []
  const ox = b.start.x - a.start.x
  const oy = b.start.y - a.start.y
  const t = (ox * by - oy * bx) / cross
  const u = (ox * ay - oy * ax) / cross
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return []
  return [roundPoint({ x: a.start.x + t * ax, y: a.start.y + t * ay })]
}

function add<K, V>(map: Map<K, V[]>, k: K, value: V) {
  const list = map.get(k)
  if (list) list.push(value)
  else map.set(k, [value])
}

/** 선들을 교차점에서 나누고, 닫힌 영역을 모두 찾는다. */
export function computeTopology(input: readonly Segment[]): Topology {
  const { faces, bodies, ...rest } = computeOutlines(input)
  return {
    faces: faces.map((face): Face => {
      const inner = innerOf(face, bodies)
      return { ...face, inner, area: areaOfPieces(inner) }
    }),
    ...rest,
  }
}

interface Outlines extends Omit<Topology, 'faces'> {
  faces: FaceOutline[]
  /** 벽이 차지하는 자리 */
  bodies: Point[][]
}

const innerOf = (face: FaceOutline, bodies: Point[][]) => subtract([face.outline, ...face.holes], bodies)
const areaOfPieces = (inner: readonly Piece[]) => inner.reduce((sum, piece) => sum + pieceArea(piece), 0)
export const areaOf = (face: FaceOutline, bodies: Point[][]) => areaOfPieces(innerOf(face, bodies))

/**
 * computeTopology에서 바닥 다각형만 뺀 것. 시간의 대부분이 영역마다 벽의 자리를 빼는 데 들므로,
 * 영역의 테두리만 필요한 편집 명령과 검사는 이것을 쓴다.
 */
function computeOutlines(input: readonly Segment[]): Outlines {
  const segments = input.filter((s) => distance(s.start, s.end) > TOLERANCE)

  // 1mm 이내의 점들은 하나로 합친다.
  const canonical: Point[] = []
  const merge = (p: Point) => {
    const found = canonical.find((c) => Math.abs(c.x - p.x) <= TOLERANCE && distance(c, p) <= TOLERANCE)
    if (found) return found
    canonical.push(p)
    return p
  }
  const points = new Map(segments.map((s) => [s, [merge(s.start), merge(s.end)]]))
  segments.forEach((a, i) => {
    for (const b of segments.slice(i + 1)) {
      if (isApart(a, b)) continue
      for (const raw of meetingPoints(a, b)) {
        const p = merge(raw)
        points.get(a)!.push(p)
        points.get(b)!.push(p)
      }
    }
  })

  const nodes = new Map<string, Point>()
  const edges = new Map<string, Edge>()
  const overlaps = new Map<string, [string, string]>()
  for (const segment of segments) {
    const sorted = points
      .get(segment)!
      .toSorted((p, q) => distance(segment.start, p) - distance(segment.start, q))
    for (let i = 1; i < sorted.length; i++) {
      const from = key(sorted[i - 1]!)
      const to = key(sorted[i]!)
      if (from === to) continue
      nodes.set(from, sorted[i - 1]!)
      nodes.set(to, sorted[i]!)
      const edgeKey = [from, to].sort().join('|')
      const existing = edges.get(edgeKey)
      if (existing) {
        const pair: [string, string] = [existing.segment.id, segment.id]
        overlaps.set(pair.join('|'), pair)
        if (existing.segment.thickness >= segment.thickness) continue
      }
      edges.set(edgeKey, { from, to, segment })
    }
  }

  // 끝이 열린 선은 영역을 만들지 못하므로 끝에서부터 걷어낸다.
  const adjacent = new Map<string, Edge[]>()
  for (const edge of edges.values()) {
    add(adjacent, edge.from, edge)
    add(adjacent, edge.to, edge)
  }
  const ends = [...adjacent].filter(([, list]) => list.length === 1)
  const { strips, corners } = wallBodies(nodes, adjacent)
  const bodies = [...strips, ...corners.map((c) => c.outline)]
  const openEnds = ends.map(([node, list]) => ({
    id: list[0]!.segment.id,
    point: nodes.get(node)!,
  }))
  const queue = ends.map(([node]) => node)
  while (queue.length > 0) {
    const node = queue.pop()!
    const edge = adjacent.get(node)?.[0]
    if (!edge) continue
    adjacent.delete(node)
    const other = edge.from === node ? edge.to : edge.from
    const rest = adjacent.get(other)!.filter((e) => e !== edge)
    adjacent.set(other, rest)
    if (rest.length === 1) queue.push(other)
  }

  // 각 점에서 나가는 방향을 각도순으로 정렬하고, 항상 바로 옆 선으로 돌며 고리를 만든다.
  const outgoing = new Map<string, { to: string; segment: Segment }[]>()
  for (const [node, list] of adjacent) {
    const origin = nodes.get(node)!
    const angle = (to: string) => {
      const p = nodes.get(to)!
      return Math.atan2(p.y - origin.y, p.x - origin.x)
    }
    outgoing.set(
      node,
      list
        .map((e) => ({ to: e.from === node ? e.to : e.from, segment: e.segment }))
        .sort((a, b) => angle(a.to) - angle(b.to)),
    )
  }

  const visited = new Set<string>()
  const loops: { points: Point[]; segments: Segment[]; area: number }[] = []
  for (const [node, list] of outgoing) {
    for (const first of list) {
      if (visited.has(`${node}>${first.to}`)) continue
      const loop = { points: [] as Point[], segments: [] as Segment[], area: 0 }
      let from = node
      let step = first
      while (!visited.has(`${from}>${step.to}`)) {
        visited.add(`${from}>${step.to}`)
        loop.points.push(nodes.get(from)!)
        loop.segments.push(step.segment)
        const around = outgoing.get(step.to)!
        const back = around.findIndex((o) => o.to === from)
        from = step.to
        step = around[(back - 1 + around.length) % around.length]!
      }
      loop.area = signedArea(loop.points)
      loops.push(loop)
    }
  }

  const outers = loops.filter((l) => l.area > 0).sort((a, b) => a.area - b.area)
  const holesOf = new Map<(typeof loops)[number], typeof loops>()
  for (const hole of loops.filter((l) => l.area < 0)) {
    // 떨어져 있는 벽 묶음의 바깥 고리는, 그것을 감싸는 가장 작은 영역의 구멍이다.
    const probe = hole.points[0]!
    const owner = outers.find(
      (o) => o.area > -hole.area && containsPoint(o.points, probe),
    )
    if (owner) add(holesOf, owner, hole)
  }

  const faces = outers.map((outer): FaceOutline => {
    const holes = holesOf.get(outer) ?? []
    const all = [outer, ...holes]
    return {
      boundaryIds: [...new Set(all.flatMap((l) => l.segments.map((s) => s.id)))],
      outlineIds: [...new Set(outer.segments.map((s) => s.id))],
      outline: outer.points,
      holes: holes.map((h) => h.points),
    }
  })
  return { faces, openEnds, overlaps: [...overlaps.values()], corners, bodies }
}

/**
 * 벽이 차지하는 자리를 다각형들로 나타낸다. 벽마다 중심선을 두께만큼 넓힌 사각형이고,
 * 벽들이 꺾여 만나는 점에서 사각형 사이에 남는 빈틈은 두 벽의 면을 연장해 메운다.
 */
function wallBodies(nodes: Map<string, Point>, adjacent: Map<string, Edge[]>) {
  const strips: Point[][] = []
  const corners: WallCorner[] = []
  for (const [node, edges] of adjacent) {
    const p = nodes.get(node)!
    const arms = edges
      .filter((e) => e.segment.thickness > 0)
      .map((e) => {
        const q = nodes.get(e.from === node ? e.to : e.from)!
        const length = distance(p, q)
        const d = e.segment.thickness / 2
        const x = (q.x - p.x) / length
        const y = (q.y - p.y) / length
        return { wallId: e.segment.id, q, x, y, d, length, first: e.from === node, angle: Math.atan2(y, x) }
      })
      .sort((a, b) => a.angle - b.angle)
    // 교점이 사각형의 모서리와 사실상 같으면 빈틈이 없으므로 넓이가 없는 조각은 버린다.
    const addCorner = (wallId: string, outline: Point[]) => {
      if (signedArea(outline) > 1e-6) corners.push({ wallId, outline })
    }
    arms.forEach((a, i) => {
      const side = (c: Point, sign: number) => ({ x: c.x - sign * a.y * a.d, y: c.y + sign * a.x * a.d })
      if (a.first) strips.push([side(p, -1), side(a.q, -1), side(a.q, 1), side(p, 1)])

      const b = arms[(i + 1) % arms.length]!
      // 일직선인지는 정수 좌표로 정확하게 판정한다. 단위 벡터로 계산하면 오차 때문에 엉뚱한 교점이 나온다.
      const straight = (a.q.x - p.x) * (b.q.y - p.y) === (a.q.y - p.y) * (b.q.x - p.x)
      if (a === b || straight) return
      const cross = a.x * b.y - a.y * b.x
      const fromA = side(p, 1)
      const fromB = { x: p.x + b.y * b.d, y: p.y - b.x * b.d }
      const t = ((fromB.x - fromA.x) * b.y - (fromB.y - fromA.y) * b.x) / cross
      const miter = { x: fromA.x + t * a.x, y: fromA.y + t * a.y }
      const along = (arm: typeof a) => (miter.x - p.x) * arm.x + (miter.y - p.y) * arm.y
      // 뾰족하거나 두께가 다른 채 거의 일직선이면 교점이 멀리 튀고, 짧은 벽이면 벽을 지나친다.
      const reaches =
        distance(miter, p) <= 4 * Math.max(a.d, b.d) && along(a) <= a.length && along(b) <= b.length
      if (reaches) {
        // 교점이 벽이 뻗는 반대쪽에 있을 때만 그 벽의 사각형 끝과 교점 사이가 비어 있다.
        if (along(a) < 0) addCorner(a.wallId, [p, fromA, miter])
        if (along(b) < 0) addCorner(b.wallId, [p, miter, fromB])
      } else if (cross < 0) addCorner(a.wallId, [p, fromA, fromB])
    })
  }
  return { strips, corners }
}

/** 겹치는 다각형 계산의 좌표 정밀도. 소수점 아래 자릿수(mm) */
const PRECISION = 3

/**
 * 고리들이 둘러싼 영역에서 bodies를 뺀다. bodies는 모두 signedArea가 양수여야 한다.
 * 방향이 섞이면 겹친 곳이 서로 상쇄되어 벽이 아닌 것으로 계산된다.
 */
function subtract(loops: Point[][], bodies: Point[][]): Piece[] {
  const tree = new PolyTreeD()
  booleanOpDWithPolyTree(ClipType.Difference, loops, bodies, tree, FillRule.NonZero, PRECISION)
  const pieces: Piece[] = []
  const points = (path: PolyPathD) => path.poly!.map(({ x, y }) => ({ x, y }))
  const children = (path: PolyPathD) => Array.from({ length: path.count }, (_, i) => path.child(i))
  const collect = (parent: PolyPathD) => {
    for (const path of children(parent)) {
      const holes = children(path)
      pieces.push({ outline: points(path), holes: holes.map(points) })
      holes.forEach(collect)
    }
  }
  collect(tree)
  return pieces.filter(isVisible)
}

const pieceArea = ({ outline, holes }: Piece) =>
  [outline, ...holes].reduce((sum, loop) => sum + signedArea(loop), 0)

/** 기울어진 벽의 좌표를 반올림하면서 생긴, 폭이 0.1mm도 안 되는 틈은 버린다. */
function isVisible(piece: Piece): boolean {
  const { outline } = piece
  const perimeter = outline.reduce((sum, p, i) => sum + distance(p, outline[(i + 1) % outline.length]!), 0)
  return pieceArea(piece) > perimeter * 0.05
}

export interface OpeningSpan {
  /** 벽의 start에서 개구부가 시작되는 곳까지의 거리. 벽을 벗어나면 음수일 수 있다. */
  offset: number
  width: number
  /** 벽 중심선 위의 시작점, 중심, 끝점. start와 end의 방향은 벽과 같다. */
  start: Point
  center: Point
  end: Point
}

/**
 * 개구부가 벽에서 차지하는 구간. 저장된 좌표를 벽 중심선(을 늘인 선)에 투영해 구한다.
 * 저장된 좌표는 정수이므로 폭이 홀수면 남는 1mm를 벽의 start 쪽에 둔다.
 * 거리는 정수가 아닐 수 있고, 벽을 벗어나도 잘라내지 않는다.
 */
export function openingSpan(
  wall: Pick<Wall, 'start' | 'end'>, opening: Pick<Opening, 'position' | 'width'>,
): OpeningSpan {
  const { position, width } = opening
  const length = distance(wall.start, wall.end) || 1
  const x = (wall.end.x - wall.start.x) / length
  const y = (wall.end.y - wall.start.y) / length
  const at = (t: number): Point => ({ x: wall.start.x + t * x, y: wall.start.y + t * y })
  const middle = (position.x - wall.start.x) * x + (position.y - wall.start.y) * y
  const offset = middle - Math.ceil(width / 2)
  return { offset, width, start: at(offset), center: at(middle), end: at(offset + width) }
}

export const levelTopology = (scene: Scene, levelId: string): Topology => computeTopology(segmentsOf(scene, levelId))
export const levelOutlines = (scene: Scene, levelId: string): Outlines => computeOutlines(segmentsOf(scene, levelId))

function segmentsOf(scene: Scene, levelId: string): Segment[] {
  const walls = Object.values(scene.walls).filter((w) => w.levelId === levelId)
  const dividers = Object.values(scene.dividers).filter((d) => d.levelId === levelId)
  return [...walls, ...dividers.map(({ id, start, end }) => ({ id, start, end, thickness: 0 }))]
}

export const faceContains = (face: Pick<Face, 'outline' | 'holes'>, p: Point) =>
  containsPoint(face.outline, p) && !face.holes.some((h) => containsPoint(h, p))

/** 영역 안의 한 점. 오목한 모양이나 구멍이 있어도 항상 안쪽이다. 너무 좁으면 null. */
export function interiorPoint(face: Pick<Face, 'outline' | 'holes'>): Point | null {
  const loops = [face.outline, ...face.holes]
  const ys = [...new Set(loops.flat().map((p) => p.y))].sort((a, b) => a - b)
  let best: { point: Point; score: number } | null = null
  for (let i = 1; i < ys.length; i++) {
    const y = Math.round((ys[i - 1]! + ys[i]!) / 2)
    const xs = loops
      .flatMap((loop) =>
        loop.flatMap((a, j) => {
          const b = loop[(j + 1) % loop.length]!
          return a.y > y !== b.y > y ? [((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x] : []
        }),
      )
      .sort((a, b) => a - b)
    for (let j = 1; j < xs.length; j += 2) {
      const point = roundPoint({ x: (xs[j - 1]! + xs[j]!) / 2, y })
      const score = Math.min(xs[j]! - xs[j - 1]!, ys[i]! - ys[i - 1]!)
      if (faceContains(face, point) && (!best || score > best.score)) best = { point, score }
    }
  }
  return best?.point ?? null
}

export interface RoomRegions<F = Face> {
  /** 방 id별 영역. 벽이 끊겨 닫히지 않았으면 null */
  regions: Map<string, F | null>
  /** 방이 지정되지 않은 영역 */
  unassigned: F[]
}

export const roomRegions = (scene: Scene, levelId: string): RoomRegions =>
  assignRooms(scene, levelId, levelTopology(scene, levelId).faces)
export const roomOutlines = (scene: Scene, levelId: string): RoomRegions<FaceOutline> =>
  assignRooms(scene, levelId, levelOutlines(scene, levelId).faces)

function assignRooms<F extends FaceOutline>(scene: Scene, levelId: string, faces: readonly F[]): RoomRegions<F> {
  const regions = new Map<string, F | null>()
  for (const room of Object.values(scene.rooms)) {
    if (room.levelId !== levelId) continue
    regions.set(room.id, faces.find((f) => faceContains(f, room.anchor)) ?? null)
  }
  const used = new Set(regions.values())
  return { regions, unassigned: faces.filter((f) => !used.has(f)) }
}
