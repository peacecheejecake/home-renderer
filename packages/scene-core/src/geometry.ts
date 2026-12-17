import { findEntity, type Fixture, type Opening, type Placement, type Point, type Scene, type Wall } from './schema.ts'
import { distance, openingSpan } from './topology.ts'

/**
 * 장면을 그릴 때 쓰는 모양. 장면에서 매번 계산하며 저장하지 않는다.
 * 좌표는 mm이고 정수가 아닐 수 있다. 다각형은 모두 signedArea가 양수인 방향(화면에서 시계 방향)으로 돈다.
 */

/** 각도(도)의 (cos, sin). 직각의 배수에서는 오차 없이 0과 ±1이 나온다. */
export function unitVector(degrees: number): Point {
  if (degrees % 90 === 0) {
    const quarter = (((degrees / 90) % 4) + 4) % 4
    return { x: [1, 0, -1, 0][quarter]!, y: [0, 1, 0, -1][quarter]! }
  }
  const radians = (degrees * Math.PI) / 180
  return { x: Math.cos(radians), y: Math.sin(radians) }
}

type Line = Pick<Wall, 'start' | 'end'>

/** start에서 end를 향하는 단위 벡터. 길이가 0이면 null. */
function directionOf({ start, end }: Line): Point | null {
  const length = distance(start, end)
  return length > 0 ? { x: (end.x - start.x) / length, y: (end.y - start.y) / length } : null
}

/** 벽의 높이(mm). 따로 정하지 않았으면 층의 천장고를 따르고, 층도 없으면 undefined다. */
export const wallHeight = (scene: Scene, wall: Pick<Wall, 'height' | 'levelId'>): number | undefined =>
  wall.height ?? findEntity(scene, 'levels', wall.levelId)?.ceilingHeight

/**
 * 중심선을 두께만큼 넓힌 벽의 사각형. 문·창의 자리도 포함한다. 길이가 0이면 빈 배열이다.
 * 순서는 start에서 end를 볼 때 왼쪽 면의 start, end, 오른쪽 면의 end, start다.
 * 벽이 꺾여 만나는 모서리의 빈 조각은 levelTopology의 corners에 있다.
 */
export function wallOutline(wall: Pick<Wall, 'start' | 'end' | 'thickness'>): Point[] {
  const along = directionOf(wall)
  if (!along) return []
  const half = wall.thickness / 2
  const side = (p: Point, sign: number): Point => ({
    x: p.x - sign * along.y * half, y: p.y + sign * along.x * half,
  })
  return [side(wall.start, -1), side(wall.end, -1), side(wall.end, 1), side(wall.start, 1)]
}

/** 문·창이 벽에서 차지하는 사각형. 순서는 wallOutline과 같고, 벽을 벗어나도 잘라내지 않는다. */
export function openingOutline(
  wall: Pick<Wall, 'start' | 'end' | 'thickness'>, opening: Pick<Opening, 'position' | 'width'>,
): Point[] {
  if (!directionOf(wall)) return []
  const { start, end } = openingSpan(wall, opening)
  return wallOutline({ start, end, thickness: wall.thickness })
}

/** 두 점의 좌표를 각각 정수로 반올림할 때 그 사이가 벌어질 수 있는 최대 거리(mm) */
const ROUNDING_GAP = Math.SQRT2 + 1e-6
/** 이보다 가까운 경계는 실수 계산의 오차로 보고 하나로 친다. */
const EPSILON = 1e-6

/** 벽에서 문·창을 뺀 나머지를 이루는 직육면체 하나. 두께는 벽과 같다. */
export interface WallSolid {
  /** 벽의 start에서 이 부분이 시작되는 곳까지의 거리 */
  offset: number
  width: number
  /** 벽 중심선 위의 시작점과 끝점. 방향은 벽과 같다. */
  start: Point
  end: Point
  /** 바닥에서 아랫면과 윗면까지의 높이 */
  bottom: number
  top: number
}

/**
 * 벽에서 문·창을 뺀 나머지를 서로 겹치지 않는 직육면체로 나눈다.
 * 평면 모양은 wallOutline({ ...solid, thickness: wall.thickness })로 구한다.
 * height는 wallHeight로 구한 벽의 높이다. openings에 다른 벽의 문·창이 섞여 있으면 무시한다.
 * 문·창이 서로 겹치거나 벽 밖으로 나가면 벽 안에서 차지하는 자리만 한 번씩 뺀다.
 */
export function wallSolids(wall: Wall, height: number, openings: readonly Opening[]): WallSolid[] {
  const along = directionOf(wall)
  if (!along) return []
  const length = distance(wall.start, wall.end)

  const spans = openings
    .filter((o) => o.position.wallId === wall.id)
    .map((o) => {
      const { offset, width } = openingSpan(wall, o)
      return { from: offset, to: offset + width, bottom: o.sillHeight, top: o.sillHeight + o.height }
    })
  // 기울어진 벽에서는 문·창의 좌표를 반올림하면서 맞닿은 문·창 사이나 벽 끝에 틈이 생긴다.
  // 실처럼 얇은 벽이 남지 않도록 그만한 틈은 문·창을 넓혀 메운다. 수평·수직 벽의 1mm는 실제 간격이다.
  const slanted = wall.start.x !== wall.end.x && wall.start.y !== wall.end.y
  const gap = slanted ? ROUNDING_GAP : 0
  const holes = spans
    .map((h) => ({
      ...h,
      from: h.from <= gap ? Math.min(h.from, 0) : h.from,
      to: Math.max(h.to, ...[length, ...spans.map((s) => s.from)].filter((at) => at <= h.to + gap)),
    }))
    .filter((h) => h.from < length && h.to > 0)

  const cuts = [0]
  for (const at of holes.flatMap((h) => [h.from, h.to]).sort((a, b) => a - b)) {
    if (at > cuts.at(-1)! + EPSILON && at < length - EPSILON) cuts.push(at)
  }
  cuts.push(length)

  const solids: { from: number; to: number; bottom: number; top: number }[] = []
  for (let i = 1; i < cuts.length; i++) {
    const from = cuts[i - 1]!
    const to = cuts[i]!
    const column = holes
      .filter((h) => h.from < (from + to) / 2 && h.to > (from + to) / 2)
      .sort((a, b) => a.bottom - b.bottom)
    const fill = (bottom: number, top: number) => {
      if (bottom >= top) return
      const previous = solids.find((s) => s.to === from && s.bottom === bottom && s.top === top)
      if (previous) previous.to = to
      else solids.push({ from, to, bottom, top })
    }
    let filled = 0
    for (const hole of column) {
      fill(filled, Math.min(hole.bottom, height))
      filled = Math.max(filled, hole.top)
    }
    fill(filled, height)
  }
  const point = (t: number): Point =>
    t === length ? { ...wall.end } : { x: wall.start.x + t * along.x, y: wall.start.y + t * along.y }
  return solids.map(({ from, to, bottom, top }) => ({
    offset: from, width: to - from, start: point(from), end: point(to), bottom, top,
  }))
}

/**
 * 설비나 배치가 평면에서 차지하는 사각형. position을 중심으로 rotation만큼 시계 방향으로 돌린다.
 * 순서는 앞면을 아래로 놓고 볼 때 왼쪽 뒤, 오른쪽 뒤, 오른쪽 앞, 왼쪽 앞이다. 앞면은 셋째와 넷째 점 사이다.
 */
export function bodyOutline(
  { position, rotation, size }: Pick<Fixture | Placement, 'position' | 'rotation' | 'size'>,
): Point[] {
  const { x: cos, y: sin } = unitVector(rotation)
  const w = size.width / 2
  const d = size.depth / 2
  return [[-w, -d], [w, -d], [w, d], [-w, d]].map(([x, y]) => ({
    x: position.x + x! * cos - y! * sin,
    y: position.y + x! * sin + y! * cos,
  }))
}

/**
 * 여닫이문의 열림. 문짝은 열리는 쪽 벽면에 달려 있고 90도까지 열린다.
 * 열린 문짝은 hinge에서 open까지의 선이다. 호는 hinge가 중심이고 closed에서 open까지 간다.
 * SVG 경로로는 `M closed A radius radius 0 0 (clockwise ? 1 : 0) open`이다.
 */
export interface DoorSwing {
  hinge: Point
  /** 닫혔을 때와 열렸을 때 문짝 끝의 위치 */
  closed: Point
  open: Point
  /** 문짝의 길이. 문의 폭과 같다. */
  radius: number
  /** 평면도에서 볼 때 시계 방향으로 열리는지 */
  clockwise: boolean
}

/** 여닫이문이 아니거나, 열림 방향이 없거나, 벽의 길이가 0이면 null. 벽을 벗어난 문도 잘라내지 않는다. */
export function doorSwing(
  wall: Pick<Wall, 'start' | 'end' | 'thickness'>,
  opening: Pick<Opening, 'position' | 'width' | 'kind' | 'swing'>,
): DoorSwing | null {
  const { kind, swing, width } = opening
  if (kind !== 'door' || !swing || !directionOf(wall)) return null
  const [leftStart, leftEnd, rightEnd, rightStart] = openingOutline(wall, opening) as [Point, Point, Point, Point]
  const [start, end] = swing.side === 'left' ? [leftStart, leftEnd] : [rightStart, rightEnd]
  const [hinge, closed] = swing.hinge === 'start' ? [start, end] : [end, start]
  const clockwise = (swing.hinge === 'start') === (swing.side === 'right')
  const turn = clockwise ? 1 : -1
  const open = {
    x: hinge.x - turn * (closed.y - hinge.y),
    y: hinge.y + turn * (closed.x - hinge.x),
  }
  return { hinge, closed, open, radius: width, clockwise }
}
