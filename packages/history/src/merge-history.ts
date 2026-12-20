import { emptyScene, type Scene } from '@home-renderer/scene-core'
import {
  HistoryError, messageProblem, normalizeCoAuthors, type Author, type Branch, type Commit, type HistoryStore, type NewCommit,
} from './model.ts'
import { checkMerge, reconcileChoices, type MergeCheck, type MergeChoice, type ReconciledChoices } from './merge-choices.ts'
import { mergeToBase, planMerge, type MergePlan, type MergeResolution } from './merge.ts'
import { isInHistory } from './operations.ts'
import { readStoredScene } from './scene.ts'

/** from에서 부모를 모두 따라 닿는 커밋(자신 포함) */
async function ancestors(store: Pick<HistoryStore, 'getCommit'>, from: string): Promise<Map<string, Commit>> {
  const seen = new Map<string, Commit>()
  const todo = [from]
  while (todo.length > 0) {
    const id = todo.pop()!
    if (seen.has(id)) continue
    const commit = await store.getCommit(id)
    if (!commit) continue
    seen.set(id, commit)
    todo.push(...commit.parents)
  }
  return seen
}

/**
 * HistoryStore.mergeBases의 기준 구현. getCommit으로 두 커밋의 조상을 걷는다. 로컬 저장소가 쓰고, 서버 저장소는 SQL 재귀
 * 질의로 같은 결과를 낸다(같은 계약 시험).
 */
export async function findMergeBases(store: Pick<HistoryStore, 'getCommit'>, a: string, b: string): Promise<string[]> {
  if (!await store.getCommit(a) || !await store.getCommit(b)) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
  const [x, y] = [await ancestors(store, a), await ancestors(store, b)]
  const common = [...x.values()].filter((c) => y.has(c.id))
  // 공통 조상의 조상은 모두 공통 조상이다. 공통 조상들의 부모에서 한 번만 걸어 가려진 것을 모은다.
  const shadowed = new Set<string>()
  const todo = common.flatMap((c) => c.parents)
  while (todo.length > 0) {
    const id = todo.pop()!
    if (shadowed.has(id)) continue
    shadowed.add(id)
    todo.push(...(x.get(id)?.parents ?? []))
  }
  return common.filter((c) => !shadowed.has(c.id))
    .sort((p, q) => q.createdAt - p.createdAt || (p.id < q.id ? 1 : p.id > q.id ? -1 : 0))
    .map((c) => c.id)
}

async function commitScene(store: Pick<HistoryStore, 'readScene'>, commitId: string): Promise<Scene> {
  const reading = readStoredScene(await store.readScene(commitId))
  if (reading.status === 'newer') throw new HistoryError('INVALID', '더 새로운 버전의 앱이 만든 커밋이라 병합할 수 없습니다')
  if (reading.status === 'broken') throw new HistoryError('INVALID', `커밋의 장면을 읽을 수 없습니다: ${reading.reason}`)
  return reading.scene
}

/** 가상 조상을 되풀이해 만드는 깊이의 한도. 넘으면 가장 최근 후보 하나를 쓴다. */
const VIRTUAL_DEPTH = 8

export interface MergeBaseScene {
  /** 가장 가까운 공통 조상 후보(최근 순) */
  bases: string[]
  /** 병합의 조상으로 쓸 장면 */
  scene: Scene
  /** 후보가 둘 이상이라 가상 조상을 만들었는지 */
  virtual: boolean
}

/**
 * 공통 조상 후보로 병합의 조상 장면을 만든다(M5-1a 결정). 후보가 하나면 그 커밋의 장면이다.
 * 둘 이상이면(엇갈린 병합) 후보끼리를 그 공통 조상으로 먼저 합친 가상 조상을 쓴다. 충돌은 조상 값으로 둔다.
 * 후보의 공통 조상이 또 여럿이면 같은 방법을 되풀이한다. 셋 이상은 첫 후보에 차례로 합치며, 그때의 조상은 첫 후보와
 * 그 후보의 공통 조상이다. 가상 조상은 저장하지 않는다.
 */
export async function mergeBaseScene(
  store: Pick<HistoryStore, 'readScene' | 'mergeBases'>, bases: readonly string[], depth = 0,
): Promise<MergeBaseScene> {
  if (bases.length === 0) throw new HistoryError('INVALID', '공통 조상이 없습니다')
  const first = await commitScene(store, bases[0]!)
  if (bases.length === 1 || depth >= VIRTUAL_DEPTH) return { bases: [...bases], scene: first, virtual: false }
  let scene = first
  for (const other of bases.slice(1)) {
    const deeper = await store.mergeBases(bases[0]!, other)
    // 후보끼리 공통 조상이 없을 수는 없다(둘 다 두 커밋의 공통 조상이므로). 있어도 빈 장면에서 합친다.
    const ancestor = deeper.length > 0 ? (await mergeBaseScene(store, deeper, depth + 1)).scene : emptyLike(first)
    scene = mergeToBase(ancestor, scene, await commitScene(store, other))
  }
  return { bases: [...bases], scene, virtual: true }
}

const emptyLike = (scene: Scene): Scene => ({ ...emptyScene(), schemaVersion: scene.schemaVersion })

export interface MergeInput {
  /** 받는 브랜치 */
  branchId: string
  /** 받는 브랜치의 지금 작업본(서버에서는 특정 번호의 장면) */
  working: Scene
  /** 보내는 브랜치. commitId를 주면 그 커밋을, 없으면 브랜치의 마지막 커밋을 병합한다 */
  source: { branchId: string; commitId?: string }
  /** 이전에 고른 충돌 지정. 다시 계산한 계획에 맞춰 본다 */
  choices?: readonly MergeChoice[]
}

export interface MergeOutcome {
  scene: Scene
  removedWithParent: { kind: string; id: string }[]
  dropped: { kind: string; id: string }[]
  check: MergeCheck
}

export type MergePreview =
  /** 보내는 커밋이 이미 받는 브랜치의 이력에 있다 */
  | { status: 'merged'; branch: Branch; sourceHead: string }
  /** 공통 조상이 없다(다른 집의 커밋 등). 병합하지 않는다 */
  | { status: 'unrelated'; branch: Branch; sourceHead: string }
  | {
    status: 'ready'
    branch: Branch
    source: Pick<Branch, 'id' | 'name'>
    sourceHead: string
    base: MergeBaseScene
    /** 보내는 쪽 마지막 커밋의 장면 */
    theirs: Scene
    plan: MergePlan
    /** 넘긴 지정을 이 계획에 맞춘 것 */
    reconciled: ReconciledChoices
    /** 지정으로 결과를 만들 수 있으면 그 결과와 병합 검사(VC-7). 고르지 않은 필드·기하 충돌이 남았으면 null */
    outcome: MergeOutcome | null
  }

async function branchOf(store: HistoryStore, id: string): Promise<Branch> {
  const branch = await store.getBranch(id)
  if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
  return branch
}

/**
 * 병합 미리보기(계획 2.4의 1). 공통 조상, 계획, 지정에 맞춘 결과와 검사를 계산만 한다.
 * 받는 브랜치에 커밋이 없으면 INVALID다(브랜치는 모두 커밋에서 시작하므로 정상 경로에서는 생기지 않는다).
 */
export async function previewMerge(store: HistoryStore, input: MergeInput): Promise<MergePreview> {
  const branch = await branchOf(store, input.branchId)
  const sourceBranch = await store.getBranch(input.source.branchId)
  const sourceHead = input.source.commitId ?? sourceBranch?.head ?? null
  if (sourceHead === null) throw new HistoryError(sourceBranch ? 'INVALID' : 'NOT_FOUND', '병합할 커밋이 없습니다')
  if (!await store.getCommit(sourceHead)) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
  if (branch.head === null) throw new HistoryError('INVALID', '받는 브랜치에 커밋이 없습니다')
  if (await isInHistory(store, sourceHead, branch.head)) return { status: 'merged', branch, sourceHead }
  const bases = await store.mergeBases(branch.head, sourceHead)
  if (bases.length === 0) return { status: 'unrelated', branch, sourceHead }
  const base = await mergeBaseScene(store, bases)
  const theirs = await commitScene(store, sourceHead)
  const plan = planMerge(base.scene, input.working, theirs)
  const reconciled = reconcileChoices(plan, input.choices ?? [])
  const resolution = plan.resolve(reconciled.choices)
  return {
    status: 'ready', branch, sourceHead, base, theirs, plan, reconciled,
    source: { id: input.source.branchId, name: sourceBranch?.name ?? input.source.branchId },
    outcome: resolution.status === 'ok' ? outcomeOf(resolution, input.working, theirs) : null,
  }
}

function outcomeOf(resolution: Extract<MergeResolution, { status: 'ok' }>, ours: Scene, theirs: Scene): MergeOutcome {
  return {
    scene: resolution.scene,
    removedWithParent: resolution.removedWithParent,
    dropped: resolution.dropped,
    check: checkMerge(ours, theirs, resolution.scene),
  }
}

/**
 * 보내는 쪽에서 들어오는 커밋(받는 쪽 이력에 없는 것)의 작성자와 공동 작성자. 최근 커밋부터다.
 * 병합 커밋의 공동 작성자에 더한다(계획 2.3).
 */
export async function incomingAuthors(store: Pick<HistoryStore, 'getCommit'>, sourceHead: string, targetHead: string | null): Promise<Author[]> {
  const known = targetHead === null ? new Map<string, Commit>() : await ancestors(store, targetHead)
  const incoming = [...(await ancestors(store, sourceHead)).values()].filter((c) => !known.has(c.id))
    .sort((p, q) => q.createdAt - p.createdAt || (p.id < q.id ? 1 : -1))
  return incoming.flatMap((c) => [c.author, ...c.coAuthors])
}

export interface MergeCommitRequest {
  /** 병합한 사람 */
  author: Author
  /** 지난 커밋 뒤 받는 쪽을 편집한 사람(VC-1 규칙) */
  editors: readonly Author[]
  /** 보내는 쪽에서 들어오는 커밋의 작성자·공동 작성자(incomingAuthors) */
  incoming: readonly Author[]
  target: Pick<Branch, 'name'>
  source: Pick<Branch, 'id' | 'name'>
  sourceHead: string
  /** 병합 결과(새 작업본) */
  scene: Scene
  /** 비우면 기본 문구 "<브랜치>을(를) <대상>에 병합" */
  message?: string
}

/** 병합 커밋을 만든다(계획 2.3). 결과가 받는 쪽과 같아도 만든다. 다음 병합이 "이미 병합됨"이 되게 하기 위해서다. */
export function planMergeCommit(request: MergeCommitRequest): NewCommit {
  const given = request.message?.trim()
  if (given) {
    const problem = messageProblem(given)
    if (problem) throw new HistoryError('INVALID', problem)
  }
  return {
    author: request.author,
    coAuthors: normalizeCoAuthors(request.author, [...request.editors, ...request.incoming]),
    message: given || `${request.source.name}을(를) ${request.target.name}에 병합`,
    kind: 'merge',
    mergeParent: request.sourceHead,
    source: { commitId: request.sourceHead, branchId: request.source.id },
    scene: request.scene,
  }
}

export interface MergeBranchInput extends MergeInput {
  author: Author
  editors: readonly Author[]
  message?: string
  requestId: string
}

export type MergeBranchResult =
  | { status: 'merged' | 'unrelated'; branch: Branch }
  /** 지정이 지금 계획과 맞지 않는다. 다시 고를 충돌(stale·missing)과 새 미리보기를 돌려준다(서버는 409) */
  | { status: 'choose'; preview: Extract<MergePreview, { status: 'ready' }> }
  | {
    status: 'done'
    branch: Branch
    commit: Commit
    /** 새 작업본. 부르는 쪽이 작업본을 이것으로 바꾸고 접속자에게 알린다 */
    scene: Scene
  }

/**
 * 병합 커밋을 붙인다. 지정이 지금 계획의 모든 충돌과 맞아야 한다(삭제 충돌도 지정이 있어야 한다. 화면은 기본값으로 채워 보낸다).
 * 같은 requestId로 다시 부르면 처음 결과를 돌려준다. 그사이 받는 브랜치에 커밋이 생겼으면 CONFLICT다.
 * 서버(M5-6)는 방의 차례와 트랜잭션 안에서 같은 계산(previewMerge, planMergeCommit)을 쓴다.
 */
export async function mergeBranch(store: HistoryStore, input: MergeBranchInput): Promise<MergeBranchResult> {
  const recalled = await store.recall(input.requestId)
  if (recalled) {
    const commit = recalled.commits.at(-1)!
    return { status: 'done', branch: recalled.branch, commit, scene: await commitScene(store, commit.id) }
  }
  const preview = await previewMerge(store, input)
  if (preview.status !== 'ready') return { status: preview.status, branch: preview.branch }
  if (!preview.reconciled.ok || !preview.outcome) return { status: 'choose', preview }
  const commit = planMergeCommit({
    author: input.author, editors: input.editors,
    incoming: await incomingAuthors(store, preview.sourceHead, preview.branch.head),
    target: preview.branch, source: preview.source, sourceHead: preview.sourceHead, scene: preview.outcome.scene,
    ...(input.message !== undefined && { message: input.message }),
  })
  const result = await store.append({
    branchId: preview.branch.id, expectedHead: preview.branch.head, commits: [commit], requestId: input.requestId,
  })
  return { status: 'done', branch: result.branch, commit: result.commits[0]!, scene: preview.outcome.scene }
}
