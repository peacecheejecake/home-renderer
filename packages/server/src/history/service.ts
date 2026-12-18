import {
  HistoryError, MAIN_BRANCH, describeRevertPlan, isInHistory, planCommit, planRevert, readStoredScene, sameScene, shortId,
  type Author, type Branch, type Commit, type CommitPage, type RevertInput, type RevertPlan,
} from '@home-renderer/history/core'
import type { Scene } from '@home-renderer/scene-core'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/sqlite.ts'
import type { ImageReferences } from '../images/service.ts'
import { blankServerScene, type FirstScene, type RoomManager } from '../rooms/manager.ts'
import { RoomClosedError, type Room } from '../rooms/room.ts'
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

  constructor(options: HistoryServiceOptions) {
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
          room.notifyUpcoming('reset', this.noticeMs)
          await sleep(this.noticeMs)
        }
        return room.replace((view) => {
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
