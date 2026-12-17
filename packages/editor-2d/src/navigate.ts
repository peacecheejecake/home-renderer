import { containsPoint, distance, faceContains, type Piece, type Point } from '@home-renderer/scene-core'
import { nearestOnOutline } from './hit.ts'
import { largestBox } from './labels.ts'
import type { Plan } from './plan.ts'

export interface Destination {
  levelId: string
  /** 옮겨 갈 평면 좌표(mm). 정수가 아닐 수 있다. */
  position: Point
  /** 그 자리의 방. 방이 지정되지 않은 곳이면 null */
  roomId: string | null
}

/** 벽을 눌렀을 때 벽에서 이만큼(mm) 떨어진 방 안쪽에 세운다. 좁으면 줄인다. */
const CLEARANCE = [300, 150, 50, 10, 1]
/** 방의 모서리에서는 누른 쪽의 반대편이 바닥이 아닐 수 있어 둘레의 여러 방향을 살핀다. */
const DIRECTIONS = 32

const inPiece = ({ outline, holes }: Piece, p: Point) =>
  containsPoint(outline, p) && !holes.some((h) => containsPoint(h, p))

/** 누른 곳이 벽 속이면 가장 가까운 바닥으로 옮긴다. 1인칭 시점이 벽에 갇히지 않게 한다. */
export function standingPoint(plan: Plan, p: Point): Point {
  if (!plan.walls.some((w) => w.pieces.some((piece) => containsPoint(piece, p)))) return p
  const floors = plan.rooms
    .flatMap((r) => r.face?.inner ?? [])
    .map((piece) => ({ piece, edge: nearestOnPiece(p, piece) }))
    .sort((a, b) => distance(p, a.edge) - distance(p, b.edge))
  for (const { piece, edge } of floors) {
    const point = stepInto(piece, edge, p) ?? largestBox(piece, [], { width: 1, height: 1 })?.point
    if (point) return point
  }
  return p
}

const nearestOnPiece = (p: Point, { outline, holes }: Piece): Point =>
  [outline, ...holes]
    .map((loop) => nearestOnOutline(p, loop))
    .reduce((a, b) => (distance(p, b) < distance(p, a) ? b : a))

/** 바닥의 가장자리 edge에서 안쪽으로 들어간 점. 같은 거리라면 벽에서 가장 먼 쪽을 고른다. */
function stepInto(piece: Piece, edge: Point, from: Point): Point | null {
  const d = distance(from, edge)
  const away = d > 0 ? { x: (edge.x - from.x) / d, y: (edge.y - from.y) / d } : { x: 1, y: 0 }
  for (const clearance of CLEARANCE) {
    let best: { point: Point; depth: number } | null = null
    for (let i = 0; i < DIRECTIONS; i++) {
      const cos = Math.cos((2 * Math.PI * i) / DIRECTIONS)
      const sin = Math.sin((2 * Math.PI * i) / DIRECTIONS)
      const point = {
        x: edge.x + clearance * (away.x * cos - away.y * sin),
        y: edge.y + clearance * (away.x * sin + away.y * cos),
      }
      if (!inPiece(piece, point)) continue
      const depth = distance(point, nearestOnPiece(point, piece))
      // 벽에 붙다시피 한 자리는 다음 거리에서 다시 찾는다.
      if (depth > clearance * 0.1 && (!best || depth > best.depth + 1e-6)) best = { point, depth }
    }
    if (best) return best.point
  }
  return null
}

export const roomAt = (plan: Plan, p: Point): string | null =>
  plan.rooms.find((r) => r.face && faceContains(r.face, p))?.room.id ?? null
