import { SceneError } from './errors.ts'
import type { Point, Scene } from './schema.ts'
import { TOLERANCE, distance, distanceToSegment } from './topology.ts'

/**
 * 에이전트의 묶음이 화면이나 서버를 멈추게 하지 않도록 두는 한도. 큰 집의 몇 배로 잡았다.
 * 사용자가 직접 고치는 장면에는 적용하지 않는다.
 *
 * - contacts: 몸통이 맞닿거나 겹치는 벽과 경계선의 쌍. 영역 계산의 시간은 선의 수보다 이 수에 좌우된다.
 *   중심선이 교차하는 곳만 세면 두꺼운 벽이 서로 파묻힌 장면(중심선은 떨어져 있어도 수 분이 걸린다)을 놓친다.
 *   바닥 다각형까지 구하는 levelTopology가 300쌍에 1초 가까이, 700쌍에 3초 넘게 걸린다.
 *   실제 집은 벽 하나에 1.5쌍쯤이라(예시 집은 벽 17개에 25쌍) 300쌍이면 벽 200개인 집까지 들어간다.
 * - openings: 서로 겹치거나 벽에 막힌 것이 많을수록 validateScene이 느려진다. 1,800개가 한곳에 겹치면 40초, 300개면 0.3초다.
 * - edits: 한 묶음에서 장면을 바꾸는 명령(editor의 메서드 호출)의 수
 *
 * 편집 명령과 검사는 바닥 다각형을 구하지 않아 이보다 훨씬 빠르다. 개발용 Mac에서 한도에 가까운 장면들로 잰 가장 긴 시간은
 * 편집 하나짜리 묶음이 1초 미만, 명령 200개짜리 묶음이 5초 미만이다.
 */
export const SCENE_LIMITS = {
  levels: 10, lines: 400, contacts: 300, rooms: 150, openings: 300, fixtures: 200, placements: 500, photos: 500,
  furnitureVersions: 500, edits: 200,
} as const

type Line = { start: Point; end: Point; thickness: number; levelId: string }

const side = (a: Point, b: Point, p: Point) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)

/** 두 선의 몸통이 닿거나 겹칠 만큼 가까운지 */
function inContact(a: Line, b: Line): boolean {
  const reach = (a.thickness + b.thickness) / 2 + TOLERANCE
  if (Math.min(a.start.y, a.end.y) - reach > Math.max(b.start.y, b.end.y)) return false
  if (Math.min(b.start.y, b.end.y) - reach > Math.max(a.start.y, a.end.y)) return false
  const crosses = side(a.start, a.end, b.start) * side(a.start, a.end, b.end) < 0
    && side(b.start, b.end, a.start) * side(b.start, b.end, a.end) < 0
  return crosses || Math.min(
    distanceToSegment(a.start, b), distanceToSegment(a.end, b), distanceToSegment(b.start, a), distanceToSegment(b.end, a),
  ) <= reach
}

export interface SceneLimitProblem {
  limit: Exclude<keyof typeof SCENE_LIMITS, 'edits'>
  max: number
  /** 셀 수 있는 데까지 센 수. 한도를 넘으면 세기를 멈춘다. */
  count: number
}

/** 영역을 계산하기 전에 장면의 크기를 본다. 한도 안이면 null. 영역 계산은 하지 않으므로 어떤 장면에서도 금방 끝난다. */
export function findSizeProblem(scene: Scene): SceneLimitProblem | null {
  const over = (limit: SceneLimitProblem['limit'], count: number) =>
    count > SCENE_LIMITS[limit] ? { limit, max: SCENE_LIMITS[limit], count } : null
  const simple = (['levels', 'rooms', 'openings', 'fixtures', 'placements', 'photos', 'furnitureVersions'] as const)
    .map((kind) => over(kind, Object.keys(scene[kind]).length)).find((problem) => problem !== null)
    ?? over('lines', Object.keys(scene.walls).length + Object.keys(scene.dividers).length)
  if (simple) return simple

  // 멀리 있는 쌍이 대부분이므로, 몸통이 시작하는 x 순서로 늘어놓고 x가 겹치는 쌍만 비교한다.
  const lines = [...Object.values(scene.walls), ...Object.values(scene.dividers).map((d) => ({ ...d, thickness: 0 }))]
    .filter((line) => distance(line.start, line.end) > TOLERANCE)
    .map((line) => {
      const half = (line.thickness + TOLERANCE) / 2
      return { line, from: Math.min(line.start.x, line.end.x) - half, to: Math.max(line.start.x, line.end.x) + half }
    })
    .sort((a, b) => a.from - b.from)
  let contacts = 0
  for (const [i, a] of lines.entries()) {
    for (let j = i + 1; j < lines.length && lines[j]!.from <= a.to; j++) {
      const b = lines[j]!.line
      if (a.line.levelId !== b.levelId || !inContact(a.line, b)) continue
      contacts += 1
      const problem = over('contacts', contacts)
      if (problem) return problem
    }
  }
  return null
}

/** 한도를 넘으면 SceneError(LIMIT)를 던진다. */
export function checkSceneSize(scene: Scene) {
  const problem = findSizeProblem(scene)
  if (problem) throw new SceneError('LIMIT', `장면이 너무 큽니다(${problem.limit} 한도 ${problem.max})`)
}
