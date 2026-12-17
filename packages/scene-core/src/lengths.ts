import type { Point, Scene, Wall } from './schema.ts'
import { wallOutline } from './geometry.ts'
import { TOLERANCE, distance, distanceToSegment, roundPoint } from './topology.ts'
import type { WallSide } from './wall-sides.ts'

/**
 * 벽의 길이를 재는 두 기준.
 * - 중심선: start에서 end까지. 장면에 저장하는 값이다.
 * - 안목: 벽의 한쪽 면이 양 끝에 닿은 벽의 면 사이에서 드러나는 길이. 국내 평면도의 안목치수에 해당한다.
 *
 * 안목 길이는 면마다 다르다. 네 벽으로 된 방에서 방 안쪽 면은 중심선보다 두께만큼 짧고 바깥 면은 그만큼 길다.
 * 아직 다른 벽이 닿지 않은 끝에는 재는 벽과 두께가 같은 벽이 직각으로 이어질 것으로 보고 두께의 절반을 뺀다.
 * 나중에 두께가 다른 벽이 이어지면 안목 길이도 달라진다.
 * 벽의 중간에 닿은 벽은 빼지 않는다. 길이를 나누는 것은 양 끝뿐이다.
 */

export type MeasuredWall = Pick<Wall, 'levelId' | 'start' | 'end' | 'thickness'>

/** 벽의 한쪽 면. 점은 면 위에 있고 정수가 아닐 수 있다. 방향은 벽과 같다. */
export interface WallFace {
  /** 양 끝의 벽이 면을 모두 가리면 0이다. */
  length: number
  start: Point
  end: Point
}

/** left와 right는 벽의 start에서 end를 바라볼 때의 방향이다. */
export interface WallLengths extends Record<WallSide, WallFace> {
  center: number
  /** 닿은 벽이 없어 재는 벽의 두께로 계산한 끝 */
  open: { start: boolean; end: boolean }
}

const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
const add = (p: Point, d: Point, t: number): Point => ({ x: p.x + d.x * t, y: p.y + d.y * t })
const reverse = (d: Point): Point => ({ x: -d.x, y: -d.y })
const leftOf = (u: Point): Point => ({ x: u.y, y: -u.x })

const wallsOn = (scene: Scene, levelId: string, ignore: readonly string[]) => Object.values(scene.walls)
  .filter((w) => w.levelId === levelId && !ignore.includes(w.id) && distance(w.start, w.end) > TOLERANCE)

/** 이보다 작은 각으로 만나면 나란한 것으로 본다(sin 값). */
const PARALLEL = 1e-3
/** 모서리에서 두 면의 교점이 벽 두께의 절반보다 이 배수 넘게 떨어지면 쓰지 않는다. 벽을 그리는 모양(levelTopology의 corners)과 같다. */
const MITER_LIMIT = 4

/**
 * 끝점 p에서 벽 안쪽을 보는 방향이 u일 때, normal 쪽 면이 p보다 얼마나 안쪽에서 시작하는지.
 * 모서리의 바깥쪽 면처럼 p를 지나 더 나가면 음수다. touching은 p에 닿은 벽들이다.
 */
function inset(p: Point, u: Point, normal: Point, thickness: number, touching: readonly Wall[]): number {
  if (touching.length === 0) return thickness / 2
  const half = thickness / 2
  const face = add(p, normal, half)
  const crossings = touching.flatMap((wall) => {
    if (Math.abs(cross(u, unit(wall.start, wall.end))) < PARALLEL) return []
    const reached = wallOutline(wall).flatMap((a, i, outline) => {
      const b = outline[(i + 1) % outline.length]!
      const [da, db] = [a, b].map((q) => dot({ x: q.x - face.x, y: q.y - face.y }, normal)) as [number, number]
      if (da > 0 === db > 0) return []
      const q = add(a, { x: b.x - a.x, y: b.y - a.y }, da / (da - db))
      return [dot({ x: q.x - face.x, y: q.y - face.y }, u)]
    })
    return reached.length > 0 ? [Math.max(...reached)] : []
  })
  // 이쪽으로 돌 때 처음 나오는 벽과 두 면이 만나는 모서리. 벽의 사각형 밖이면 그 사이를 채우는 조각이 여기까지 온다.
  const [next] = touching
    .flatMap((wall) => [wall.start, wall.end].filter((q) => distance(p, q) > TOLERANCE).map((q) => {
      const arm = unit(p, q)
      const angle = (Math.atan2(dot(arm, normal), dot(arm, u)) + 2 * Math.PI) % (2 * Math.PI)
      return { angle, half: wall.thickness / 2, length: distance(p, q) }
    }))
    .sort((a, b) => a.angle - b.angle)
  let reaches = false
  let miter = -Infinity
  if (next && Math.abs(Math.sin(next.angle)) >= PARALLEL) {
    const [c, s] = [Math.cos(next.angle), Math.sin(next.angle)]
    const t = (next.half + half * c) / s
    const alongNext = (half + next.half * c) / s
    reaches = Math.hypot(t, half) <= MITER_LIMIT * Math.max(half, next.half) && alongNext <= next.length
    if (reaches && (s < 0 ? t < 0 : alongNext < 0)) miter = t
  }
  const deepest = Math.max(...crossings, miter)
  // 거의 일직선으로 이어지면 모서리를 채우는 조각이 면을 따라 나가지 않으므로 벽의 끝까지다.
  return deepest >= 0 || (reaches && deepest > -Infinity) ? deepest : 0
}

const touchingAt = (walls: readonly Wall[], p: Point) => walls.filter((w) => distanceToSegment(p, w) <= TOLERANCE)

/** 벽의 중심선 길이와 양쪽 면의 안목 길이. ignore에는 재는 벽 자신과, 있어도 없는 것으로 볼 벽의 id를 넣는다. */
export function wallLengths(scene: Scene, wall: MeasuredWall, ignore: readonly string[] = []): WallLengths {
  const walls = wallsOn(scene, wall.levelId, ignore)
  const { start, end, thickness } = wall
  const center = distance(start, end)
  const u = unit(start, end)
  const [atStart, atEnd] = [touchingAt(walls, start), touchingAt(walls, end)]
  const measure = (normal: Point): WallFace => {
    if (center === 0) return { length: 0, start: { ...start }, end: { ...end } }
    const from = inset(start, u, normal, thickness, atStart)
    const to = center - inset(end, reverse(u), normal, thickness, atEnd)
    const origin = add(start, normal, thickness / 2)
    return { length: Math.max(0, to - from), start: add(origin, u, from), end: add(origin, u, Math.max(from, to)) }
  }
  return {
    center, left: measure(leftOf(u)), right: measure(reverse(leftOf(u))),
    open: { start: atStart.length === 0, end: atEnd.length === 0 },
  }
}

/**
 * start에서 direction 쪽으로 벽을 그려 side 면의 안목 길이가 length가 되는 끝점.
 * 기존 벽에서 끝내면 길이가 맞는 경우에는 그 벽의 중심선 위의 점을 돌려준다.
 * 좌표가 mm 정수라서 기울어진 벽이나 두께가 홀수인 벽에서는 가장 가까운 mm까지만 맞는다.
 */
export function innerLengthEnd(
  scene: Scene, wall: Omit<MeasuredWall, 'end'>, direction: Point, side: WallSide, length: number,
): Point {
  const { start, thickness } = wall
  const walls = wallsOn(scene, wall.levelId, [])
  const u = unit({ x: 0, y: 0 }, direction)
  const normal = side === 'left' ? leftOf(u) : reverse(leftOf(u))
  const from = inset(start, u, normal, thickness, touchingAt(walls, start))
  const fits = walls
    .flatMap((host) => {
      const v = unit(host.start, host.end)
      const c = cross(u, v)
      const offset = { x: host.start.x - start.x, y: host.start.y - start.y }
      const meeting = Math.abs(c) < PARALLEL ? [] : [add(start, u, cross(offset, v) / c)]
      return [...meeting, host.start, host.end]
    })
    .map(roundPoint)
    .filter((p) => {
      const t = dot({ x: p.x - start.x, y: p.y - start.y }, u)
      return t > TOLERANCE && distance(p, add(start, u, t)) <= TOLERANCE
    })
    .flatMap((p) => {
      const touching = touchingAt(walls, p)
      if (touching.length === 0) return []
      const error = Math.abs(distance(start, p) - from - inset(p, reverse(u), normal, thickness, touching) - length)
      return error <= TOLERANCE ? [{ p, error }] : []
    })
    .sort((a, b) => a.error - b.error)
  if (fits[0]) return fits[0].p
  const endWith = (cut: number) => roundPoint(add(start, u, Math.max(0, length + from + cut)))
  const open = endWith(thickness / 2)
  const touching = touchingAt(walls, open)
  if (touching.length === 0) return open
  // 일직선으로 겹치는 벽 위에서는 어디서 끝나도 벽에 닿으므로, 열린 끝으로 보고 더한 두께를 뺀다.
  const end = endWith(inset(open, reverse(u), normal, thickness, touching))
  const now = touchingAt(walls, end)
  const error = Math.abs(distance(start, end) - from - inset(end, reverse(u), normal, thickness, now) - length)
  return error <= TOLERANCE ? end : open
}
