import type { Scene } from '@home-renderer/scene-core'

/** main 브랜치의 id. 지울 수 없고 이름도 바꿀 수 없다. */
export const MAIN_BRANCH = 'main'

export const HISTORY_LIMITS = {
  /** 커밋 메시지의 최대 글자 수 */
  message: 500,
  /** 브랜치 이름의 최대 글자 수 */
  branchName: 40,
  /** 한 번에 불러오는 커밋 수의 최대값 */
  page: 200,
} as const

/** 커밋을 만든 사람. 에이전트가 한 편집은 토큰 주인(userId)과 에이전트 이름으로 남는다. */
export interface Author {
  /** 서버의 사용자 id. 로그인 없이 쓰는 로컬 구현에서는 임의의 고정 값이다 */
  userId: string
  /** 표시 이름. 탈퇴한 사용자는 null이며 "탈퇴한 사용자"로 보인다 */
  name: string | null
  /** 에이전트의 편집이면 그 에이전트의 이름 */
  agent?: string
}

/**
 * - commit: 사용자가 메시지를 적어 만든 커밋
 * - auto: 되돌리기 전에 커밋하지 않은 변경을 담은 자동 커밋
 * - revert: 같은 브랜치의 과거 시점으로 되돌린 커밋
 * - replace: 다른 브랜치의 커밋으로 통째로 바꾼 커밋(병합이 생기기 전의 대신)
 * - merge: 다른 브랜치를 병합한 커밋. 부모가 둘이다(두 번째가 병합한 커밋)
 */
export type CommitKind = 'commit' | 'auto' | 'revert' | 'replace' | 'merge'

/** 저장소가 받는 커밋 종류 전부 */
export const COMMIT_KINDS: readonly CommitKind[] = ['commit', 'auto', 'revert', 'replace', 'merge']

/** 되돌리기·바꾸기에서 내용을 가져온 커밋, 병합에서 병합한 커밋 */
export interface CommitSource {
  commitId: string
  /** 바꾸기·병합에서 그 커밋을 고른 브랜치. 되돌리기에서는 현재 브랜치다 */
  branchId: string
}

/** 커밋의 메타데이터. 장면은 따로 읽는다. 만든 뒤에는 바뀌지 않는다. */
export interface Commit {
  id: string
  /** 첫 커밋은 빈 배열. 병합 커밋만 둘이다. 첫 항목이 브랜치를 따라 내려가는 부모, 두 번째가 병합한 커밋이다 */
  parents: string[]
  author: Author
  /** 지난 커밋 뒤 편집한 다른 사람들. 작성자는 들지 않는다 */
  coAuthors: Author[]
  message: string
  /** 저장소가 정한 시각(epoch ms) */
  createdAt: number
  kind: CommitKind
  source?: CommitSource
}

/** 저장소에 넘기는 새 커밋. id, 부모, 시각은 저장소가 정한다. */
export interface NewCommit {
  author: Author
  coAuthors: Author[]
  message: string
  kind: CommitKind
  source?: CommitSource
  /**
   * 병합 커밋(kind 'merge')의 두 번째 부모. 저장소는 [앞 커밋, mergeParent]를 부모로 쓴다.
   * merge에는 반드시 있어야 하고 다른 종류에는 없어야 한다. 앞 커밋이 없거나(첫 커밋) 없는 커밋이면 INVALID
   */
  mergeParent?: string
  /** 그 시점의 장면 전체. 저장소는 받은 그대로 두고 고치지 않는다 */
  scene: Scene
}

export interface Branch {
  id: string
  name: string
  /** 마지막 커밋. 아직 커밋이 없는 새 집의 main만 null이다 */
  head: string | null
  /** 만들 때 고른 커밋. main은 null */
  base: string | null
  createdAt: number
  createdBy: Author | null
}

export interface CommitPage {
  /** 최신 순. 첫 부모를 따라 내려간다 */
  commits: Commit[]
  /** 다음 쪽을 시작할 커밋 id. 더 없으면 null */
  next: string | null
}

export interface AppendInput {
  branchId: string
  /** 요청을 만들 때 본 브랜치의 마지막 커밋. 그사이 바뀌었으면 CONFLICT로 거절한다 */
  expectedHead: string | null
  /** 차례대로 이어 붙인다. 앞 커밋이 다음 커밋의 부모가 된다 */
  commits: NewCommit[]
  /** 같은 값으로 다시 보낸 요청은 처음 결과를 돌려주고 아무것도 만들지 않는다 */
  requestId: string
}

export interface AppendResult {
  branch: Branch
  /** 이번에 만든 커밋. 넘긴 순서와 같다 */
  commits: Commit[]
}

export interface CreateBranchInput {
  name: string
  /** 브랜치를 시작할 커밋. 어느 브랜치의 커밋이든 된다 */
  from: string
  createdBy: Author
  requestId: string
}

/**
 * 커밋과 브랜치를 담는 비동기 저장소. 로컬 구현(createMemoryHistoryStore)과 서버 구현이 같은 시험
 * (`@home-renderer/history/contract`)을 통과해야 한다.
 *
 * 커밋을 고치거나 지우는 메서드는 일부러 두지 않는다. 장면은 받은 그대로 저장하며, 옛 스키마의 장면은
 * 읽는 쪽(openCommit)이 바꾼다.
 */
export interface HistoryStore {
  listBranches(): Promise<Branch[]>
  getBranch(id: string): Promise<Branch | undefined>
  /** 이름이 맞지 않으면 INVALID, 같은 이름이 있으면 DUPLICATE, 커밋이 없으면 NOT_FOUND */
  createBranch(input: CreateBranchInput): Promise<Branch>
  /** 브랜치만 지우고 커밋은 남긴다. main은 INVALID, 없는 브랜치는 NOT_FOUND */
  deleteBranch(id: string): Promise<void>
  getCommit(id: string): Promise<Commit | undefined>
  /** from부터 첫 부모를 따라 최대 limit개. limit는 1~HISTORY_LIMITS.page로 줄인다 */
  listCommits(from: string, limit: number): Promise<CommitPage>
  /** 저장한 장면을 그대로 돌려준다. 돌려받은 값을 고쳐도 저장된 것은 바뀌지 않는다. 없는 커밋은 NOT_FOUND */
  readScene(commitId: string): Promise<unknown>
  /**
   * 커밋들을 한 번에 붙인다. 하나라도 실패하면 아무것도 남지 않는다.
   * 없는 브랜치는 NOT_FOUND, expectedHead가 다르면 CONFLICT, 빈 목록·빈 메시지·없는 source 커밋은 INVALID
   */
  append(input: AppendInput): Promise<AppendResult>
  /** 이미 처리한 append 요청의 결과. 처리한 적이 없거나 append가 아니었으면 undefined */
  recall(requestId: string): Promise<AppendResult | undefined>
  /**
   * 두 커밋의 가장 가까운 공통 조상들(계획 2.3). 첫 부모와 두 번째 부모를 모두 따라간다. 공통 조상 중 다른 공통 조상의
   * 조상이 아닌 것이며, 최근 순(createdAt이 큰 것, 같으면 id가 큰 것 먼저)이다. 둘 이상이면 엇갈린 병합이다.
   * 공통 조상이 없으면 빈 배열, 두 커밋 중 하나가 없으면 NOT_FOUND. a가 b의 조상이면 [a]다.
   */
  mergeBases(a: string, b: string): Promise<string[]>
}

export type HistoryErrorCode = 'NOT_FOUND' | 'CONFLICT' | 'INVALID' | 'DUPLICATE'

export class HistoryError extends Error {
  readonly code: HistoryErrorCode
  constructor(code: HistoryErrorCode, message: string) {
    super(message)
    this.name = 'HistoryError'
    this.code = code
  }
}

/** 브랜치 이름의 문제를 돌려준다. 맞으면 null. 앞뒤 공백은 저장할 때 지운다. */
export function branchNameProblem(name: string, existing: readonly Pick<Branch, 'name'>[] = []): string | null {
  const trimmed = name.trim()
  if (!trimmed) return '이름을 적어 주세요'
  if ([...trimmed].length > HISTORY_LIMITS.branchName) return `이름은 ${HISTORY_LIMITS.branchName}자까지입니다`
  // 줄바꿈이나 제어 문자가 있으면 목록에서 다른 이름처럼 보인다.
  if (/\p{Cc}/u.test(trimmed)) return '줄바꿈이나 제어 문자는 쓸 수 없습니다'
  const key = trimmed.toLocaleLowerCase()
  if (existing.some((branch) => branch.name.trim().toLocaleLowerCase() === key)) {
    return '같은 이름의 브랜치가 있습니다'
  }
  return null
}

/** 커밋 메시지의 문제를 돌려준다. 맞으면 null. */
export function messageProblem(message: string): string | null {
  const trimmed = message.trim()
  if (!trimmed) return '메시지를 적어 주세요'
  if ([...trimmed].length > HISTORY_LIMITS.message) return `메시지는 ${HISTORY_LIMITS.message}자까지입니다`
  return null
}

const authorKey = (author: Author) => `${author.userId}\u0000${author.agent ?? ''}`

/** 같은 사람(사람과 에이전트는 따로)을 한 번만 남기고 작성자를 뺀다. 처음 나온 순서를 지킨다. */
export function normalizeCoAuthors(author: Author, coAuthors: readonly Author[]): Author[] {
  const seen = new Set([authorKey(author)])
  const result: Author[] = []
  for (const person of coAuthors) {
    const key = authorKey(person)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(person)
  }
  return result
}

/** 화면에 보일 이름. 에이전트의 편집은 "에이전트 (주인)"으로 보인다. */
export function authorLabel(author: Author): string {
  const name = author.name ?? '탈퇴한 사용자'
  return author.agent ? `${author.agent} (${name})` : name
}
