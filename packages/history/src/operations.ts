import type { Scene } from '@home-renderer/scene-core'
import { HISTORY_LIMITS, HistoryError, type Author, type Branch, type Commit, type CommitPage, type HistoryStore } from './model.ts'
import { planCommit, planRevert, type RevertPlan } from './plan.ts'
import { readStoredScene } from './scene.ts'

async function branchOf(store: HistoryStore, id: string): Promise<Branch> {
  const branch = await store.getBranch(id)
  if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
  return branch
}

/** 비교용으로 마지막 커밋의 장면을 읽는다. 읽을 수 없는 장면(더 새 버전 등)이면 undefined로, 항상 바뀐 것으로 본다. */
async function headScene(store: HistoryStore, head: string | null): Promise<Scene | null | undefined> {
  if (head === null) return null
  const reading = readStoredScene(await store.readScene(head))
  return reading.status === 'ok' ? reading.scene : undefined
}

/**
 * commit이 from에서 부모를 따라 닿는 커밋인지(from 자신 포함). 서버 저장소에서 커밋마다 요청하지 않도록
 * 첫 부모 줄기는 listCommits로 쪽 단위(최대 HISTORY_LIMITS.page개)로 걷는다. 병합 커밋(M5)의 다른 부모는 따로 걷는다.
 */
export async function isInHistory(
  store: Pick<HistoryStore, 'listCommits'>, commitId: string, from: string | null,
): Promise<boolean> {
  if (from === null) return false
  const seen = new Set<string>()
  const starts = [from]
  while (starts.length) {
    let next: string | null = starts.pop()!
    while (next !== null && !seen.has(next)) {
      const page: CommitPage = await store.listCommits(next, HISTORY_LIMITS.page)
      next = page.next
      for (const commit of page.commits) {
        if (commit.id === commitId) return true
        // 이미 걸은 줄기에 닿으면 그 뒤는 이미 본 것이다.
        if (seen.has(commit.id)) { next = null; break }
        seen.add(commit.id)
        starts.push(...commit.parents.slice(1))
      }
    }
  }
  return false
}

export interface CommitWorkingCopyInput {
  branchId: string
  /** 커밋할 작업본. 서버에서는 특정 번호의 장면이다 */
  scene: Scene
  author: Author
  editors: readonly Author[]
  message: string
  requestId: string
}

export type CommitWorkingCopyResult =
  | { status: 'created'; commit: Commit; branch: Branch }
  /** 마지막 커밋과 같아 만들지 않았다 */
  | { status: 'unchanged'; branch: Branch }

/**
 * 작업본을 커밋한다(VC-1). 바뀐 것이 없으면 만들지 않고, 같은 requestId로 다시 부르면 처음 결과를 돌려준다.
 * 그사이 다른 커밋이 생겼으면 CONFLICT를 던진다. 다시 읽고 부르면 된다.
 */
export async function commitWorkingCopy(store: HistoryStore, input: CommitWorkingCopyInput): Promise<CommitWorkingCopyResult> {
  const recalled = await store.recall(input.requestId)
  if (recalled) return { status: 'created', commit: recalled.commits[0]!, branch: recalled.branch }
  const branch = await branchOf(store, input.branchId)
  const head = await headScene(store, branch.head)
  const commit = planCommit(head, input.scene, input)
  if (!commit) return { status: 'unchanged', branch }
  const result = await store.append({
    branchId: branch.id, expectedHead: branch.head, commits: [commit], requestId: input.requestId,
  })
  return { status: 'created', commit: result.commits[0]!, branch: result.branch }
}

export interface RevertBranchInput {
  branchId: string
  /** 커밋하지 않은 변경이 들어 있는 지금 작업본 */
  working: Scene
  /** 되돌릴 시점. branchId는 그 커밋을 고른 브랜치다 */
  target: { commitId: string; branchId: string }
  author: Author
  editors: readonly Author[]
  message?: string
  requestId: string
}

export type RevertBranchResult =
  | { status: 'unchanged'; branch: Branch }
  | {
    status: 'done'
    type: 'revert' | 'replace'
    branch: Branch
    /** 이번에 만든 커밋. 자동 커밋이 있으면 첫 항목이다 */
    commits: Commit[]
    /** 새 작업본. 부르는 쪽이 작업본을 이것으로 바꾸고 접속자에게 알린다 */
    scene: Scene
  }

/**
 * 되돌리기 계획을 저장소에서 읽어 계산만 한다. 확인 창에 보일 내용(describeRevertPlan)을 만들 때 쓴다.
 * 실제로 붙일 때는 revertBranch를 다시 부른다. 그사이 바뀌었으면 거기서 다시 계산한다.
 */
export async function previewRevert(
  store: HistoryStore, input: Omit<RevertBranchInput, 'requestId'>,
): Promise<{ branch: Branch; plan: RevertPlan }> {
  const branch = await branchOf(store, input.branchId)
  const target = await store.getCommit(input.target.commitId)
  if (!target) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
  const reading = readStoredScene(await store.readScene(target.id))
  if (reading.status === 'newer') throw new HistoryError('INVALID', '더 새로운 버전의 앱이 만든 커밋이라 되돌릴 수 없습니다')
  if (reading.status === 'broken') throw new HistoryError('INVALID', `커밋의 장면을 읽을 수 없습니다: ${reading.reason}`)
  // 브랜치가 지워졌어도 커밋은 남으므로 이름 대신 id를 쓴다.
  const source = await store.getBranch(input.target.branchId) ?? { id: input.target.branchId, name: input.target.branchId }
  const head = await headScene(store, branch.head)

  const plan: RevertPlan = planRevert({
    branch,
    head,
    working: input.working,
    target: {
      commit: target, scene: reading.scene, branch: source,
      onBranch: await isInHistory(store, target.id, branch.head),
    },
    author: input.author,
    editors: input.editors,
    ...(input.message !== undefined && { message: input.message }),
  })
  return { branch, plan }
}

/**
 * 과거 시점이나 다른 브랜치의 커밋으로 되돌린다(VC-4). 자동 커밋과 새 커밋은 한 번에 붙으므로 절반만 된 상태가 없다.
 * 같은 requestId로 다시 부르면 처음 결과를 돌려준다.
 */
export async function revertBranch(store: HistoryStore, input: RevertBranchInput): Promise<RevertBranchResult> {
  const recalled = await store.recall(input.requestId)
  if (recalled) {
    const last = recalled.commits.at(-1)!
    const reading = readStoredScene(await store.readScene(last.id))
    if (reading.status !== 'ok') throw new HistoryError('INVALID', '되돌린 장면을 읽을 수 없습니다')
    const type = last.kind === 'replace' ? 'replace' : 'revert'
    return { status: 'done', type, branch: recalled.branch, commits: recalled.commits, scene: reading.scene }
  }
  const { branch, plan } = await previewRevert(store, input)
  if (plan.type === 'unchanged') return { status: 'unchanged', branch }
  const result = await store.append({
    branchId: branch.id, expectedHead: branch.head, commits: plan.commits, requestId: input.requestId,
  })
  return { status: 'done', type: plan.type, branch: result.branch, commits: result.commits, scene: plan.scene }
}
