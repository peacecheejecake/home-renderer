import {
  HistoryError, MAIN_BRANCH, describeRevertPlan, incomingAuthors, isInHistory, mergeBaseScene, messageProblem, planCommit,
  planMergeCommit, planRevert, readStoredScene, sameScene, shortId,
  type AppendResult, type Author, type Branch, type Commit, type CommitPage, type MergeCheck, type MergeChoice, type MergeConflict,
  type MergeNote, type RevertInput, type RevertPlan,
} from '@home-renderer/history/core'
import { MAX_BATCH_CHANGES, findStoredSceneGrowth, type Change, type Kind, type Scene, type SceneDiffEntry } from '@home-renderer/scene-core'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/sqlite.ts'
import type { ImageReferences } from '../images/service.ts'
import { blankServerScene, type FirstScene, type RoomManager } from '../rooms/manager.ts'
import { RoomClosedError, scanCost, type Room, type RoomView } from '../rooms/room.ts'
import type { MergeComputed } from './merge-compute.ts'
import { MergeRunnerError, inProcessMergeRunner, type MergeRunner } from './merge-runner.ts'
import { createHistoryStores, type HistoryStores, type SpaceHistoryStore } from './store.ts'

/** 되돌리기·브랜치 삭제를 예고한 뒤 기다리는 시간 기본값(ms). 계획 1장 8번: 예고를 보내고 짧게 기다린 뒤 실행한다. */
export const HISTORY_NOTICE_MS = 3000

export type HistoryLog = (event: string, detail?: Record<string, unknown>) => void

export interface HistoryServiceOptions {
  /** 서버 저장소의 DB. 이력 표(0030-history)와 실시간 방의 표가 같은 DB에 있어야 한 트랜잭션으로 묶인다. */
  db: DatabaseSync
  rooms: RoomManager
  stores?: HistoryStores
  now?: () => number
  createId?: () => string
  /** 접속자가 있을 때 되돌리기·브랜치 삭제 예고 뒤 기다리는 시간. 기본 HISTORY_NOTICE_MS */
  noticeMs?: number
  log?: HistoryLog
  /**
   * 병합 계산을 맡는 곳(M5-6 기준 7). 서버(main.ts)는 작업자 스레드 묶음(MergeWorkers)을 넘긴다.
   * 기본은 같은 스레드 계산(inProcessMergeRunner)이며 시험용이다.
   */
  merges?: MergeRunner
}

export type CommitResult =
  | { status: 'created'; commit: Commit; branch: Branch; seq: number; epoch: number }
  /** 마지막 커밋과 같아 만들지 않았다 */
  | { status: 'unchanged'; branch: Branch; seq: number; epoch: number }
  /** 같은 requestId로 이미 만들었다(응답을 잃고 다시 보낸 요청). seq, epoch는 알 수 없다 */
  | { status: 'created'; commit: Commit; branch: Branch; recalled: true }

export interface RevertTarget {
  commitId: string
  /** 그 커밋을 고른 브랜치. 지금 브랜치의 이력에 없으면 그 커밋으로 통째로 바꾼다(replace) */
  branchId: string
}

export interface RevertPreview {
  /** 확인할 때 본 브랜치. 되돌리기 요청의 expectedHead에 head를 넣는다 */
  branch: Branch
  type: RevertPlan['type']
  autoCommit: boolean
  /** 확인 창 문구(describeRevertPlan) */
  lines: string[]
  seq: number
  epoch: number
}

export type RevertResult =
  | { status: 'unchanged'; branch: Branch }
  | {
    status: 'done'
    type: 'revert' | 'replace'
    branch: Branch
    /** 자동 커밋이 있으면 첫 항목 */
    commits: Commit[]
    /** 자동 커밋에서 만든 브랜치. 이전 세대의 대기 변경을 옮길 곳(Reset.autoCommitBranch와 같다) */
    autoCommitBranch?: string
    /** 바뀐 작업본의 세대. 다시 보낸 요청이면 없다 */
    epoch?: number
  }

/** 병합할 것. commitId가 없으면 그 브랜치의 마지막 커밋이다. */
export interface MergeSource {
  branchId: string
  commitId?: string
}

/** 병합 미리보기(계획 2.4의 1, M5-4·M5-8 화면이 쓴다). JSON으로 그대로 보낸다. */
export type MergePreview =
  /** 보내는 커밋이 이미 받는 브랜치의 이력에 있다 */
  | { status: 'merged'; branch: Branch; sourceHead: string }
  /** 공통 조상이 없다. 병합할 수 없다 */
  | { status: 'unrelated'; branch: Branch; sourceHead: string }
  | MergePreviewReady

export interface MergePreviewReady {
  status: 'ready'
  /** 받는 브랜치. 적용할 때 head를 expectedHead로 보낸다 */
  branch: Branch
  source: Pick<Branch, 'id' | 'name'>
  /** 병합할 커밋. 적용할 때 그대로 보낸다 */
  sourceHead: string
  /** 가장 가까운 공통 조상 후보(최근 순). 둘 이상이면 가상 조상으로 합쳤다(virtualBase) */
  bases: string[]
  virtualBase: boolean
  /** 충돌(키 순서). 지정은 history의 makeChoice·chooseAll·fillChoices·defaultChoices로 만든다 */
  conflicts: MergeConflict[]
  notes: MergeNote[]
  /** 넘긴 지정 중 그사이 항목이나 값이 바뀌어 다시 물어야 하는 충돌의 키 */
  stale: string[]
  /** 지정이 없는 충돌의 키(삭제 충돌 포함). 적용하려면 stale과 missing이 모두 비어야 한다 */
  missing: string[]
  /** 지정(삭제 충돌의 빈 지정은 기본 살리기)으로 만든 결과. 고르지 않은 필드·기하 충돌이 남았으면 null(사용자 결정 D) */
  outcome: null | {
    /** 받는 쪽 작업본에서 결과로 바뀌는 요소. 충돌 항목을 빼면 "자동으로 정한 것"이다. 검사를 못 했으면 빈 배열 */
    diff: SceneDiffEntry[]
    removedWithParent: { kind: Kind; id: string }[]
    dropped: { kind: Kind; id: string }[]
    /** 새 구조 문제와 확인할 것(VC-7). 시간 한도 안에 검사하지 못했으면 null */
    check: MergeCheck | null
    /**
     * 묶음 하나로 확정하기에 너무 커서 작업본을 통째로 바꾼다(세대가 오른다). 이때만 다른 사람의 아직 확정되지 않은 편집이
     * '보낼 수 없음'이 될 수 있다(계획 2.4 크기)
     */
    replace: boolean
  }
  /** 보내는 브랜치의 커밋하지 않은 편집이 닿은 요소 수. 병합에 들지 않는다. 브랜치의 마지막 커밋을 병합하는 게 아니면 null */
  sourceUncommitted: number | null
  /** 미리보기를 계산한 받는 쪽 작업본의 번호 */
  seq: number
  epoch: number
  /**
   * 병합 화면(M5-8)이 그리는 장면. ours는 seq 번호의 받는 쪽 작업본, theirs는 보내는 커밋의 장면, result는 지정으로 만든 결과
   * (outcome이 null이면 null)다. 다른 브랜치의 작업본은 화면이 따로 읽을 길이 없고, 이름 찾기와 2D 강조에 셋이 모두 필요하다.
   */
  scenes: { ours: Scene; theirs: Scene; result: Scene | null }
}

export type MergeResult =
  /** 이미 병합되어 있어 아무것도 하지 않았다 */
  | { status: 'merged'; branch: Branch }
  | {
    status: 'done'
    branch: Branch
    commit: Commit
    /** 작업본을 통째로 바꿨는지(세대 증가). 다시 보낸 요청이면 없다 */
    replaced?: boolean
    /** 병합 커밋의 장면이 된 작업본의 번호와 세대. 다시 보낸 요청이면 없다 */
    seq?: number
    epoch?: number
    /** 같은 requestId로 이미 만든 병합(응답을 잃고 다시 보낸 요청) */
    recalled?: true
  }
  /**
   * 다시 확인해야 한다(경로는 409). head: 확인한 뒤 받는 브랜치에 커밋·되돌리기·병합이 있었다.
   * choices: 고른 충돌의 값이 그사이 바뀌었거나, 새 충돌이 생겼거나, 고르지 않은 충돌이 남았다(사용자 결정 D).
   */
  | { status: 'conflict'; reason: 'head' | 'choices'; preview: MergePreview }

interface PreparedMerge {
  branch: Branch
  source: Pick<Branch, 'id' | 'name'>
  sourceHead: string
  /** 보내는 브랜치의 마지막 커밋을 병합하는지 */
  atSourceHead: boolean
  bases: string[]
  virtualBase: boolean
  base: Scene
  theirs: Scene
}

/** 방의 차례 안에서 다시 계산했더니 지정이 맞지 않았다. 차례 밖에서 새 미리보기를 만든다. */
class NeedsChoice extends Error {}
/** 묶음 하나로 확정하기에 너무 크다. 교체 경로로 다시 한다. */
class NeedsReplace extends Error {}

interface PreparedRevert {
  commit: Commit
  scene: Scene
  source: Pick<Branch, 'id' | 'name'>
  onBranch: boolean
  head: Scene | null | undefined
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 같은 열쇠의 일을 하나씩 한다(브랜치마다 커밋·되돌리기·삭제). */
class KeyedLock {
  readonly #tails = new Map<string, Promise<unknown>>()

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const result = (this.#tails.get(key) ?? Promise.resolve()).then(fn, fn)
    const tail = result.catch(() => {})
    this.#tails.set(key, tail)
    void tail.then(() => {
      if (this.#tails.get(key) === tail) this.#tails.delete(key)
    })
    return result
  }
}

/** 커밋의 장면을 지금 스키마로 읽는다. 없으면 NOT_FOUND, 더 새 버전이거나 깨졌으면 INVALID */
function sceneOf(store: SpaceHistoryStore, commitId: string): Scene {
  const raw = store.sceneNow(commitId)
  if (raw === undefined) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
  const reading = readStoredScene(raw)
  if (reading.status === 'newer') throw new HistoryError('INVALID', '더 새로운 버전의 앱이 만든 커밋입니다')
  if (reading.status === 'broken') throw new HistoryError('INVALID', `커밋의 장면을 읽을 수 없습니다: ${reading.reason}`)
  return reading.scene
}

/** 마지막 커밋의 장면(비교용). 커밋이 없으면 null, 읽을 수 없으면 undefined(늘 바뀐 것으로 본다) */
function headSceneOf(store: SpaceHistoryStore, head: string | null): Scene | null | undefined {
  if (head === null) return null
  const reading = readStoredScene(store.sceneNow(head))
  return reading.status === 'ok' ? reading.scene : undefined
}

/**
 * 이력이 있는 서버의 firstScene(RoomManager). 작업본이 없는 브랜치를 열 때 그 브랜치의 마지막 커밋으로 만든다.
 * 커밋이 없는 main은 blank(), 이력에 없는 브랜치는 null(BRANCH_GONE)이다.
 * 브랜치를 만든 뒤 작업본을 넣기 전에 서버가 멈췄거나, 작업본을 지웠다가 다시 열 때도 이것으로 이어 간다.
 */
export function historyFirstScene(stores: HistoryStores, blank: () => Scene = blankServerScene): FirstScene {
  return (spaceId, branchId) => {
    const store = stores.forSpace(spaceId)
    const branch = store.branchNow(branchId)
    if (!branch) return null
    if (branch.head === null) return branchId === MAIN_BRANCH ? blank() : null
    const reading = readStoredScene(store.sceneNow(branch.head))
    return reading.status === 'ok' ? reading.scene : null
  }
}

/**
 * 서버 이력(M3-10, VC-1~4). 커밋, 브랜치, 되돌리기를 실시간 방과 묶는다.
 * - 커밋은 방의 차례 안에서 그 번호의 장면을 그대로 저장한다(기준 1). 다른 편집은 그동안 기다린다.
 * - 되돌리기는 예고 → (기다림) → 방의 차례 안에서 자동 커밋, 새 커밋, 작업본 교체를 한 트랜잭션으로 한다(기준 4).
 * - 한 브랜치의 커밋·되돌리기·삭제는 하나씩 한다. 되돌리기는 확인할 때 본 마지막 커밋(expectedHead)이 그대로일 때만
 *   하므로, 두 번째 사람은 CONFLICT를 받고 바뀐 상태로 다시 확인한다(기준 5).
 */
export class HistoryService {
  readonly stores: HistoryStores
  readonly rooms: RoomManager
  readonly noticeMs: number
  readonly #db: DatabaseSync
  readonly #log: HistoryLog
  readonly #lock = new KeyedLock()
  readonly #merges: MergeRunner

  constructor(options: HistoryServiceOptions) {
    this.#merges = options.merges ?? inProcessMergeRunner()
    this.#db = options.db
    this.rooms = options.rooms
    this.stores = options.stores ?? createHistoryStores(options.db, {
      ...(options.now && { now: options.now }), ...(options.createId && { createId: options.createId }),
    })
    this.noticeMs = options.noticeMs ?? HISTORY_NOTICE_MS
    this.#log = options.log ?? (() => {})
  }

  /** 이미지 정리에 넘기는 커밋의 이미지(M3-6 기준 5). RoomManager.imageReferences와 combineReferences로 합친다. */
  readonly imageReferences: ImageReferences = {
    space: async (spaceId) => this.stores.forSpace(spaceId).imageIds(),
  }

  /** 병합 작업자를 끝낸다(서버 종료). */
  close(): Promise<void> {
    return this.#merges.close()
  }

  /** 브랜치 목록. main이 맨 앞이다. */
  listBranches(spaceId: string): Promise<Branch[]> {
    return this.stores.forSpace(spaceId).listBranches()
  }

  listCommits(spaceId: string, from: string, limit: number): Promise<CommitPage> {
    return this.stores.forSpace(spaceId).listCommits(from, limit)
  }

  /** 커밋과 저장된 장면 원본. 옛 스키마의 장면은 읽는 쪽(openCommit, readStoredScene)이 바꾼다. */
  async getCommit(spaceId: string, commitId: string): Promise<{ commit: Commit; scene: unknown } | undefined> {
    const store = this.stores.forSpace(spaceId)
    const commit = await store.getCommit(commitId)
    return commit && { commit, scene: store.sceneNow(commitId) }
  }

  /**
   * 커밋에서 브랜치를 만들고 그 커밋의 장면으로 작업본을 넣는다(VC-3). 전환은 클라이언트가 그 브랜치의 실시간 경로에 붙는 것이다.
   * 같은 requestId로 다시 부르면 처음 브랜치를 돌려준다.
   */
  async createBranch(spaceId: string, input: { name: string; from: string; requestId: string }, author: Author): Promise<Branch> {
    const store = this.stores.forSpace(spaceId)
    const scene = sceneOf(store, input.from)
    const branch = await store.createBranch({ name: input.name, from: input.from, createdBy: author, requestId: input.requestId })
    await this.rooms.createWorkingCopy(spaceId, branch.id, scene)
    return branch
  }

  /**
   * 브랜치를 지운다. 커밋은 남는다. main은 INVALID.
   * 접속자가 있으면 예고하고 기다린 뒤 지우고, 그 방의 연결을 closed(BRANCH_GONE)로 닫는다(기준 6). 예고한 접속자 수를 돌려준다.
   */
  deleteBranch(spaceId: string, branchId: string): Promise<{ notified: number }> {
    if (branchId === MAIN_BRANCH) return Promise.reject(new HistoryError('INVALID', 'main은 지울 수 없습니다'))
    return this.#lock.run(lockKey(spaceId, branchId), async () => {
      const store = this.stores.forSpace(spaceId)
      if (!store.branchNow(branchId)) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
      const room = await this.rooms.existing(spaceId, branchId)
      const notified = room?.peerCount ?? 0
      if (room && notified > 0 && this.noticeMs > 0) {
        room.notifyUpcoming('branchGone', this.noticeMs)
        await sleep(this.noticeMs)
      }
      // 이력 행과 작업본을 한 트랜잭션으로 지운다. 열린 방의 다음 확정은 작업본이 없어 실패하고, 다시 열면 BRANCH_GONE이다.
      transaction(this.#db, () => store.tx.deleteBranchAndWorkingCopy(branchId))
      await this.rooms.closeBranch(spaceId, branchId, 'BRANCH_GONE')
      this.#log('history.branch.deleted', { spaceId, branchId, notified })
      return { notified }
    })
  }

  /**
   * 작업본을 커밋한다(VC-1). 방의 차례 안에서 그 번호(seq)의 장면을 그대로 저장한다.
   * 커밋하는 사람의 확정되지 않은 편집은 클라이언트가 먼저 보내고 확정을 받은 뒤 부른다(계획 2.4).
   * 바뀐 것이 없으면 만들지 않는다. 같은 requestId로 다시 부르면 처음 결과를 돌려준다(기준 2).
   */
  async commit(spaceId: string, branchId: string, input: { message: string; requestId: string; author: Author }): Promise<CommitResult> {
    const store = this.stores.forSpace(spaceId)
    const recalled = await store.recall(input.requestId)
    if (recalled) return { status: 'created', commit: recalled.commits[0]!, branch: recalled.branch, recalled: true }
    return this.#lock.run(lockKey(spaceId, branchId), async () => {
      // 같은 요청이 동시에 두 번 오면 뒤의 것은 잠금을 기다린 뒤 여기서 처음 결과를 받는다(공동 작성자 기록을 다시 비우지 않게).
      const earlier = await store.recall(input.requestId)
      if (earlier) return { status: 'created', commit: earlier.commits[0]!, branch: earlier.branch, recalled: true } satisfies CommitResult
      const branch = store.branchNow(branchId)
      if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
      // 마지막 커밋은 이 잠금 안에서만 바뀌므로 방의 차례 밖에서 읽어 방을 오래 붙잡지 않는다.
      const head = headSceneOf(store, branch.head)
      return this.#withRoom(spaceId, branchId, (room) => room.exclusive((view): CommitResult => {
        const editors = store.editorsNow(branchId)
        const planned = planCommit(head, view.scene, { author: input.author, editors, message: input.message })
        if (!planned) return { status: 'unchanged', branch, seq: view.seq, epoch: view.epoch }
        const result = transaction(this.#db, () => {
          const appended = store.tx.append({ branchId, expectedHead: branch.head, commits: [planned], requestId: input.requestId })
          store.tx.clearEditors(branchId)
          return appended
        })
        return { status: 'created', commit: result.commits[0]!, branch: result.branch, seq: view.seq, epoch: view.epoch }
      }))
    })
  }

  /** 되돌리기 확인 창의 내용. 실제로 되돌릴 때는 revert에 branch.head를 expectedHead로 넘긴다. */
  async previewRevert(spaceId: string, branchId: string, input: { target: RevertTarget; author: Author; message?: string }): Promise<RevertPreview> {
    const store = this.stores.forSpace(spaceId)
    const branch = store.branchNow(branchId)
    if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
    const prepared = await this.#prepareRevert(store, branch, input.target)
    return this.#withRoom(spaceId, branchId, (room) => room.exclusive((view) => {
      const plan = planRevert(this.#revertInput(store, branch, prepared, view.scene, input))
      return {
        branch, type: plan.type, autoCommit: plan.type !== 'unchanged' && plan.autoCommit,
        lines: describeRevertPlan(plan, branch.name), seq: view.seq, epoch: view.epoch,
      }
    }))
  }

  /**
   * 과거 커밋이나 다른 브랜치의 커밋으로 작업본을 바꾼다(VC-4). 다른 브랜치의 커밋이면 섞지 않고 통째로 바꾸며,
   * 이전 상태는 자동 커밋으로 남는다(계획 1장 2번, 사용자 확정).
   * 순서: 예고 → 기다림 → [방의 차례 안, 한 트랜잭션] 자동 커밋, 새 커밋, 자동 커밋 브랜치, 작업본 교체(세대 증가) → reset 알림.
   * expectedHead가 지금 마지막 커밋과 다르면 CONFLICT(다시 확인받는다). 같은 requestId로 다시 부르면 처음 결과를 돌려준다.
   */
  async revert(spaceId: string, branchId: string, input: {
    target: RevertTarget; expectedHead: string | null; author: Author; message?: string; requestId: string
  }): Promise<RevertResult> {
    const store = this.stores.forSpace(spaceId)
    const recalled = await store.recall(input.requestId)
    if (recalled) return this.#recalledRevert(store, input.requestId, recalled.branch, recalled.commits)
    return this.#lock.run(lockKey(spaceId, branchId), async () => {
      const earlier = await store.recall(input.requestId)
      if (earlier) return this.#recalledRevert(store, input.requestId, earlier.branch, earlier.commits)
      const branch = store.branchNow(branchId)
      if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
      if (branch.head !== input.expectedHead) throw new HistoryError('CONFLICT', '확인한 뒤 다른 커밋이나 되돌리기가 있었습니다')
      const prepared = await this.#prepareRevert(store, branch, input.target)
      return this.#withRoom(spaceId, branchId, async (room) => {
        // 이미 같은 내용이면 예고 없이 끝낸다. 기다리는 사이 바뀌면 아래에서 다시 계산한다.
        if (room.peerCount > 0 && this.noticeMs > 0 && !sameScene(room.view.scene, prepared.scene)) {
          room.notifyUpcoming('reset', this.noticeMs, 'revert')
          await sleep(this.noticeMs)
        }
        return room.replace('revert', (view) => {
          const current = store.branchNow(branchId)
          if (!current || current.head !== branch.head) throw new HistoryError('CONFLICT', '확인한 뒤 다른 커밋이 있었습니다')
          const plan = planRevert(this.#revertInput(store, branch, prepared, view.scene, input))
          if (plan.type === 'unchanged') return { skip: { status: 'unchanged', branch } satisfies RevertResult as RevertResult }
          return {
            scene: plan.scene,
            write: () => {
              const appended = store.tx.append({ branchId, expectedHead: branch.head, commits: plan.commits, requestId: input.requestId })
              store.tx.clearEditors(branchId)
              let autoCommitBranch: string | undefined
              if (plan.autoCommit) {
                const auto = appended.commits[0]!
                autoCommitBranch = store.tx.createAutoBranch({
                  name: `되돌리기 전 ${shortId(auto.id)}`, from: auto.id, createdBy: input.author,
                }, input.requestId).id
              }
              const result: RevertResult = {
                status: 'done', type: plan.type, branch: appended.branch, commits: appended.commits, epoch: view.epoch + 1,
                ...(autoCommitBranch !== undefined && { autoCommitBranch }),
              }
              return { result, ...(autoCommitBranch !== undefined && { autoCommitBranch }) }
            },
          }
        })
      })
    })
  }

  async #prepareRevert(store: SpaceHistoryStore, branch: Branch, target: RevertTarget): Promise<PreparedRevert> {
    const commit = await store.getCommit(target.commitId)
    if (!commit) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
    const scene = sceneOf(store, commit.id)
    // 브랜치가 지워졌어도 커밋은 남으므로 이름 대신 id를 쓴다.
    const source = store.branchNow(target.branchId) ?? { id: target.branchId, name: target.branchId }
    const onBranch = await isInHistory(store, commit.id, branch.head)
    return { commit, scene, source, onBranch, head: headSceneOf(store, branch.head) }
  }

  #revertInput(
    store: SpaceHistoryStore, branch: Branch, prepared: PreparedRevert, working: Scene,
    input: { author: Author; message?: string },
  ): RevertInput {
    return {
      branch, head: prepared.head, working,
      target: { commit: prepared.commit, scene: prepared.scene, branch: prepared.source, onBranch: prepared.onBranch },
      author: input.author, editors: store.editorsNow(branch.id),
      ...(input.message !== undefined && { message: input.message }),
    }
  }

  #recalledRevert(store: SpaceHistoryStore, requestId: string, branch: Branch, commits: Commit[]): RevertResult {
    const last = commits.at(-1)!
    const type = last.kind === 'replace' ? 'replace' : 'revert'
    const autoCommitBranch = store.autoBranchOf(requestId)
    return { status: 'done', type, branch, commits, ...(autoCommitBranch !== undefined && { autoCommitBranch }) }
  }

  /**
   * 병합 미리보기(계획 2.4의 1). 받는 쪽 작업본은 방의 차례 안에서 그때 장면만 가져오고, 계산은 차례 밖에서 작업자에게 맡긴다.
   * 검사(validateScene 세 번)가 시간 한도를 넘으면 검사 없이(check: null) 돌려준다.
   */
  async previewMerge(spaceId: string, branchId: string, input: { source: MergeSource; choices?: readonly MergeChoice[] }): Promise<MergePreview> {
    const store = this.stores.forSpace(spaceId)
    const branch = store.branchNow(branchId)
    if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
    const prepared = await this.#prepareMerge(store, branch, input.source)
    if ('status' in prepared) return prepared
    return this.#previewPrepared(spaceId, prepared, input.choices ?? [])
  }

  async #previewPrepared(spaceId: string, prepared: PreparedMerge, choices: readonly MergeChoice[]): Promise<MergePreviewReady> {
    const sourceWorking = prepared.atSourceHead ? await this.#workingScene(spaceId, prepared.source.id) : undefined
    const view = await this.#withRoom(spaceId, prepared.branch.id, (room) => room.exclusive((v) => v))
    const computed = await this.#merges.compute({
      base: prepared.base, ours: view.scene, theirs: prepared.theirs, choices, ...(sourceWorking && { sourceWorking }),
    }, 'preview')
    let outcome: MergePreviewReady['outcome'] = null
    if (computed.outcome) {
      let checked: Awaited<ReturnType<MergeRunner['check']>> | null = null
      try {
        checked = await this.#merges.check({ ours: view.scene, theirs: prepared.theirs, result: computed.outcome.scene })
      } catch (error) {
        if (!(error instanceof MergeRunnerError) || error.code !== 'TIMEOUT') throw error
        this.#log('history.merge.checkTimeout', { spaceId, branchId: prepared.branch.id })
      }
      outcome = {
        diff: checked?.diff ?? [],
        removedWithParent: computed.outcome.removedWithParent,
        dropped: computed.outcome.dropped,
        check: checked?.check ?? null,
        replace: this.#needsReplace(view.scene, computed.outcome.changes),
      }
    }
    return {
      status: 'ready', branch: prepared.branch, source: prepared.source, sourceHead: prepared.sourceHead,
      bases: prepared.bases, virtualBase: prepared.virtualBase,
      conflicts: computed.conflicts, notes: computed.notes, stale: computed.stale, missing: computed.missing,
      outcome, sourceUncommitted: computed.sourceUncommitted, seq: view.seq, epoch: view.epoch,
      scenes: { ours: view.scene, theirs: prepared.theirs, result: computed.outcome?.scene ?? null },
    }
  }

  /**
   * 병합한다(계획 2.4의 2, VC-6). 브랜치별 잠금 안에서 받는 브랜치의 방의 차례에 들어가 지금 작업본으로 다시 계산하고,
   * 지정이 모두 맞으면 결과와 지금 작업본의 차이를 서버 묶음 하나로 확정한다. 같은 트랜잭션에서 그 번호의 장면을 병합 커밋으로
   * 붙이고 편집자 기록을 비운다. 세대가 그대로라 다른 사람의 대기 변경은 그 뒤에 순서대로 처리된다.
   * 묶음이 한도(변경 수, 계산량)를 넘으면 예고 뒤 작업본을 통째로 바꾸는 교체 경로로 한다(세대 증가).
   * 확인한 뒤 받는 브랜치의 마지막 커밋이 바뀌었거나(head) 지정이 지금 계산과 맞지 않으면(choices) 새 미리보기와 함께 conflict다.
   * 같은 requestId로 다시 부르면 처음 결과를 돌려준다.
   */
  async merge(spaceId: string, branchId: string, input: {
    source: { branchId: string }; sourceHead: string; expectedHead: string | null; choices: readonly MergeChoice[]
    message?: string; requestId: string; author: Author
  }): Promise<MergeResult> {
    const store = this.stores.forSpace(spaceId)
    const given = input.message?.trim()
    if (given) {
      const problem = messageProblem(given)
      if (problem) throw new HistoryError('INVALID', problem)
    }
    const recalled = await store.recall(input.requestId)
    if (recalled) return recalledMerge(recalled)
    return this.#lock.run(lockKey(spaceId, branchId), async (): Promise<MergeResult> => {
      const earlier = await store.recall(input.requestId)
      if (earlier) return recalledMerge(earlier)
      const branch = store.branchNow(branchId)
      if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
      const source = { branchId: input.source.branchId, commitId: input.sourceHead }
      if (branch.head !== input.expectedHead) {
        return { status: 'conflict', reason: 'head', preview: await this.previewMerge(spaceId, branchId, { source, choices: input.choices }) }
      }
      const prepared = await this.#prepareMerge(store, branch, source)
      if ('status' in prepared) {
        if (prepared.status === 'merged') return { status: 'merged', branch }
        throw new HistoryError('INVALID', '공통 조상이 없어 병합할 수 없습니다')
      }
      const incoming = await incomingAuthors(store, prepared.sourceHead, branch.head)
      // 방의 차례 안, 확정과 같은 트랜잭션에서 부른다. 편집자는 그때 읽는다(이 확정으로 병합한 사람이 더해지지만 작성자라 빠진다).
      const write = (view: RoomView, replaced: boolean): MergeResult => {
        const commit = planMergeCommit({
          author: input.author, editors: store.editorsNow(branchId), incoming, target: branch, source: prepared.source,
          sourceHead: prepared.sourceHead, scene: view.scene, ...(given && { message: given }),
        })
        const appended: AppendResult = store.tx.append({ branchId, expectedHead: branch.head, commits: [commit], requestId: input.requestId })
        store.tx.clearEditors(branchId)
        return { status: 'done', branch: appended.branch, commit: appended.commits[0]!, replaced, seq: view.seq, epoch: view.epoch }
      }
      const resolved = (computed: MergeComputed) => {
        if (computed.stale.length > 0 || computed.missing.length > 0 || !computed.outcome) throw new NeedsChoice()
        return computed.outcome
      }
      // 방의 차례 안에서 기다리는 계산이라 미리보기 검사와 다른 줄(room)에서 한다(MergeLane).
      const compute = (ours: Scene) => this.#merges.compute({ base: prepared.base, ours, theirs: prepared.theirs, choices: input.choices }, 'room')
      const choose = async (): Promise<MergeResult> =>
        ({ status: 'conflict', reason: 'choices', preview: await this.#previewPrepared(spaceId, prepared, input.choices) })
      try {
        const result = await this.#withRoom(spaceId, branchId, (room) => room.serverSubmit<MergeResult>({
          userId: input.author.userId, clientId: 'server:merge', actor: { type: 'user' },
          label: `병합: ${prepared.source.name}`,
          build: async (scene) => {
            const outcome = resolved(await compute(scene))
            if (this.#needsReplace(scene, outcome.changes)) throw new NeedsReplace()
            return outcome.changes
          },
          within: (after) => write(after, false),
        }))
        if (!result.ok) throw new HistoryError('INVALID', `병합 결과를 작업본에 넣을 수 없습니다: ${result.rejection.reason}`)
        this.#log('history.merge', { spaceId, branchId, replaced: false })
        return result.written!
      } catch (error) {
        if (error instanceof NeedsChoice) return choose()
        if (!(error instanceof NeedsReplace)) throw error
      }
      // 교체 경로: 되돌리기처럼 예고하고 기다린 뒤, 방의 차례 안에서 다시 계산해 작업본 교체와 병합 커밋을 한 트랜잭션으로 한다.
      // 기다리는 사이 지정이 맞지 않게 되면 바꾸지 않고 409로 끝난다. 탭에는 reset 없이 예고만 남는데, 되돌리기가 기다린 뒤
      // 바뀐 것이 없어 건너뛸 때와 같다(예고는 "곧 바뀔 수 있음"이고 탭은 시간이 지나면 예고를 지운다).
      // 처음 판정과 달리 이번 계산이 한도 안이어도 그대로 교체한다(예고를 이미 보냈으므로).

      try {
        const result = await this.#withRoom(spaceId, branchId, async (room) => {
          if (room.peerCount > 0 && this.noticeMs > 0) {
            room.notifyUpcoming('reset', this.noticeMs, 'merge')
            await sleep(this.noticeMs)
          }
          return room.replace('merge', async (view) => {
            const outcome = resolved(await compute(view.scene))
            const growth = findStoredSceneGrowth(view.scene, outcome.scene)
            if (growth) throw new HistoryError('INVALID', `병합하면 집이 저장 한도(${growth.limit} ${growth.max})를 넘습니다`)
            return {
              scene: outcome.scene,
              write: () => ({ result: write({ scene: outcome.scene, seq: view.seq, epoch: view.epoch + 1 }, true) }),
            }
          })
        })
        this.#log('history.merge', { spaceId, branchId, replaced: true })
        return result
      } catch (error) {
        if (error instanceof NeedsChoice) return choose()
        throw error
      }
    })
  }

  /** 병합 결과를 서버 묶음 하나로 확정하기에 너무 큰지(방의 묶음 한도와 같은 기준, 계획 2.4 크기) */
  #needsReplace(scene: Scene, changes: Change[]): boolean {
    return changes.length > MAX_BATCH_CHANGES || scanCost(scene, changes) > this.rooms.limits.maxScanCost
  }

  /**
   * 병합 전 확인과 준비(history previewMerge의 앞부분과 같다). 보내는 커밋이 받는 쪽 이력에 있으면 merged,
   * 공통 조상이 없으면 unrelated다. 받는 브랜치에 커밋이 없으면 INVALID.
   */
  async #prepareMerge(store: SpaceHistoryStore, branch: Branch, input: MergeSource): Promise<PreparedMerge | Exclude<MergePreview, MergePreviewReady>> {
    const sourceBranch = store.branchNow(input.branchId)
    // 병합 커밋의 출처(source)와 기본 메시지가 그 브랜치를 가리키므로, 보내는 브랜치가 있어야 하고 커밋은 그 브랜치의 이력에 있어야 한다.
    if (!sourceBranch) throw new HistoryError('NOT_FOUND', '보내는 브랜치가 없습니다')
    const sourceHead = input.commitId ?? sourceBranch.head
    if (sourceHead === null) throw new HistoryError('INVALID', '병합할 커밋이 없습니다')
    if (!await store.getCommit(sourceHead)) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
    if (!await isInHistory(store, sourceHead, sourceBranch.head)) throw new HistoryError('INVALID', '보내는 브랜치의 커밋이 아닙니다')
    if (branch.head === null) throw new HistoryError('INVALID', '받는 브랜치에 커밋이 없습니다')
    if (await isInHistory(store, sourceHead, branch.head)) return { status: 'merged', branch, sourceHead }
    const bases = await store.mergeBases(branch.head, sourceHead)
    if (bases.length === 0) return { status: 'unrelated', branch, sourceHead }
    const base = await mergeBaseScene(store, bases)
    return {
      branch, sourceHead, bases: base.bases, virtualBase: base.virtual, base: base.scene, theirs: sceneOf(store, sourceHead),
      source: { id: sourceBranch.id, name: sourceBranch.name },
      atSourceHead: sourceBranch.head === sourceHead,
    }
  }

  /** 브랜치의 지금 작업본. 방이 열려 있으면 방의 장면, 아니면 저장된 작업본이다. 없으면 undefined */
  async #workingScene(spaceId: string, branchId: string): Promise<Scene | undefined> {
    const room = await this.rooms.existing(spaceId, branchId)
    if (room?.status === 'open') return room.view.scene
    return (await this.rooms.stores.forSpace(spaceId).load(branchId))?.scene
  }

  /** 방을 얻어 fn을 부른다. 그사이 방이 닫혔으면(빈 방 닫기, 저장 실패) 다시 연다. */
  async #withRoom<T>(spaceId: string, branchId: string, fn: (room: Room) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      // 예고를 기다리는 사이 공간이 휴지통에 들어가 방이 닫혔으면 다시 열지 않는다.
      if (!this.stores.forSpace(spaceId).spaceActive()) throw new HistoryError('NOT_FOUND', '공간이 없습니다')
      const room = await this.rooms.open(spaceId, branchId)
      if (!room) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
      try {
        return await fn(room)
      } catch (error) {
        if (error instanceof RoomClosedError && attempt < 3) continue
        throw error
      }
    }
  }
}

const lockKey = (spaceId: string, branchId: string) => `${spaceId}\n${branchId}`

/** 같은 requestId로 이미 만든 병합. 다른 요청(커밋, 되돌리기)에 쓴 requestId면 INVALID */
function recalledMerge(recalled: AppendResult): MergeResult {
  const commit = recalled.commits.at(-1)!
  if (commit.kind !== 'merge') throw new HistoryError('INVALID', '이미 다른 요청에 쓴 requestId입니다')
  return { status: 'done', branch: recalled.branch, commit, recalled: true }
}
