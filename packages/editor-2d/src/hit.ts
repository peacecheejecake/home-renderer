import { containsPoint, distance, faceContains, type ElementRef, type Point } from '@home-renderer/scene-core'
import type { Plan } from './plan.ts'

/** 요소를 이루는 조각. 폭이 좁으면 화면에서 누르기 어려우므로 둘레까지 눌린 것으로 본다. */
interface Part {
  points: Point[]
  closed: boolean
  /** 가장 좁은 폭(mm). 선은 0이다. */
  thin: number
}

interface Target {
  ref: ElementRef
  parts: Part[]
}

/** 선분 위에서 p와 가장 가까운 점 */
function nearestOnSegment(p: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)
  const c = Math.max(0, Math.min(1, t))
  return { x: a.x + c * dx, y: a.y + c * dy }
}

/** 다각형의 둘레 또는 꺾은선 위에서 p와 가장 가까운 점 */
export function nearestOnOutline(p: Point, points: readonly Point[], closed = true): Point {
  let best = points[0]!
  for (let i = closed ? 0 : 1; i < points.length; i++) {
    const q = nearestOnSegment(p, points.at(i - 1)!, points[i]!)
    if (distance(p, q) < distance(p, best)) best = q
  }
  return best
}

/** 아래에 있는 것부터 차례로 늘어놓는다. 방은 나머지가 없을 때만 고르므로 넣지 않는다. */
function targetsOf(plan: Plan): Target[] {
  return [
    ...plan.walls.map(({ wall, pieces }): Target => ({
      ref: { kind: 'walls', id: wall.id },
      parts: pieces.map((points) => ({ points, closed: true, thin: wall.thickness })),
    })),
    ...plan.dividers.map(({ id, start, end }): Target => ({
      ref: { kind: 'dividers', id },
      parts: [{ points: [start, end], closed: false, thin: 0 }],
    })),
    ...plan.stack.map((item): Target => {
      const [a, b, c] = item.outline as [Point, Point, Point]
      const parts = [{ points: item.outline, closed: true, thin: Math.min(distance(a, b), distance(b, c)) }]
      if (item.kind === 'openings' && item.swing) {
        parts.push({ points: [item.swing.hinge, item.swing.open], closed: false, thin: 0 })
      }
      return { ref: { kind: item.kind, id: item.entity.id }, parts }
    }),
    ...plan.rooms.filter((r) => !r.face).map(({ room }): Target => ({
      ref: { kind: 'rooms', id: room.id },
      parts: [{ points: [room.anchor], closed: false, thin: 0 }],
    })),
  ]
}

const contains = (target: Target, p: Point) =>
  target.parts.some((part) => part.closed && containsPoint(part.points, p))

/**
 * 누른 점의 요소를 찾는다. 겹친 곳에서는 작고 위에 있는 것을 고른다.
 * reach는 손가락이나 커서가 닿은 것으로 보는 반지름(mm)이다. 이보다 얇은 요소만 그만큼 넓혀서 본다.
 */
export function hitTest(plan: Plan, p: Point, reach: number): ElementRef | null {
  const targets = targetsOf(plan)
  const pressed = targets.findLastIndex((t) => contains(t, p))

  let near: { index: number; distance: number } | null = null
  targets.forEach((target, index) => {
    if (index <= pressed) return
    for (const { points, closed, thin } of target.parts) {
      const q = nearestOnOutline(p, points, closed)
      const d = distance(p, q)
      if (d > reach - thin / 2) continue
      // 정확히 누른 것이 있으면, 그 위에 얹혀 있는 얇은 것만 앞선다. 옆에 나란히 있는 것은 아니다.
      if (pressed >= 0 && !contains(targets[pressed]!, q)) continue
      if (!near || d <= near.distance) near = { index, distance: d }
    }
  })
  const index = (near as { index: number } | null)?.index ?? pressed
  if (index >= 0) return targets[index]!.ref

  // 한 영역에 방이 둘이면(동시 편집) 기준점이 가까운 쪽을 고른다.
  const [room] = plan.rooms
    .filter((r) => r.face && faceContains(r.face, p))
    .sort((a, b) => distance(a.room.anchor, p) - distance(b.room.anchor, p))
  return room ? { kind: 'rooms', id: room.room.id } : null
}
