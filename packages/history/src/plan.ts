import { emptyScene, type Scene } from '@home-renderer/scene-core'
import {
  HistoryError, messageProblem, normalizeCoAuthors, type Author, type Branch, type Commit, type NewCommit,
} from './model.ts'
import { sameScene } from './scene.ts'

/** 화면과 메시지에 쓰는 짧은 커밋 id */
export const shortId = (id: string) => id.slice(0, 7)

export const AUTO_COMMIT_MESSAGE = '되돌리기 전 자동 커밋'

export interface CommitRequest {
  author: Author
  /** 지난 커밋 뒤 편집한 사람들. 작성자와 중복은 빠진다 */
  editors: readonly Author[]
  message: string
}

/**
 * 작업본을 커밋할 내용을 만든다. 마지막 커밋과 내용이 같으면 null이다.
 * head는 마지막 커밋의 장면이다. 커밋이 없으면 null, 읽을 수 없으면(더 새 버전 등) undefined이며 이때는 비교하지 않고 만든다.
 * 메시지가 비었거나 너무 길면 INVALID를 던진다.
 */
export function planCommit(head: Scene | null | undefined, working: Scene, request: CommitRequest): NewCommit | null {
  const problem = messageProblem(request.message)
  if (problem) throw new HistoryError('INVALID', problem)
  if (head !== undefined && sameScene(head ?? emptyScene(), working)) return null
  return {
    author: request.author,
    coAuthors: normalizeCoAuthors(request.author, request.editors),
    message: request.message.trim(),
    kind: 'commit',
    scene: working,
  }
}

export interface RevertInput {
  /** 되돌릴 브랜치(지금 브랜치) */
  branch: Pick<Branch, 'id' | 'name' | 'head'>
  /** branch.head의 장면. 커밋이 없으면 null, 읽을 수 없으면 undefined이며 이때는 작업본이 바뀐 것으로 보아 자동 커밋을 남긴다 */
  head: Scene | null | undefined
  /** 커밋하지 않은 변경이 들어 있는 지금 작업본 */
  working: Scene
  target: {
    commit: Pick<Commit, 'id'>
    scene: Scene
    /** 그 커밋을 고른 브랜치 */
    branch: Pick<Branch, 'id' | 'name'>
    /** 대상 커밋이 지금 브랜치의 이력에 있는지. 없으면 다른 브랜치의 커밋으로 통째로 바꾸는 것이다 */
    onBranch: boolean
  }
  author: Author
  /** 지난 커밋 뒤 편집한 사람들. 자동 커밋의 공동 작성자가 된다 */
  editors: readonly Author[]
  /** 비우면 기본 문구를 쓴다 */
  message?: string
}

export type RevertPlan =
  /** 작업본이 이미 대상과 같다. 아무것도 만들지 않는다 */
  | { type: 'unchanged' }
  | {
    /** revert: 같은 브랜치의 과거로, replace: 다른 브랜치의 커밋으로 통째로 */
    type: 'revert' | 'replace'
    /** 커밋하지 않은 변경을 먼저 담는 자동 커밋이 있는지. 있으면 commits의 첫 항목이다 */
    autoCommit: boolean
    /** 차례대로 붙일 커밋 */
    commits: NewCommit[]
    /** 되돌린 뒤의 작업본. 대상 커밋의 장면을 지금 스키마로 읽은 것이다 */
    scene: Scene
  }

/**
 * 되돌리기(VC-4)를 순수하게 계산한다. 저장과 접속자 알림은 부르는 쪽이 한다.
 *
 * - 작업본에 커밋하지 않은 변경이 있으면 먼저 자동 커밋을 만든다.
 * - 작업본이 이미 대상과 같으면 아무것도 하지 않는다.
 * - 대상이 다른 브랜치에만 있으면 그 내용으로 통째로 바꾼다. 섞지 않으며, 이전 상태는 앞 커밋으로 남는다.
 *   새 커밋의 부모는 지금 브랜치의 마지막 커밋 하나다. 병합 커밋이 아니다.
 */
export function planRevert(input: RevertInput): RevertPlan {
  const { branch, working, target, author } = input
  if (sameScene(working, target.scene)) return { type: 'unchanged' }

  const commits: NewCommit[] = []
  const autoCommit = input.head === undefined || !sameScene(input.head ?? emptyScene(), working)
  if (autoCommit) {
    commits.push({
      author,
      coAuthors: normalizeCoAuthors(author, input.editors),
      message: AUTO_COMMIT_MESSAGE,
      kind: 'auto',
      scene: working,
    })
  }

  const type = target.onBranch ? 'revert' : 'replace'
  const given = input.message?.trim()
  if (given) {
    const problem = messageProblem(given)
    if (problem) throw new HistoryError('INVALID', problem)
  }
  const message = given || (type === 'revert'
    ? `${shortId(target.commit.id)} 시점으로 되돌리기`
    : `${target.branch.name}의 ${shortId(target.commit.id)}(으)로 ${branch.name}을(를) 바꾸기`)
  commits.push({
    author,
    coAuthors: [],
    message,
    kind: type,
    source: { commitId: target.commit.id, branchId: target.branch.id },
    scene: target.scene,
  })
  return { type, autoCommit, commits, scene: target.scene }
}

/** 확인 창에 보일 설명 */
export function describeRevertPlan(plan: RevertPlan, branchName: string): string[] {
  if (plan.type === 'unchanged') return ['작업본이 이미 이 시점과 같습니다. 바뀌는 것이 없습니다.']
  const lines: string[] = []
  if (plan.autoCommit) lines.push('커밋하지 않은 변경을 먼저 자동 커밋으로 남깁니다.')
  lines.push(plan.type === 'revert'
    ? `${branchName}을(를) 이 시점의 내용으로 되돌리는 새 커밋을 만듭니다.`
    : `${branchName}을(를) 다른 브랜치의 이 커밋 내용으로 통째로 바꾸는 새 커밋을 만듭니다. 두 안을 섞지 않습니다.`)
  lines.push('이전 상태는 커밋으로 남아 다시 되돌릴 수 있습니다.')
  return lines
}
