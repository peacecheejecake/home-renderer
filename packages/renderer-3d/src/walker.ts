import {
  containsPoint, distance, wallHeight, wallOutline, wallSolids, type Point, type Scene, type WallCorner,
} from '@home-renderer/scene-core'

/** 걸을 때 막는 다각형 */
export type Blocker = readonly Point[]

/**
 * 걷는 사람의 반지름(mm). 이 두 배보다 좁은 문은 지나갈 수 없으므로 실제 몸보다 작게 잡는다.
 * 카메라가 벽면을 잘라 먹지 않을 만큼은(가까운 절단면 50mm) 떨어져 있어야 한다.
 */
export const WALKER_RADIUS = 120
/** 이보다 낮은 벽과 문턱은 넘어간다. */
const STEP_HEIGHT = 200
/** 문 위의 벽처럼 아랫면이 이보다 높으면 밑으로 지나간다. 눈높이보다 낮은 문도 막지 않는다. */
const HEADROOM = 1000

/** 벽에서 사람이 지나갈 수 없는 부분. 유리가 있는 창은 막고, 문짝과 가구는 막지 않는다. */
export function walkBlockers(scene: Scene, levelId: string, corners: readonly WallCorner[]): Blocker[] {
  const passable = Object.values(scene.openings).filter((o) => o.kind !== 'window')
  const blockers: Blocker[] = []
  for (const wall of Object.values(scene.walls)) {
    if (wall.levelId !== levelId) continue
    const height = wallHeight(scene, wall) ?? 0
    for (const solid of wallSolids(wall, height, passable)) {
      if (solid.top > STEP_HEIGHT && solid.bottom < HEADROOM) {
        blockers.push(wallOutline({ ...solid, thickness: wall.thickness }))
      }
    }
    if (height > STEP_HEIGHT) blockers.push(...corners.filter((c) => c.wallId === wall.id).map((c) => c.outline))
  }
  return blockers
}

interface Contact {
  /** 다각형까지의 거리. 안에 있으면 음수 */
  clearance: number
  /** 다각형에서 반지름만큼 떨어진 자리 */
  pushed: Point
}

function contact(polygon: Blocker, p: Point): Contact {
  let best = Infinity
  let nearest = p
  let normal: Point = { x: 0, y: 0 }
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!
    const dx = b.x - a.x
    const dy = b.y - a.y
    const squared = dx * dx + dy * dy
    if (squared === 0) return
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / squared))
    const q = { x: a.x + t * dx, y: a.y + t * dy }
    const d = distance(p, q)
    if (d < best) {
      best = d
      nearest = q
      normal = { x: dy / Math.sqrt(squared), y: -dx / Math.sqrt(squared) }
    }
  })
  const inside = containsPoint(polygon, p)
  if (!inside && best > 1e-9) normal = { x: (p.x - nearest.x) / best, y: (p.y - nearest.y) / best }
  return {
    clearance: inside ? -best : best,
    pushed: { x: nearest.x + normal.x * WALKER_RADIUS, y: nearest.y + normal.y * WALKER_RADIUS },
  }
}

const tightest = (blockers: readonly Blocker[], p: Point): Contact =>
  blockers.map((b) => contact(b, p)).reduce((a, b) => (b.clearance < a.clearance ? b : a), {
    clearance: Infinity, pushed: p,
  })

/** 벽에 붙거나 묻힌 자리를 가장 가까운 빈자리로 옮긴다. */
export function pushOut(blockers: readonly Blocker[], p: Point): Point {
  let at = p
  for (let i = 0; i < 12; i++) {
    const { clearance, pushed } = tightest(blockers, at)
    if (clearance >= WALKER_RADIUS - 0.01) break
    at = pushed
  }
  return at
}

function crosses(a: Point, b: Point, polygon: Blocker): boolean {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x))
  return polygon.some((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!
    return side(a, b, p) !== side(a, b, q) && side(p, q, a) !== side(p, q, b)
  })
}

/**
 * from에서 delta만큼 걷는다. 벽에 닿으면 벽을 따라 미끄러지고, 한 번에 멀리 가도 벽을 건너뛰지 않는다.
 * 벽 속에서 시작하면(평면도에서 벽을 눌러 옮긴 경우) 먼저 가까운 쪽으로 빠져나온다.
 */
export function walk(blockers: readonly Blocker[], from: Point, delta: Point): Point {
  const total = Math.hypot(delta.x, delta.y)
  if (total === 0) return from
  const near = blockers.filter((polygon) => {
    const reach = total + WALKER_RADIUS * 4
    return contact(polygon, from).clearance < reach
  })
  const steps = Math.ceil(total / (WALKER_RADIUS / 3))
  let at = from
  for (let i = 0; i < steps; i++) {
    const current = tightest(near, at).clearance
    const next = pushOut(near, { x: at.x + delta.x / steps, y: at.y + delta.y / steps })
    const stuck = current < 0
    if (!stuck && near.some((polygon) => crosses(at, next, polygon))) break
    const room = tightest(near, next).clearance
    if (room < WALKER_RADIUS - 0.1 && room < current) break
    at = next
  }
  return at
}
