import { bodyOutline, faceContains, findEntity, type Fixture, type Point, type Scene } from '@home-renderer/scene-core'
import { planOf } from './plan.ts'

/** 벽에 묻히거나 서로 겹친 설비. scene-core의 구조 검사는 설비의 충돌을 보지 않는다. */
export interface FixtureProblem {
  problem: string
  fixtures: string[]
}

/** 벽을 옮겨도 설비는 따라오지 않으므로, 편집 때문에 새로 생긴 것을 찾는다. */
export function newFixtureProblems(before: Scene, after: Scene): FixtureProblem[] {
  const old = new Set(fixtureProblems(before).map((p) => JSON.stringify(p)))
  return fixtureProblems(after).filter((p) => !old.has(JSON.stringify(p)))
}

export function fixtureProblems(scene: Scene): FixtureProblem[] {
  const fixtures = Object.values(scene.fixtures)
  const outlines = new Map(fixtures.map((f) => [f.id, bodyOutline(f)]))
  return fixtures.flatMap((f, i) => {
    const overlaps = fixtures.slice(i + 1).filter((g) => g.levelId === f.levelId && stacked(f, g) && bodiesOverlap(outlines.get(f.id)!, outlines.get(g.id)!))
      .map((g) => ({ problem: 'FIXTURES_OVERLAP', fixtures: [f.id, g.id] }))
    if (!findEntity(scene, 'levels', f.levelId)) return overlaps
    const plan = planOf(scene, f.levelId)
    const face = plan.faces.find((x) => faceContains(x, f.position))
    const buried = plan.bodies.some((body) => bodiesOverlap(outlines.get(f.id)!, body))
    return [...overlaps, ...(!face ? [{ problem: 'FIXTURE_OUTSIDE_ROOMS', fixtures: [f.id] }] : buried ? [{ problem: 'FIXTURE_IN_WALL', fixtures: [f.id] }] : [])]
  })
}
const stacked = (f: Fixture, g: Fixture) =>
  f.position.elevation < g.position.elevation + g.size.height && g.position.elevation < f.position.elevation + f.size.height
/** 두 볼록 다각형이 5mm 넘게 겹치는지 */
function bodiesOverlap(a: readonly Point[], b: readonly Point[]): boolean {
  return [a, b].every((shape) => shape.every((p, i) => {
    const q = shape[(i + 1) % shape.length]!
    const length = Math.hypot(q.x - p.x, q.y - p.y)
    if (length < 1e-6) return true
    const [x, y] = [(q.y - p.y) / length, -(q.x - p.x) / length]
    const range = (points: readonly Point[]) => {
      const at = points.map((r) => r.x * x + r.y * y)
      return [Math.min(...at), Math.max(...at)] as const
    }
    const [[a1, a2], [b1, b2]] = [range(a), range(b)]
    return Math.min(a2, b2) - Math.max(a1, b1) > 5
  }))
}
const noteTexts: Record<string, string> = {
  FIXTURES_OVERLAP: '설비끼리 겹칩니다. move_fixture로 옮깁니다.',
  FIXTURE_IN_WALL: '설비가 벽에 묻혔습니다. move_fixture의 against로 벽에 다시 붙입니다.',
  FIXTURE_OUTSIDE_ROOMS: '설비가 방 밖에 있습니다. move_fixture로 방 안으로 옮깁니다.',
}

const MAX = 10
/** 결과에 넣을 설비의 문제. 없으면 아무것도 넣지 않는다. */
export const fixtureReport = (problems: readonly FixtureProblem[]) => (problems.length === 0 ? {} : {
  fixture_problems: problems.slice(0, MAX).map((p) => ({ ...p, what_to_do: noteTexts[p.problem] })),
  ...(problems.length > MAX && { fixture_problems_total: problems.length }),
})
