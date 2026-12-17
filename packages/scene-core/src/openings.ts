import { findEntity, type Opening, type Point, type Scene, type Wall } from './schema.ts'
import { wallHeight, wallOutline, wallSolids } from './geometry.ts'
import { TOLERANCE, distance, openingSpan, roundPoint } from './topology.ts'

/** 벽의 start에서 잰 구간(mm) */
export interface WallSpan {
  from: number
  to: number
}

type Vertical = Pick<Opening, 'sillHeight' | 'height'>
/** 손으로 줄일 수 있는 문·창의 가장 작은 폭 */
export const MIN_OPENING_WIDTH = 100

/** 벽의 start에서 offset만큼 떨어진 곳에서 시작하는 문·창의 위치. openingSpan의 반대다. */
export function openingPosition(wall: Wall, offset: number, width: number): Opening['position'] {
  const t = (offset + Math.ceil(width / 2)) / (distance(wall.start, wall.end) || 1)
  const at: Point = roundPoint({
    x: wall.start.x + (wall.end.x - wall.start.x) * t, y: wall.start.y + (wall.end.y - wall.start.y) * t,
  })
  return { wallId: wall.id, ...at }
}

/**
 * 벽에서 문·창을 놓을 수 있는 구간들. 높이가 겹치지 않는 문·창은 막지 않는다(validateScene과 같은 기준).
 * ignoreId는 옮기는 중인 문·창이다.
 */
export function freeSpans(scene: Scene, wall: Wall, shape: Vertical, ignoreId?: string): WallSpan[] {
  const taken = Object.values(scene.openings)
    .filter((o) => o.position.wallId === wall.id && o.id !== ignoreId
      && o.sillHeight < shape.sillHeight + shape.height && shape.sillHeight < o.sillHeight + o.height)
    .map((o) => openingSpan(wall, o))
    .sort((a, b) => a.offset - b.offset)
  const free: WallSpan[] = []
  let from = 0
  for (const { offset, width } of taken) {
    if (offset > from) free.push({ from, to: offset })
    from = Math.max(from, offset + width)
  }
  const length = distance(wall.start, wall.end)
  if (length > from) free.push({ from, to: length })
  return free
}

/** 중심이 middle에 가장 가까우면서 벽과 다른 문·창을 벗어나지 않는 자리. 폭이 들어갈 곳이 없으면 null. */
export function fitOpening(
  scene: Scene, wall: Wall, shape: Vertical & { width: number }, middle: number, ignoreId?: string,
): number | null {
  const { width } = shape
  const wanted = Math.round(middle) - Math.ceil(width / 2)
  const offsets = freeSpans(scene, wall, shape, ignoreId)
    // 기울어진 벽에서는 좌표 반올림만큼 구간이 줄어 보일 수 있다.
    .filter(({ from, to }) => to - from >= width - TOLERANCE / 2)
    .map(({ from, to }) => Math.max(from, Math.min(to - width, wanted)))
    .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))
  return offsets[0] ?? null
}

/** 한쪽 끝을 at(벽의 start에서 잰 거리)으로 옮긴 구간. 반대쪽 끝은 그대로 두고, 옆의 문·창이나 벽 끝에서 멈춘다. */
export function resizeOpening(
  scene: Scene, opening: Opening, end: 'start' | 'end', at: number,
): { offset: number; width: number } | null {
  const wall = findEntity(scene, 'walls', opening.position.wallId)
  if (!wall) return null
  const { offset, width } = openingSpan(wall, opening)
  const center = offset + width / 2
  const space = freeSpans(scene, wall, opening, opening.id).find((s) => s.from <= center && s.to >= center)
  if (!space) return null
  const far = offset + width
  const smallest = Math.min(MIN_OPENING_WIDTH, width)
  if (end === 'start') {
    const next = Math.round(far - Math.max(space.from, Math.min(far - smallest, at)))
    return { offset: far - next, width: next }
  }
  return { offset, width: Math.round(Math.min(space.to, Math.max(offset + smallest, at)) - offset) }
}

/** 옆에서 만난 벽이 가려도 봐주는 폭(mm). 두께 100인 벽이 45도로 만나는 모서리에 문을 붙이면 120mm쯤 가린다. */
const EDGE_COVER = 150

/** 볼록 다각형에서 |n|이 half 이하인 부분의 t 좌표들. 양 끝 값은 반드시 들어 있다. */
function clipAcross(polygon: readonly { t: number; n: number }[], half: number): number[] {
  return polygon.flatMap((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!
    const edges = [-half, half].filter((n) => a.n > n !== b.n > n).map((n) => a.t + ((n - a.n) / (b.n - a.n)) * (b.t - a.t))
    return Math.abs(a.n) <= half ? [a.t, ...edges] : edges
  })
}

/**
 * 문·창의 자리를 가로지르거나 막는 다른 벽들. 다음은 막는 것으로 보지 않는다.
 * - 문·창 바로 옆에 닿아 가장자리만 조금 가리는 벽. 문·창은 벽 끝까지 붙여 놓을 수 있어 모서리의 벽과 흔히 이렇게 만난다.
 *   중심선이 자리 밖에서 만나면 EDGE_COVER까지(좁은 문·창은 폭의 1/4까지), 두꺼운 벽은 두께의 절반까지 봐준다.
 * - 문·창 아래까지만 올라오는 낮은 벽, 그리고 그 벽에도 문·창이 나 있어 뚫린 자리
 * 문·창이 벽 밖으로 나간 부분은 보지 않는다.
 */
export function blockingWalls(scene: Scene, opening: Opening): Wall[] {
  const wall = findEntity(scene, 'walls', opening.position.wallId)
  if (!wall) return []
  const length = distance(wall.start, wall.end)
  if (length === 0) return []
  const u = { x: (wall.end.x - wall.start.x) / length, y: (wall.end.y - wall.start.y) / length }
  /** 벽의 start에서 벽을 따라 잰 거리와 벽에서 떨어진 거리 */
  const local = (p: Point) => {
    const [x, y] = [p.x - wall.start.x, p.y - wall.start.y]
    return { t: x * u.x + y * u.y, n: y * u.x - x * u.y }
  }
  const span = openingSpan(wall, opening)
  const from = Math.max(0, span.offset) + TOLERANCE
  const to = Math.min(length, span.offset + span.width) - TOLERANCE
  if (to <= from) return []

  return Object.values(scene.walls).filter((other) => {
    if (other.levelId !== wall.levelId || other.id === wall.id) return false
    const size = distance(other.start, other.end)
    if (size === 0) return false
    const [a, b] = [local(other.start), local(other.end)]
    // 두 벽의 몸통이 닿을 때의 중심선 사이 거리. 나란하면 두 두께의 절반씩이고, 직각이면 상대 벽의 두께는 빠진다.
    const depth = wall.thickness / 2 + ((other.thickness / 2) * Math.abs(b.t - a.t)) / size + TOLERANCE
    if (Math.min(a.n, b.n) > depth || Math.max(a.n, b.n) < -depth) return false
    if (Math.max(a.t, b.t) <= from || Math.min(a.t, b.t) >= to) return false

    // 두 중심선이 만나는 곳
    const slope = b.n - a.n
    const ratio = Math.abs(slope) < 1e-6 ? NaN : -a.n / slope
    const t = a.t + ratio * (b.t - a.t)
    const slack = TOLERANCE / size
    const meets = ratio >= -slack && ratio <= 1 + slack && t >= -TOLERANCE && t <= length + TOLERANCE
    const allowed = Math.max(other.thickness / 2, Math.min(EDGE_COVER, opening.width / 4)) + TOLERANCE

    return wallSolids(other, wallHeight(scene, other) ?? 0, Object.values(scene.openings)).some((solid) => {
      if (solid.top <= opening.sillHeight || solid.bottom >= opening.sillHeight + opening.height) return false
      const [p, q] = [local(solid.start), local(solid.end)]
      // 중심선에서 depth 안에 들어온 부분만 남긴다.
      const rise = q.n - p.n
      const cuts = Math.abs(rise) < 1e-9 ? [0, 1] : [(-depth - p.n) / rise, (depth - p.n) / rise].sort((x, y) => x - y)
      const [low, high] = [Math.max(0, cuts[0]!), Math.min(1, cuts[1]!)]
      if (low > high || Math.abs(rise) < 1e-9 && Math.abs(p.n) > depth) return false
      const [left, right] = [p.t + low * (q.t - p.t), p.t + high * (q.t - p.t)].sort((x, y) => x - y) as [number, number]
      const covers = (a: number, b: number) => a <= b && b > from && a < to
      if (!meets) return covers(left, right)
      const reached = t >= left - TOLERANCE && t <= right + TOLERANCE && t > from && t < to
      if (reached) return true
      // 만나는 곳이 자리 밖이어도 비스듬하면 몸통이 자리를 크게 가릴 수 있다.
      const body = clipAcross(wallOutline({ ...solid, thickness: other.thickness }).map(local), wall.thickness / 2)
      return body.length > 0 && Math.min(to, Math.max(...body)) - Math.max(from, Math.min(...body)) > allowed
    })
  })
}
