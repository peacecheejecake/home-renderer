import type { Point, Scene, Wall } from './schema.ts'
import { wallHeight, wallOutline } from './geometry.ts'
import {
  TOLERANCE, containsPoint, distance, distanceToSegment, faceContains, levelTopology, roomRegions,
  type Face, type RoomRegions, type Segment,
} from './topology.ts'

/** 벽의 한쪽 면에서 같은 방을 마주 보는 구간 */
export interface WallStretch {
  /** 벽의 start에서 구간이 시작되는 곳까지 중심선을 따라 잰 거리(mm). 정수가 아닐 수 있다. */
  offset: number
  width: number
  /** 이 구간이 마주 보는 방. 집 바깥이거나 방을 지정하지 않은 영역이면 null */
  roomId: string | null
}

/** left와 right는 벽의 start에서 end를 바라볼 때의 방향이다. */
export type WallSide = 'left' | 'right'

/**
 * 면마다 start에서 end까지 빈틈없이 이어지는 구간. 이웃한 구간의 roomId는 서로 다르다.
 * 문·창이 있는 자리도 나누지 않고 포함한다. 길이가 0인 벽은 빈 배열이다.
 */
export type WallSides = Record<WallSide, WallStretch[]>

/** 평면의 한 점이 속한 방의 id. 방을 지정하지 않은 영역이거나 바깥이면 null */
export function roomAt(regions: RoomRegions, p: Point): string | null {
  for (const [roomId, face] of regions.regions) if (face && faceContains(face, p)) return roomId
  return null
}

/** 면이 어느 영역에 닿는지 볼 때 벽면에서 더 떨어지는 거리 */
const CLEARANCE = 0.1
/** 영역의 경계는 정수로 맞추면서 벽 중심선에서 이만큼 어긋날 수 있다. 아주 얇은 벽은 이보다 멀리서 본다. */
const SNAP_ERROR = 2

/** 벽의 면이 보는 방향과 그 벽의 높이(mm). 방향 벡터의 길이는 상관없다. */
export interface Facing {
  direction: Point
  height: number
}

/**
 * 한 점에서 마주 보이는 방의 id를 구하는 함수. 바깥이거나 지정하지 않은 방이면 null이다.
 * facing이 없으면(천장처럼 벽의 면이 아니면) 점을 둘러싼 낮은 벽 쪽을 본다.
 */
export type RoomInView = (p: Point, facing?: Facing) => string | null

/**
 * 대개 점이 속한 방(roomAt)과 같다. 낮은 벽을 다른 벽에 바짝 붙이면(욕실 젠다이, 창 아래의 턱) 두 중심선 사이에
 * 벽으로만 채워진 영역이 생긴다. 그 영역은 방이 아니지만 낮은 벽 위로 드러나므로, 보는 쪽으로 벽을 건너 처음 나오는
 * 영역으로 답한다. 그곳이 바깥이면 다른 쪽의 방을 찾지 않는다. 자기보다 높은 벽에 막힌 면은 보이지 않고
 * 윗면만 반대쪽에서 보이므로, 뒤로 돌아 반대쪽의 방으로 답한다.
 */
export function roomsInView(
  scene: Scene, levelId: string, regions: RoomRegions = roomRegions(scene, levelId),
): RoomInView {
  const lines = new Map<string, Omit<Segment, 'id'> & { height: number }>()
  for (const w of Object.values(scene.walls)) {
    if (w.levelId === levelId) lines.set(w.id, { start: w.start, end: w.end, thickness: w.thickness, height: wallHeight(scene, w) ?? 0 })
  }
  for (const d of Object.values(scene.dividers)) {
    if (d.levelId === levelId) lines.set(d.id, { start: d.start, end: d.end, thickness: 0, height: 0 })
  }
  const buried = regions.unassigned.filter(isBuried)
  const around = (face: Face) => face.boundaryIds.map((id) => lines.get(id)!)

  /** 가까이 마주 선 선들 가운데 가장 낮은 것을 향한다. 멀리 있는 옆벽은 영역을 가로질러 봐야 하므로 뺀다. */
  const overLowest = (p: Point, face: Face): Point => {
    const near = around(face).map((line) => ({ line, gap: distanceToSegment(p, line) }))
    // 빈자리 없이 마주 선 두 벽은 가장 두꺼운 벽의 두께보다 멀지 않다.
    const reach = Math.max(...near.map((n) => n.line.thickness), Math.min(...near.map((n) => n.gap)))
    const { line } = near.filter((n) => n.gap <= reach)
      .reduce((a, b) => (b.line.height < a.line.height || (b.line.height === a.line.height && b.gap < a.gap) ? b : a))
    const dx = line.end.x - line.start.x
    const dy = line.end.y - line.start.y
    const side = Math.sign(dx * (p.y - line.start.y) - dy * (p.x - line.start.x)) || 1
    return { x: side * dy, y: -side * dx }
  }

  /** 막히면 undefined */
  const look = (p: Point, toward: Point, height: number): string | null | undefined => {
    let at = p
    for (;;) {
      const face = buried.find((f) => faceContains(f, at))
      if (!face) return roomAt(regions, at)
      const size = Math.hypot(toward.x, toward.y)
      const d = { x: toward.x / size, y: toward.y / size }
      let step = Infinity
      let blocked = false
      for (const line of around(face)) {
        const reach = stepAcross(at, d, line)
        if (reach === null || reach >= step) continue
        step = reach
        blocked = line.height > height
      }
      if (step === Infinity) return null
      if (blocked) return undefined
      // 항상 앞으로만 가므로 끝이 있다.
      at = { x: at.x + d.x * step, y: at.y + d.y * step }
    }
  }
  return (p, facing) => {
    if (facing) {
      const { direction, height } = facing
      // null은 바깥이라는 답이고, undefined일 때만 막힌 것이다.
      const ahead = look(p, direction, height)
      return ahead !== undefined ? ahead : look(p, { x: -direction.x, y: -direction.y }, height) ?? null
    }
    const face = buried.find((f) => faceContains(f, p))
    return face ? look(p, overLowest(p, face), Infinity) ?? null : roomAt(regions, p)
  }
}

/** 벽 사이에 빈자리가 조금도 없는 영역 */
const isBuried = (face: Face) => face.inner.length === 0

/** p에서 d(단위 벡터) 쪽으로 가서 선을 막 넘어설 때까지의 거리. 앞에 선이 없으면 null */
function stepAcross(p: Point, d: Point, { start, end }: Pick<Segment, 'start' | 'end'>): number | null {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const cross = d.x * dy - d.y * dx
  const length = Math.hypot(dx, dy)
  if (Math.abs(cross) < 1e-9 * length || length === 0) return null
  const ox = start.x - p.x
  const oy = start.y - p.y
  const ahead = (ox * dy - oy * dx) / cross
  const along = ((ox * d.y - oy * d.x) / cross) * length
  if (ahead < -SNAP_ERROR || along < -TOLERANCE || along > length + TOLERANCE) return null
  // 영역의 경계는 선에서 조금 어긋날 수 있으므로 비스듬히 건널 때는 그만큼 더 간다.
  return Math.max(0, ahead) + (SNAP_ERROR * length) / Math.max(Math.abs(cross), length * 0.1)
}

interface Interval {
  from: number
  to: number
  roomId: string | null
  /** 이 벽에 맞닿은 벽의 속에 묻힌 구간 */
  hidden: boolean
}

/**
 * 층의 벽마다 양쪽 면이 마주 보는 방을 구한다. 키는 벽 id다.
 * 다른 벽이 맞닿아 가려진 부분은 그 벽의 중심선에서 나누므로, 구간의 경계는 벽이나 경계선이 닿는 곳이다.
 * 빈틈없이 나란히 붙은 벽이 있으면 그 너머를 본다.
 * 방의 한가운데 선 벽이나 한쪽 끝만 이어진 벽은 양쪽이 같은 방이다.
 */
export function wallSides(
  scene: Scene, levelId: string, regions: RoomRegions = roomRegions(scene, levelId),
): Map<string, WallSides> {
  const walls = Object.values(scene.walls).filter((w) => w.levelId === levelId)
  const { corners } = levelTopology(scene, levelId)
  const inView = roomsInView(scene, levelId, regions)
  const buried = regions.unassigned.filter(isBuried)
  const faces = [...regions.unassigned, ...[...regions.regions.values()].filter((f) => f !== null)]
  const boundaries = [...new Set(faces)].flatMap((f) => [f.outline, ...f.holes])
  const bodies = [
    ...walls.map((w) => ({ wall: w, outline: wallOutline(w) })),
    ...corners.map((c) => ({ wall: null, outline: c.outline })),
  ].filter((b) => b.outline.length > 0)

  const sideOf = (wall: Wall, sign: number): WallStretch[] => {
    const length = distance(wall.start, wall.end)
    if (length === 0) return []
    const x = (wall.end.x - wall.start.x) / length
    const y = (wall.end.y - wall.start.y) / length
    const facing = { direction: { x: -sign * y, y: sign * x }, height: wallHeight(scene, wall) ?? 0 }
    const away = sign * Math.max(wall.thickness / 2 + CLEARANCE, SNAP_ERROR)
    const at = (t: number): Point => ({
      x: wall.start.x + t * x - away * y, y: wall.start.y + t * y + away * x,
    })
    // 나란히 붙어 있기만 한 벽은 낮으면 그 위로 이 면이 드러나므로 가리는 것으로 치지 않는다.
    const joined = bodies
      .filter((b) => !b.wall || (b.wall.id !== wall.id && meets(b.wall, wall)))
      .map((b) => b.outline)
    const marks = crossings(at(0), at(length), [...boundaries, ...joined]).map((t) => t * length)
    const middles = [0, ...marks].map((t, i) => at((t + (marks[i] ?? length)) / 2))
    if (buried.some((f) => middles.some((p) => faceContains(f, p)))) {
      // 붙은 벽의 반대편에서 방이 나뉘는 곳은 이 면과 만나지 않으므로 벽 위에 투영한다.
      for (const p of boundaries.flat()) {
        const t = (p.x - wall.start.x) * x + (p.y - wall.start.y) * y
        if (t > 0 && t < length) marks.push(t)
      }
      marks.sort((a, b) => a - b)
    }
    const cuts = [0, ...marks, length]

    const intervals: Interval[] = []
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1]!
      const to = cuts[i]!
      if (to <= from) continue
      const middle = at((from + to) / 2)
      // 좌표를 반올림하면서 생긴 실 같은 구간은 보이지 않는 것으로 친다.
      const hidden = to - from < TOLERANCE || joined.some((o) => containsPoint(o, middle))
      // 맞닿은 벽 속에서는 정면이 그 벽의 길이 방향이라 엉뚱한 곳이 나온다.
      intervals.push({ from, to, roomId: hidden ? inView(middle) : inView(middle, facing), hidden })
    }
    absorbHidden(intervals)

    const stretches: WallStretch[] = []
    for (const { from, to, roomId } of intervals) {
      const last = stretches.at(-1)
      if (last?.roomId === roomId) last.width = to - last.offset
      else stretches.push({ offset: from, width: to - from, roomId })
    }
    return stretches
  }
  return new Map(walls.map((w) => [w.id, { left: sideOf(w, -1), right: sideOf(w, 1) }]))
}

/** 두 벽의 중심선이 만나는지 */
function meets(a: Wall, b: Wall): boolean {
  if ([a.start, a.end].some((p) => distanceToSegment(p, b) <= TOLERANCE)) return true
  if ([b.start, b.end].some((p) => distanceToSegment(p, a) <= TOLERANCE)) return true
  return crossings(a.start, a.end, [[b.start, b.end]]).length > 0 &&
    crossings(b.start, b.end, [[a.start, a.end]]).length > 0
}

/** 선분이 고리들의 변과 만나는 곳. 0과 1 사이의 비율을 작은 것부터 돌려준다. */
function crossings(from: Point, to: Point, loops: readonly Point[][]): number[] {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const found: number[] = []
  for (const loop of loops) {
    loop.forEach((a, i) => {
      const b = loop[(i + 1) % loop.length]!
      const sideA = dx * (a.y - from.y) - dy * (a.x - from.x)
      const sideB = dx * (b.y - from.y) - dy * (b.x - from.x)
      if (sideA > 0 === sideB > 0) return
      const u = sideA / (sideA - sideB)
      const t = ((a.x + u * (b.x - a.x) - from.x) * dx + (a.y + u * (b.y - a.y) - from.y) * dy) / (dx * dx + dy * dy)
      if (t > 0 && t < 1) found.push(t)
    })
  }
  return found.sort((a, b) => a - b)
}

/**
 * 보이지 않는 구간을 양옆의 보이는 구간에 나누어 준다. 비스듬히 만나는 벽에서는 면의 끝이 상대 벽을
 * 뚫고 옆방까지 들어가므로, 그대로 두면 실제로는 닿지 않는 방이 나온다.
 * 모두 가려진 벽은 계산된 값을 그대로 둔다.
 */
function absorbHidden(intervals: Interval[]) {
  if (intervals.every((i) => i.hidden)) return
  for (let i = 0; i < intervals.length; i++) {
    if (!intervals[i]!.hidden) continue
    let end = i
    while (intervals[end]?.hidden) end++
    const before = intervals[i - 1]
    const after = intervals[end]
    const run = intervals.slice(i, end)
    // 앞의 방이 마지막으로 나오는 곳까지가 앞 구간이다.
    const split = !before ? 0 : !after ? run.length : run.findLastIndex((r) => r.roomId === before.roomId) + 1
    run.forEach((r, j) => { r.roomId = (j < split ? before! : after!).roomId })
    i = end
  }
}
