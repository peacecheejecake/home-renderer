import { MEMO_BACKUP_LIMIT, MEMO_LIMITS, MemoError, type Memo, type MemoPlace, type MemoStore } from '@home-renderer/memo/core'
import {
  ConnectionError, RequestLedger, type MemoConnection, type MemoRecord, type Outcome, type Request, type ToolReply,
} from '@home-renderer/mcp'

/**
 * 에이전트가 이 기기의 메모를 읽고 쓰는 길(M3-16). 앱의 메모 화면과 같은 저장소(memo 모듈의 MemoStore)를 쓴다.
 * 메모는 집의 실행 취소에 들지 않으므로 집의 차례(inTurn)와 따로 하나씩 처리한다.
 * 처리한 요청은 이 탭에서만 기억한다. 새로 고친 뒤 다시 온 요청은 만들기는 같은 id로, 완료 표시는 같은 결과로 알아보지만
 * 고치기는 expect_text가 맞지 않아 MEMO_CONFLICT가 될 수 있다. 에이전트는 list_memos로 확인한다.
 */
export class AgentMemos implements Required<MemoConnection> {
  readonly #store: MemoStore
  readonly #check: () => void
  readonly #ledger = new RequestLedger()
  #queue: Promise<unknown> = Promise.resolve()

  /** check는 끄거나 읽기 전용으로 바꿨으면 ConnectionError를 던진다. */
  constructor(store: MemoStore, check: () => void) {
    this.#store = store
    this.#check = check
  }

  listMemos: Required<MemoConnection>['listMemos'] = async (homeId) =>
    (await reading(() => this.#store.list({ homeId }))).map(toRecord)

  createMemo: Required<MemoConnection>['createMemo'] = (request, memo, reply) => this.#mutate(request, async () => {
    if ((await reading(() => this.#store.list({ homeId: memo.homeId }))).length >= MEMO_BACKUP_LIMIT && !(await this.#store.get(memo.id))) {
      throw new ConnectionError('MEMO_LIMIT')
    }
    const saved = await writing(() => this.#store.create({ ...memo, place: memo.place && trimPlace(memo.place), author: null }))
    // 같은 id의 메모가 이미 있으면 저장소는 그것을 돌려준다. 내용이 다르면 같은 요청이 아니다.
    if (saved.homeId !== memo.homeId || saved.text !== memo.text || JSON.stringify(saved.target) !== JSON.stringify(memo.target)) {
      throw new ConnectionError('REQUEST_REUSED')
    }
    return reply(toRecord(saved))
  })

  updateMemo: Required<MemoConnection>['updateMemo'] = (request, homeId, memoId, change, reply) => this.#mutate(request, async () => {
    await this.#find(homeId, memoId)
    const patch = {
      ...(change.text !== undefined && { text: change.text }),
      ...(change.target !== undefined && { target: change.target, place: change.place ? trimPlace(change.place) : null }),
    }
    const saved = await writing(() => this.#store.update(memoId, patch, change.expectText !== undefined ? { text: change.expectText } : undefined))
    return reply(toRecord(saved))
  })

  setMemoDone: Required<MemoConnection>['setMemoDone'] = (request, homeId, memoId, done, reply) => this.#mutate(request, async () => {
    await this.#find(homeId, memoId)
    return reply(toRecord(await writing(() => this.#store.setDone(memoId, done))))
  })

  /** 저장소의 메모 id는 집과 상관없이 하나다. 다른 집의 메모를 고치지 않게 집을 맞춰 본다. */
  async #find(homeId: string, memoId: string): Promise<Memo> {
    const memo = await reading(() => this.#store.get(memoId))
    if (!memo || memo.homeId !== homeId) throw new ConnectionError('MEMO_NOT_FOUND')
    return memo
  }

  #mutate(request: Request, work: () => Promise<ToolReply>): Promise<Outcome> {
    const run = async (): Promise<Outcome> => {
      this.#check()
      const earlier = this.#ledger.find(request)
      if (earlier) return { reply: earlier, replayed: true }
      const reply = await work()
      return this.#ledger.once(request, () => ({ reply, changed: !reply.isError }))
    }
    const running = this.#queue.then(run, run)
    this.#queue = running.catch(() => {})
    return running
  }
}

function toRecord({ id, homeId, target, place, text, done, author, createdAt, updatedAt }: Memo): MemoRecord {
  return { id, homeId, target, place, text, done, author, createdAt, updatedAt }
}

/** 메모 모듈의 형식 한도(방 수, 이름 길이)에 맞춘다. */
function trimPlace(place: MemoPlace): MemoPlace {
  return { ...place, rooms: place.rooms.slice(0, MEMO_LIMITS.rooms), label: place.label.slice(0, MEMO_LIMITS.name) }
}

async function reading<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof MemoError) throw new ConnectionError('MEMOS_UNAVAILABLE', undefined, '이 기기의 메모를 읽지 못했습니다')
    throw error
  }
}

async function writing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof MemoError) {
      if (error.code === 'NOT_FOUND') throw new ConnectionError('MEMO_NOT_FOUND')
      if (error.code === 'CONFLICT') throw new ConnectionError('MEMO_CONFLICT')
      if (error.code === 'DUPLICATE') throw new ConnectionError('REQUEST_REUSED')
      if (error.code === 'FORBIDDEN') throw new ConnectionError('MEMO_NOT_AUTHOR')
      throw new ConnectionError('MEMOS_UNAVAILABLE', undefined, '메모 형식이 맞지 않거나 저장하지 못했습니다')
    }
    throw error
  }
}
