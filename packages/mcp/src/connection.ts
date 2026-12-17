import type { Actor, Batch, Scene } from '@home-renderer/scene-core'

/** 도구의 결과. body는 JSON으로 그대로 보낸다. 안내 문구(message, next)와 집에 적힌 글(name 등)은 서로 다른 필드에 있다. */
export interface ToolReply {
  isError: boolean
  body: { message: string } & Record<string, unknown>
}

/** 집을 바꾸는 요청 하나 */
export interface Request {
  /** 에이전트가 정한 요청 id */
  id: string
  /** 요청한 에이전트의 이름. 서로 다른 에이전트가 같은 id를 골라도 섞이지 않는다. */
  agent: string
  /** 도구 이름과 입력에서 만든 값. 같은 id를 다른 내용에 다시 쓴 것을 찾는다. */
  fingerprint: string
}

export interface HomeInfo {
  id: string
  name: string
  /** 방의 수. 내용을 읽을 수 없는 집이면 null */
  rooms: number | null
  /** 마지막으로 고친 시각(epoch ms) */
  updatedAt?: number
}

export interface HomeState {
  id: string
  name: string
  scene: Scene
  /**
   * 지금 한 번 되돌리면 취소되는 에이전트의 묶음. 그 뒤에 사용자가 무엇이든 고쳤으면 null이다.
   * 그러지 않으면 에이전트가 사용자의 편집을 되돌리게 된다.
   */
  lastBatch: { id: string; label: string; actor: Actor } | null
}

export interface Outcome {
  reply: ToolReply
  /** 새로 실행하지 않고, 앞서 처리한 같은 요청의 결과를 돌려준 것인지 */
  replayed: boolean
}

/** 편집을 실행한 결과. batch가 null이면 적용할 것이 없다. */
export interface EditStep {
  batch: Batch | null
  reply: ToolReply
}

/**
 * 집이 있는 쪽(지금은 앱, M3부터는 서버)이 구현한다. 도구는 이 인터페이스로만 집을 읽고 고친다.
 *
 * 바꾸는 메서드가 지킬 것:
 * - 같은 요청은 한 번만 적용한다. 요청을 찾고, 실행하고, 적용하고, 기록하는 일을 사이에 기다림(await) 없이 한다.
 *   나누면 동시에 온 같은 요청이 두 번 적용된다. RequestLedger.once가 이 순서를 지킨다.
 * - 적용했지만 저장하지 못했으면 ConnectionError(NOT_SAVED)를 던진다. 요청은 기록해 두고, 같은 요청이 다시 오면
 *   또 적용하지 않고 저장이 됐는지 확인한 뒤 답한다. findRequest도 마찬가지다.
 * - 할 수 없으면 ConnectionError를 던진다. 도구가 안내 문구로 바꾼다.
 */
export interface HomeConnection {
  listHomes(): Promise<HomeInfo[]>
  /** 없는 집이면 null */
  readHome(homeId: string): Promise<HomeState | null>
  /** 앞서 처리한 요청의 결과. 없으면 null. 같은 id의 내용이 다르면 REQUEST_REUSED를 던진다. */
  findRequest(request: Request): Promise<ToolReply | null>
  /** 이름이 겹치면 바꿔도 된다. reply에는 실제로 정해진 집을 넘긴다. */
  createHome(request: Request, home: { name: string; scene: Scene }, reply: (home: HomeState) => ToolReply): Promise<Outcome>
  renameHome(request: Request, homeId: string, name: string, reply: (home: HomeState) => ToolReply): Promise<Outcome>
  /**
   * step에 지금 장면을 넘기고, 돌려받은 batch.changes를 기다림 없이 바로 그 장면에 적용한다. batch 하나가 실행 취소 한 단계다.
   * step이 준 changes를 들고 있다가 나중에 적용하면 그사이 사용자가 고친 값을 덮어쓴다. 장면이 달라졌으면 step을 다시 부른다.
   * batch가 null이면 아무것도 바꾸지 않고 요청도 기록하지 않는다.
   */
  edit(request: Request, homeId: string, step: (home: HomeState) => EditStep): Promise<Outcome>
  /** lastBatch가 batchId일 때만 되돌린다. reply에는 되돌리기 전과 뒤의 집을 넘긴다. */
  undo(request: Request, homeId: string, batchId: string, reply: (before: HomeState, after: HomeState) => ToolReply): Promise<Outcome>
}

export type ConnectionProblem =
  | 'HOME_NOT_FOUND'
  /** 저장된 내용이 손상되어 열 수 없다. */
  | 'HOME_UNREADABLE'
  /** 사용자가 읽기 전용으로 연결했다. */
  | 'READ_ONLY'
  /** 앱이 열려 있지 않거나 연결이 꺼져 있다. */
  | 'UNAVAILABLE'
  /** 적용했지만 저장하지 못했다. */
  | 'NOT_SAVED'
  /** 보낸 뒤 답을 받지 못해 적용됐는지 알 수 없다. */
  | 'UNKNOWN_OUTCOME'
  /** 그 묶음이 마지막 변경이 아니라서 되돌릴 수 없다. */
  | 'NOT_LAST_BATCH'
  | 'REQUEST_REUSED'

export class ConnectionError extends Error {
  readonly code: ConnectionProblem
  constructor(code: ConnectionProblem, message: string = code) {
    super(message)
    this.name = 'ConnectionError'
    this.code = code
  }
}

export interface LedgerEntry {
  request: Request
  reply: ToolReply
}

/**
 * 이미 적용한 요청과 그 결과. runEdits는 앞서 실행한 묶음을 기억하지 않으므로, 집이 있는 쪽이 이것을 하나 가지고 있어야
 * 답을 받지 못한 에이전트가 같은 요청을 다시 보내도 벽이 두 번 밀리지 않는다.
 *
 * 오래된 것부터 버린다. 버린 뒤에 다시 온 요청은 새 요청으로 보인다.
 * 새로 고친 뒤에도 기억하려면 entries를 저장했다가 생성자에 넘긴다.
 */
export class RequestLedger {
  readonly #entries = new Map<string, { entry: LedgerEntry; size: number }>()
  readonly #max: { entries: number; characters: number }
  #characters = 0

  constructor(max: { entries?: number; characters?: number } = {}, saved: readonly LedgerEntry[] = []) {
    this.#max = { entries: max.entries ?? 200, characters: max.characters ?? 2_000_000 }
    for (const { request, reply } of saved) this.#record(request, reply)
  }

  get entries(): LedgerEntry[] { return [...this.#entries.values()].map(({ entry }) => entry) }

  find(request: Request): ToolReply | null {
    const found = this.#entries.get(keyOf(request))
    if (!found) return null
    if (found.entry.request.fingerprint !== request.fingerprint) throw new ConnectionError('REQUEST_REUSED')
    return found.entry.reply
  }

  /** 처음 온 요청이면 run을 실행한다. run은 기다림 없이 적용까지 마치고, 바꾼 것이 있는지(changed)를 알린다. */
  once(request: Request, run: () => { reply: ToolReply; changed: boolean }): Outcome {
    const reply = this.find(request)
    if (reply) return { reply, replayed: true }
    const done = run()
    // 바꾼 것이 없는 요청은 다시 실행해도 된다. 기록하면 원인을 고친 뒤 다시 보낸 요청에 옛 실패를 돌려주게 된다.
    if (done.changed) this.#record(request, done.reply)
    return { reply: done.reply, replayed: false }
  }

  #record(request: Request, reply: ToolReply) {
    const key = keyOf(request)
    const entry = { request, reply }
    const size = JSON.stringify(entry).length
    this.#characters += size - (this.#entries.get(key)?.size ?? 0)
    this.#entries.set(key, { entry, size })
    for (const [old, { size: freed }] of this.#entries) {
      if (this.#entries.size <= 1 || (this.#entries.size <= this.#max.entries && this.#characters <= this.#max.characters)) break
      this.#entries.delete(old)
      this.#characters -= freed
    }
  }
}

const keyOf = ({ agent, id }: Request) => JSON.stringify([agent, id])
