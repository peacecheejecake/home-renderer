import {
  ConnectionError, Refused, RequestLedger, runTool, type HomeConnection, type HomeState, type LedgerEntry, type Outcome, type Request,
  type ToolCall, type ToolReply,
} from '@home-renderer/mcp'
import type { MemoStore } from '@home-renderer/memo/core'
import { PlatformError, type AssetStore, type DocumentStore } from '@home-renderer/platform'
import { applyChanges, createId, findEntity, type Scene } from '@home-renderer/scene-core'
import { parseRecord, type AgentChange, type AgentStep } from '../state/agent-record.ts'
import { UserError, isUnreadable } from '../state/errors.ts'
import { cleanTitle, documentName, isHomeDocument, listHomes, uniqueTitle } from '../state/homes.ts'
import { LocalHomeSession } from '../state/session.ts'
import type { Library } from '../state/library.ts'
import { LibraryLog, type LogEntry } from '../state/library-log.ts'
import { inTurn, type Tab } from '../state/tabs.ts'
import type { Activity } from './activity.ts'
import { renderImage, type ImageRenderer } from './images.ts'
import { AgentLibrary } from './library.ts'
import { AgentMemos } from './memos.ts'
import { allowedKey, describeItems } from './items.ts'

/** 사용자의 손이 비기를 기다리는 한도. 에이전트가 답을 기다리다 포기하기 전에 이유를 알려야 한다. */
const PATIENCE = 20_000
const PAUSE = 50
const pause = () => new Promise<void>((resolve) => { setTimeout(resolve, PAUSE) })

const refusals = {
  OPEN_ELSEWHERE: '이 집은 앱의 다른 탭에도 열려 있어 바꾸지 않았습니다. 사용자에게 그 탭을 닫거나, 그 탭의 에이전트 연결 설정에서 ‘이 탭에서 연결’을 누르고 이 집을 연 나머지 탭을 닫아 달라고 합니다.',
  USER_BUSY: '사용자가 지금 앱에서 평면도를 끌거나, 이 편집이 없앨 요소를 고치고 있어 바꾸지 않았습니다. 잠시 뒤 같은 request_id로 같은 요청을 다시 보냅니다. 계속되면 사용자에게 하던 것을 마쳐 달라고 합니다.',
  SWITCHING: '앱이 이 집을 여닫는 중이라 바꾸지 않았습니다. 잠시 뒤 같은 request_id로 같은 요청을 다시 보냅니다.',
  SAVE_CONFLICT: '이 집은 다른 탭에서 바뀐 내용과 부딪혀 저장이 멈춰 있어 바꾸지 않았습니다. 사용자에게 앱에서 어느 쪽을 남길지 골라 달라고 합니다.',
  STORAGE: '앱이 브라우저의 저장소를 읽지 못해 아무것도 바꾸지 않았습니다. 잠시 뒤 다시 보내고, 계속되면 사용자에게 앱을 새로 고쳐 달라고 합니다.',
} as const

/** 약속된 오류(ConnectionProblem)에 없는 이유로 하지 않은 것 */
export class Refusal extends Refused {
  declare readonly code: keyof typeof refusals
  constructor(code: keyof typeof refusals, options?: ErrorOptions) {
    super(code, refusals[code], options)
  }
}

/** 에이전트의 도구 호출 하나를 처리한다. 실패도 답으로 돌려준다. */
export async function answer(connection: AppConnection, call: ToolCall): Promise<ToolReply> {
  connection.expect(call)
  // 거절(Refusal)은 runTool이 그 문구와 코드로 답한다.
  return runTool(connection, call, (error) => console.error(error))
}

export interface AgentEvent {
  change: AgentChange
  homeId: string
  title: string
  /** 이 탭에 열려 있는 집이면 그 세션 */
  session: LocalHomeSession | null
  undone: boolean
  /** 저장하지 못했으면 열린 집의 화면에만 남아 있다. */
  saved: boolean
}

export interface Host {
  documents: DocumentStore
  tab: Tab
  /** 이 탭에 열려 있는 집 */
  open(): LocalHomeSession | null
  activity: Activity
  canWrite(): boolean
  /** 바꾸고 저장까지 해 본 뒤에 부른다. */
  onDone(event: AgentEvent): void
  /** 가구 라이브러리. 집과 같은 저장소에 둔다. */
  library: Library
  assets: AssetStore
  /** 라이브러리를 바꾸고 저장한 뒤에 부른다. */
  onLibrary?(entry: LogEntry): void
  /** 기본은 drawing과 renderer-3d로 그린다. 시험은 바꿔 넣는다. */
  render?: ImageRenderer
  /** 이 기기의 메모(M3-16). 없으면 메모 도구가 MEMOS_UNAVAILABLE로 답한다. */
  memos?: MemoStore
}

type Waiting = { wait: 'USER_BUSY' | 'SWITCHING' }
class InUse extends Error {}

const keyOf = ({ agent, id }: Request) => JSON.stringify([agent, id])
const has = (entries: readonly LedgerEntry[], request: Request) => entries.some((e) => keyOf(e.request) === keyOf(request))
const lastOf = (step: AgentStep | null): HomeState['lastBatch'] =>
  step && { id: step.id, label: step.label, actor: { type: 'agent', name: step.agent } }
const stateOf = (session: LocalHomeSession): HomeState => {
  const { id, title, scene, agentLast } = session.getSnapshot()
  return { id, name: title, scene, lastBatch: lastOf(agentLast) }
}

/** 저장소의 오류를 에이전트에게 알릴 이유로 바꾼다. */
async function reading<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof UserError || isUnreadable(error)) throw new ConnectionError('HOME_UNREADABLE')
    if (error instanceof PlatformError) throw new Refusal('STORAGE', { cause: error })
    throw error
  }
}

/**
 * 에이전트의 도구가 이 브라우저의 집을 읽고 고치는 길.
 *
 * 열린 집은 화면이 쓰는 세션을, 열지 않은 집은 잠깐 연 세션을 고친다. 그래서 실행 취소, 자동 저장, 기록이 모두 같은 길로 간다.
 * 집을 바꾸는 일은 브라우저 전체에서 한 번에 하나씩 한다(tabs.ts의 차례). 처리한 요청은 집과 같은 문서에 저장하므로
 * 새로 고치거나 다른 탭이 연결을 이어받아도 다시 온 요청을 알아본다.
 */
export class AppConnection implements HomeConnection {
  private ledger = new RequestLedger()
  /** 적용했지만 저장을 확인하지 못한 요청 */
  private readonly unsaved = new Map<string, { homeId: string; session: LocalHomeSession; version: number }>()
  private readonly running = new Map<string, Promise<unknown>>()
  /** 요청마다 덮어쓰겠다고 적은 사용자 값 */
  private readonly allowed = new Map<string, ReadonlySet<string>>()
  private loading: Promise<void> | null = null
  private isClosed = false
  private readonly host: Host
  private readonly patience: number
  private readonly furniture: AgentLibrary
  // 메모는 memos.ts가 맡는다. 저장소가 없으면 메서드를 두지 않아 도구가 MEMOS_UNAVAILABLE로 답한다.
  declare readonly listMemos?: NonNullable<HomeConnection['listMemos']>
  declare readonly createMemo?: NonNullable<HomeConnection['createMemo']>
  declare readonly updateMemo?: NonNullable<HomeConnection['updateMemo']>
  declare readonly setMemoDone?: NonNullable<HomeConnection['setMemoDone']>

  constructor(host: Host, patience = PATIENCE) {
    this.host = host
    this.patience = patience
    this.furniture = new AgentLibrary({
      library: host.library, assets: host.assets, log: new LibraryLog(host.documents), render: host.render ?? renderImage,
      check: () => this.check(), onChanged: (entry) => host.onLibrary?.(entry),
    })
    if (host.memos) {
      const memos = new AgentMemos(host.memos, () => this.check())
      Object.assign(this, { listMemos: memos.listMemos, createMemo: memos.createMemo, updateMemo: memos.updateMemo, setMemoDone: memos.setMemoDone })
    }
  }

  // 가구 라이브러리는 집의 차례(inTurn)와 실행 취소 밖에 있다. library.ts가 따로 맡는다.
  searchFurniture: HomeConnection['searchFurniture'] = (query) => this.furniture.searchFurniture(query)
  readFurniture: HomeConnection['readFurniture'] = (id) => this.furniture.readFurniture(id)
  furnitureVersion: HomeConnection['furnitureVersion'] = (id, pick) => this.furniture.furnitureVersion(id, pick)
  mountElevation: HomeConnection['mountElevation'] = (version, ceiling) => this.furniture.mountElevation(version, ceiling)
  registerFurniture: HomeConnection['registerFurniture'] = (...args) => this.furniture.registerFurniture(...args)
  updateFurniture: HomeConnection['updateFurniture'] = (...args) => this.furniture.updateFurniture(...args)
  addFurniturePhoto: HomeConnection['addFurniturePhoto'] = (...args) => this.furniture.addFurniturePhoto(...args)
  renderImage: HomeConnection['renderImage'] = (request) => this.furniture.renderImage(request)

  /** 연결을 껐다. 기다리던 변경도 적용하지 않는다. */
  close() { this.isClosed = true }

  /** 덮어쓰기를 허용한 목록은 도구에만 전해지고 edit까지 오지 않는다. 바뀐 내용을 바르게 보여주려고 따로 적어 둔다. */
  expect({ agent, input }: ToolCall) {
    const { request_id: id, allow_overwrite: list } = (input ?? {}) as { request_id?: unknown; allow_overwrite?: unknown }
    if (typeof id !== 'string') return
    const items = Array.isArray(list) ? list as ({ id?: unknown; field?: unknown } | null)[] : []
    const key = JSON.stringify([agent, id])
    this.allowed.delete(key)
    this.allowed.set(key, new Set(items.map((item) => allowedKey(String(item?.id), String(item?.field)))))
    if (this.allowed.size > 100) this.allowed.delete(this.allowed.keys().next().value!)
  }

  async listHomes() {
    const open = this.host.open()?.getSnapshot()
    const homes = await reading(() => listHomes(this.host.documents))
    return homes.map(({ id, updatedAt, home }) => {
      if (open?.id === id) return { id, name: open.title, rooms: Object.keys(open.scene.rooms).length, updatedAt }
      return { id, name: home?.title ?? '열 수 없는 집', rooms: home?.rooms ?? null, updatedAt }
    })
  }

  async readHome(homeId: string): Promise<HomeState | null> {
    const open = this.openSession(homeId)
    if (open) return stateOf(open)
    const session = await reading(() => LocalHomeSession.open(this.host.documents, homeId))
    return session && stateOf(session)
  }

  async findRequest(request: Request): Promise<ToolReply | null> {
    await this.load()
    // 같은 요청을 처리하는 중이면 저장까지 끝난 결과를 본다.
    await this.running.get(keyOf(request))?.catch(() => {})
    return (await this.recall(request)) ?? this.furniture.find(request)
  }

  createHome: HomeConnection['createHome'] = (request, { name, scene }, reply) => this.mutate(request, async () => {
    const { documents } = this.host
    const titles = (await reading(() => listHomes(documents))).flatMap(({ home }) => home?.title ?? [])
    this.check()
    const session = new LocalHomeSession(documents, createId(), { title: uniqueTitle(name, titles), scene }, null)
    try {
      return await this.commit(request, session, false, () => {
        const result = reply(stateOf(session))
        const change = this.changeOf(request, 'created', '집 만들기')
        session.recordAgent({ request, reply: result }, change)
        return { reply: result, change }
      })
    } finally {
      await session.dispose()
    }
  })

  renameHome: HomeConnection['renameHome'] = (request, homeId, name, reply) => this.change(request, homeId, (session) => {
    const { title: from } = session.getSnapshot()
    const to = cleanTitle(name)
    const result = reply({ ...stateOf(session), name: to })
    const change = from === to ? null : { ...this.changeOf(request, 'renamed', '집 이름 바꾸기'), title: { from, to } }
    session.recordAgent({ request, reply: result }, change, { title: to })
    return { reply: result, change }
  })

  edit: HomeConnection['edit'] = (request, homeId, step) => this.change(request, homeId, (session) => {
    const { scene } = session.getSnapshot()
    const { batch, reply } = step(stateOf(session))
    if (!batch) return { reply, change: undefined }
    const after = applyChanges(scene, batch.changes)
    this.protect(session, scene, after)
    const change = { ...this.changeOf(request, 'edited', batch.label), id: batch.id, ...describeItems(scene, after, batch.changes, reply, this.allowed.get(keyOf(request))) }
    session.editByAgent({ request, reply }, change, batch.changes)
    return { reply, change }
  })

  undo: HomeConnection['undo'] = (request, homeId, batchId, makeReply) => this.change(request, homeId, (session) => {
    const before = stateOf(session)
    if (before.lastBatch?.id !== batchId) throw new ConnectionError('NOT_LAST_BATCH')
    const { scene, agentLast } = session.peekUndo()
    this.protect(session, before.scene, scene)
    const reply = makeReply(before, { ...before, scene, lastBatch: lastOf(agentLast) })
    const { label } = before.lastBatch
    session.undoByAgent({ request, reply })
    return { reply, change: { ...this.changeOf(request, 'edited', label), id: batchId, undone: true } }
  })

  private changeOf(request: Request, type: AgentChange['type'], label: string): AgentChange {
    return { id: createId(), type, agent: request.agent, label, at: Date.now(), items: [], more: 0 }
  }

  private openSession(homeId: string): LocalHomeSession | null {
    const session = this.host.open()
    return session && !session.closed && session.getSnapshot().id === homeId ? session : null
  }

  /** 기다리는 사이에 끄거나 읽기 전용으로 바꿨을 수 있으므로 적용하기 직전에도 본다. */
  private check() {
    if (this.isClosed) throw new ConnectionError('UNAVAILABLE')
    if (!this.host.canWrite()) throw new ConnectionError('READ_ONLY')
  }

  /** 사용자가 적거나 고치고 있는 요소를 없애는 변경이면 적용하지 않는다. */
  private protect(session: LocalHomeSession, before: Scene, after: Scene) {
    const { selection } = session.getSnapshot()
    if (this.openSession(session.getSnapshot().id) !== session) return
    const used = [...session.using, ...this.host.activity.using(selection)]
    if (used.some(({ kind, id }) => findEntity(before, kind, id) && !findEntity(after, kind, id))) throw new InUse()
  }

  /** 요청 하나를 차례가 올 때 실행한다. 사용자가 손을 쓰고 있으면 기다렸다가 다시 한다. */
  private mutate(request: Request, work: () => Promise<Outcome | Waiting>): Promise<Outcome> {
    this.check()
    const key = keyOf(request)
    const run = async (): Promise<Outcome> => {
      await this.load()
      const end = performance.now() + this.patience
      for (;;) {
        // 차례를 쥔 채 기다리면 그동안 어느 탭에서도 집을 열 수 없다.
        const result = this.host.activity.busy() ? { wait: 'USER_BUSY' as const } : await inTurn(async () => {
          this.check()
          const earlier = await this.recall(request)
          return earlier ? { reply: earlier, replayed: true } : work()
        })
        if ('reply' in result) return result
        if (performance.now() > end) throw new Refusal(result.wait)
        await pause()
        this.check()
      }
    }
    const running = run().finally(() => { if (this.running.get(key) === running) this.running.delete(key) })
    this.running.set(key, running)
    return running
  }

  private change(
    request: Request, homeId: string, act: (session: LocalHomeSession) => { reply: ToolReply; change: AgentChange | null | undefined },
  ): Promise<Outcome> {
    return this.mutate(request, async () => {
      const { mine, others } = await this.host.tab.holders(homeId)
      if (others) throw new Refusal('OPEN_ELSEWHERE')
      const open = this.openSession(homeId)
      if (open) return this.commit(request, open, true, () => act(open))
      // 이 탭이 여는 중이거나, 나온 뒤 마지막 저장이 끝나지 않았다.
      if (mine) return { wait: 'SWITCHING' }
      const session = await reading(() => LocalHomeSession.open(this.host.documents, homeId))
      if (!session) throw new ConnectionError('HOME_NOT_FOUND')
      try {
        return await this.commit(request, session, false, () => act(session))
      } finally {
        await session.dispose()
      }
    })
  }

  /**
   * 요청을 찾고, 실행하고, 적용하고, 기록하는 일을 기다림 없이 이어서 한 뒤 저장을 기다린다.
   * act가 change로 undefined를 돌려주면 바꾼 것이 없는 것이다.
   */
  private async commit(
    request: Request, session: LocalHomeSession, isOpen: boolean, act: () => { reply: ToolReply; change: AgentChange | null | undefined },
  ): Promise<Outcome | Waiting> {
    if (isOpen && this.host.activity.busy()) return { wait: 'USER_BUSY' }
    if (session.getSnapshot().save.type === 'conflict') throw new Refusal('SAVE_CONFLICT')
    this.check()
    // 앞 화면이 닫히는 순간에 저장한 요청은 처음 모은 기록(load)에 없을 수 있다. 집에 남은 기록이 기준이다.
    const known = session.agentRequests.filter((entry) => !has(this.ledger.entries, entry.request))
    if (known.length > 0) this.ledger = newLedger([...known, ...this.ledger.entries])
    const earlier = this.ledger.find(request)
    if (earlier) return { reply: earlier, replayed: true }
    let change: AgentChange | null | undefined
    let outcome: Outcome
    try {
      outcome = this.ledger.once(request, () => {
        const done = act()
        change = done.change
        return { reply: done.reply, changed: change !== undefined }
      })
    } catch (error) {
      if (error instanceof InUse) return { wait: 'USER_BUSY' }
      throw error
    }
    if (change === undefined) return outcome

    const version = session.currentVersion
    const { id: homeId, title } = session.getSnapshot()
    const key = keyOf(request)
    this.unsaved.set(key, { homeId, session, version })
    await session.flush()
    if (!session.isStored(version)) {
      // 열린 집은 화면에 바뀐 채로 남아 저장을 다시 시도한다. 잠깐 연 집의 변경은 여기서 사라지므로 없던 일이다.
      if (!isOpen) this.forget(request)
      else if (change) this.host.onDone({ change, homeId, title, session, undone: change.undone === true, saved: false })
      throw new ConnectionError('NOT_SAVED')
    }
    this.unsaved.delete(key)
    if (change) this.host.onDone({ change, homeId, title, session: isOpen ? session : null, undone: change.undone === true, saved: true })
    return outcome
  }

  /** 앞서 처리한 요청의 답. 저장됐는지 모르던 것이면 확인하고 답한다. */
  private async recall(request: Request): Promise<ToolReply | null> {
    const reply = this.ledger.find(request)
    const key = keyOf(request)
    const waiting = this.unsaved.get(key)
    if (!reply || !waiting) return reply
    const { homeId, session, version } = waiting
    if (!session.isStored(version) || session.getSnapshot().id !== homeId) {
      if (this.openSession(homeId) === session) {
        await session.flush()
        if (!session.isStored(version)) throw new ConnectionError('NOT_SAVED')
      } else {
        // 사용자가 그 편집을 버리고 나갔거나 사본으로 남겼다. 집에 실제로 남은 것이 기준이다.
        const stored = await reading(() => this.host.documents.load(documentName(homeId)))
        if (!has(recordOf(stored?.data), request)) {
          this.forget(request)
          return null
        }
      }
    }
    this.unsaved.delete(key)
    return reply
  }

  private forget(request: Request) {
    const key = keyOf(request)
    this.unsaved.delete(key)
    this.ledger = newLedger(this.ledger.entries.filter((e) => keyOf(e.request) !== key))
  }

  /** 앞서 처리한 요청을 모든 집에서 모은다. 연결을 넘겨준 탭이 처리하던 것까지 보려고 차례를 지킨다. */
  private load(): Promise<void> {
    this.loading ??= inTurn(async () => {
      const { documents } = this.host
      const entries = await reading(async () => {
        // 같은 저장소의 라이브러리 문서는 집이 아니다. 읽지 않는다.
        const infos = (await documents.list()).filter(({ name }) => isHomeDocument(name))
        const found = await Promise.all(infos.map(({ name }) => documents.load(name).then((d) => recordOf(d?.data), (error: unknown) => {
          if (isUnreadable(error)) return []
          throw error
        })))
        return found.flat()
      })
      const open = this.host.open()
      const unsaved = open?.agentRequests.filter(({ request }) => !has(entries, request)) ?? []
      this.ledger = newLedger([...entries, ...unsaved])
      for (const { request } of unsaved) {
        this.unsaved.set(keyOf(request), { homeId: open!.getSnapshot().id, session: open!, version: open!.currentVersion })
      }
    }).catch((error: unknown) => {
      this.loading = null
      throw error
    })
    return this.loading
  }
}

const recordOf = (data: unknown): readonly LedgerEntry[] => parseRecord((data as { agent?: unknown } | null | undefined)?.agent)?.requests ?? []
/** 집마다 크기를 묶어 저장하므로(agent-record.ts) 여기서는 넉넉히 둔다. */
const newLedger = (entries: readonly LedgerEntry[]) => new RequestLedger({ entries: 5000, characters: 20_000_000 }, entries)
