import type { Issue, IssueCode } from './validate.ts'

/**
 * 병합 결과나 재인식 결과에서 새로 생기면 '구조 문제'로 알릴 것(VC-7). 나머지 문제는 '확인할 것'이다.
 * OPENING_TOO_TALL은 계획 목록에 없었지만 error 등급이라 넣었다(M5-1a에서 정함).
 */
export const STRUCTURAL_ISSUES: ReadonlySet<IssueCode> = new Set<IssueCode>([
  'MISSING_REFERENCE', 'ZERO_LENGTH', 'OPEN_END', 'OVERLAPPING_LINES', 'OPENING_OUTSIDE_WALL', 'OPENING_TOO_TALL',
  'OPENING_BLOCKED', 'OPENINGS_OVERLAP', 'ROOM_NOT_ENCLOSED', 'ROOMS_SHARE_REGION',
])

/**
 * 같은 문제를 같게 보는 키: 코드와 정렬한 대상. 벽 겹침처럼 대상 둘의 순서가 장면마다 달라질 수 있어 순서는 보지 않는다.
 * id에 어떤 글자가 들어도 다른 문제가 같은 키가 되지 않게 JSON으로 만든다.
 */
export function issueKey(issue: Pick<Issue, 'code' | 'targets'>): string {
  const targets = issue.targets.map((t) => JSON.stringify([t.kind, t.id])).sort()
  return `${issue.code}|${targets.join(',')}`
}

/** after에서 before 어디에도 없던 문제. after의 순서를 그대로 둔다. */
export function newIssues(before: readonly Issue[], after: readonly Issue[]): Issue[] {
  const seen = new Set(before.map(issueKey))
  return after.filter((issue) => !seen.has(issueKey(issue)))
}
