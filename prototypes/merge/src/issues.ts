import { validateScene, type Issue, type IssueCode, type Scene } from './sc.ts'

/** 병합 결과에서 새로 생기면 구조 문제로 알릴 것(VC-7). 나머지는 "확인할 것"이다. */
export const STRUCTURAL: ReadonlySet<IssueCode> = new Set<IssueCode>([
  'MISSING_REFERENCE', 'ZERO_LENGTH', 'OPEN_END', 'OVERLAPPING_LINES', 'OPENING_OUTSIDE_WALL', 'OPENING_TOO_TALL',
  'OPENING_BLOCKED', 'OPENINGS_OVERLAP', 'ROOM_NOT_ENCLOSED', 'ROOMS_SHARE_REGION',
])

/** 같은 문제를 같게 보는 키. 대상 순서는 보지 않는다(벽 겹침처럼 대상 둘의 순서가 장면마다 달라질 수 있다). */
export function issueKey(issue: Issue): string {
  return `${issue.code}|${issue.targets.map((t) => `${t.kind}:${t.id}`).sort().join(',')}`
}

/** after에서 before 어디에도 없던 문제 */
export function newIssues(before: readonly Issue[], after: readonly Issue[]): Issue[] {
  const seen = new Set(before.map(issueKey))
  return after.filter((i) => !seen.has(issueKey(i)))
}

export interface MergeCheck {
  structural: Issue[]
  review: Issue[]
}

/** 두 부모 어느 쪽에도 없던 문제를 구조 문제와 확인할 것으로 나눈다. 부모의 문제는 미리 구해 넘길 수 있다. */
export function checkMerge(ours: Scene | Issue[], theirs: Scene | Issue[], result: Scene): MergeCheck {
  const issues = (s: Scene | Issue[]) => (Array.isArray(s) ? s : validateScene(s))
  const fresh = newIssues([...issues(ours), ...issues(theirs)], validateScene(result))
  return { structural: fresh.filter((i) => STRUCTURAL.has(i.code)), review: fresh.filter((i) => !STRUCTURAL.has(i.code)) }
}
