import type { Point, Scene } from './schema.ts'

/** 이 거리(mm) 안에 있으면 벽 끝이 다른 벽에 닿은 것으로 본다. */
const TOLERANCE = 1

export interface Segment {
  id: string
  start: Point
  end: Point
  thickness: number
}

export interface Face {
  /** 영역을 둘러싼 벽과 가상 경계선의 id */
  boundaryIds: string[]
  /** 벽 중심선 기준 외곽 */
  outline: Point[]
  holes: Point[][]
  /** 벽 안쪽 면 기준 외곽. 바닥을 그리거나 실면적을 잴 때 쓴다. */
  innerOutline: Point[]
  innerHoles: Point[][]
  /** 벽 안쪽 면 기준 면적(mm²) */
  area: number
}

export interface Topology {
  faces: Face[]
  /** 다른 벽과 만나지 않는 끝점 */
  openEnds: { id: string; point: Point }[]
  /** 서로 겹쳐 놓인 선의 id 쌍 */
  overlaps: [string, string][]
}

interface Edge {
  from: string
  to: string
  segment: Segment
}

const key = (p: Point) => `${p.x},${p.y}`
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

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

function distanceToSegment(p: Point, s: Segment): number {
  const dx = s.end.x - s.start.x
  const dy = s.end.y - s.start.y
  const t = ((p.x - s.start.x) * dx + (p.y - s.start.y) * dy) / (dx * dx + dy * dy)
  const c = Math.max(0, Math.min(1, t))
  return Math.hypot(p.x - s.start.x - c * dx, p.y - s.start.y - c * dy)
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
  return [{ x: Math.round(a.start.x + t * ax), y: Math.round(a.start.y + t * ay) }]
}

function add<K, V>(map: Map<K, V[]>, k: K, value: V) {
  const list = map.get(k)
  if (list) list.push(value)
  else map.set(k, [value])
}

/** 선들을 교차점에서 나누고, 닫힌 영역을 모두 찾는다. */
export function computeTopology(input: readonly Segment[]): Topology {
  const segments = input.filter((s) => distance(s.start, s.end) > TOLERANCE)

  // 1mm 이내의 점들은 하나로 합친다.
  const canonical: Point[] = []
  const merge = (p: Point) => {
    const found = canonical.find((c) => distance(c, p) <= TOLERANCE)
    if (found) return found
    canonical.push(p)
    return p
  }
  const points = new Map(segments.map((s) => [s, [merge(s.start), merge(s.end)]]))
  segments.forEach((a, i) => {
    for (const b of segments.slice(i + 1)) {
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
      (o) => o.area > -hole.area && !onBoundary(o.points, probe) && containsPoint(o.points, probe),
    )
    if (owner) add(holesOf, owner, hole)
  }

  const faces = outers.map((outer): Face => {
    const holes = holesOf.get(outer) ?? []
    const innerOutline = insetLoop(outer.points, outer.segments)
    const innerHoles = holes.map((h) => insetLoop(h.points, h.segments))
    const all = [outer, ...holes]
    return {
      boundaryIds: [...new Set(all.flatMap((l) => l.segments.map((s) => s.id)))],
      outline: outer.points,
      holes: holes.map((h) => h.points),
      innerOutline,
      innerHoles,
      area: Math.max(
        0,
        [innerOutline, ...innerHoles].reduce((sum, p) => sum + signedArea(p), 0),
      ),
    }
  })
  return { faces, openEnds, overlaps: [...overlaps.values()] }
}

function onBoundary(polygon: readonly Point[], p: Point): boolean {
  return polygon.some((a) => a.x === p.x && a.y === p.y)
}

/** 고리의 각 변을 벽 두께의 절반만큼 안쪽으로 민다. */
function insetLoop(points: readonly Point[], segments: readonly Segment[]): Point[] {
  const lines = points.map((a, i) => {
    const b = points[(i + 1) % points.length]!
    const len = distance(a, b)
    const dx = (b.x - a.x) / len
    const dy = (b.y - a.y) / len
    const d = segments[i]!.thickness / 2
    return { x: a.x - dy * d, y: a.y + dx * d, dx, dy, d }
  })
  return lines.flatMap((line, i) => {
    const prev = lines[(i - 1 + lines.length) % lines.length]!
    const corner = points[i]!
    const cross = prev.dx * line.dy - prev.dy * line.dx
    if (Math.abs(cross) < 1e-3) {
      const before = { x: corner.x - prev.dy * prev.d, y: corner.y + prev.dx * prev.d }
      const after = { x: line.x, y: line.y }
      return distance(before, after) < 1e-6 ? [after] : [before, after]
    }
    const t = ((line.x - prev.x) * line.dy - (line.y - prev.y) * line.dx) / cross
    return [{ x: prev.x + t * prev.dx, y: prev.y + t * prev.dy }]
  })
}

export function levelTopology(scene: Scene, levelId: string): Topology {
  const walls = Object.values(scene.walls).filter((w) => w.levelId === levelId)
  const dividers = Object.values(scene.dividers).filter((d) => d.levelId === levelId)
  return computeTopology([
    ...walls,
    ...dividers.map(({ id, start, end }) => ({ id, start, end, thickness: 0 })),
  ])
}

export const faceContains = (face: Face, p: Point) =>
  containsPoint(face.outline, p) && !face.holes.some((h) => containsPoint(h, p))

/** 영역 안의 한 점. 오목한 모양이나 구멍이 있어도 항상 안쪽이다. 너무 좁으면 null. */
export function interiorPoint(face: Face): Point | null {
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
      const point = { x: Math.round((xs[j - 1]! + xs[j]!) / 2), y }
      const score = Math.min(xs[j]! - xs[j - 1]!, ys[i]! - ys[i - 1]!)
      if (faceContains(face, point) && (!best || score > best.score)) best = { point, score }
    }
  }
  return best?.point ?? null
}

export interface RoomRegions {
  /** 방 id별 영역. 벽이 끊겨 닫히지 않았으면 null */
  regions: Map<string, Face | null>
  /** 방이 지정되지 않은 영역 */
  unassigned: Face[]
}

export function roomRegions(scene: Scene, levelId: string): RoomRegions {
  const { faces } = levelTopology(scene, levelId)
  const regions = new Map<string, Face | null>()
  for (const room of Object.values(scene.rooms)) {
    if (room.levelId !== levelId) continue
    regions.set(room.id, faces.find((f) => faceContains(f, room.anchor)) ?? null)
  }
  const used = new Set(regions.values())
  return { regions, unassigned: faces.filter((f) => !used.has(f)) }
}
