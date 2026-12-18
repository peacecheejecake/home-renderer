import {
  FurnitureError, LibraryError, applyUpdate, createItem, dimensionKeys, findFits, makeVersion, missingDimensions, normalizeText,
  resolveVariant, searchLibrary, structureIssues, trackedFields, unusualLengths, type FurnitureItem, type ItemUpdate, type Selection,
  type StoredItem,
} from '@home-renderer/furniture'
import {
  ConnectionError, type FurnitureHit, type HomeConnection, type ItemChange, type LibraryEntry, type LibraryItem, type LibrarySaved,
  type LibrarySelection, type Outcome, type Request, type ToolName, type ToolReply,
} from '@home-renderer/mcp'
import type { FurnitureVersion } from '@home-renderer/scene-core'
import { createHash } from 'node:crypto'
import type { AgentHost } from './host.ts'
import { renderServerImage } from './images.ts'

/**
 * AgentHost의 공개 메서드. 작업자 스레드에서는 메시지로 주 스레드의 AgentHost를 부르는 대리(worker.ts)가 이 모양을 갖춘다.
 * 콜백은 반대쪽 스레드에서 불릴 수 있어 Promise를 돌려도 된다.
 */
export type HostPort = Pick<AgentHost,
  | 'listHomes' | 'readHome' | 'findRequest' | 'createHome' | 'renameHome' | 'edit' | 'undo'
  | 'listMemos' | 'createMemo' | 'updateMemo' | 'setMemoDone'
  | 'libraryItems' | 'libraryLoad' | 'libraryWritable' | 'librarySave' | 'recordRequest' | 'lockRequest'>

/** 작업자 스레드가 주 스레드에 부르는 AgentHost의 메서드 */
export const HOST_METHODS = [
  'listHomes', 'readHome', 'findRequest', 'createHome', 'renameHome', 'edit', 'undo',
  'listMemos', 'createMemo', 'updateMemo', 'setMemoDone',
  'libraryItems', 'libraryLoad', 'libraryWritable', 'librarySave', 'recordRequest', 'lockRequest',
] as const satisfies readonly (keyof HostPort)[]

/** 서버 연결에서 쓸 수 없는 도구와 이유. 에이전트에게 그대로 보인다. */
export const SERVER_UNAVAILABLE: Partial<Record<ToolName, string>> = {
  add_furniture_photo: '서버 연결에서는 사진 파일을 받을 수 없습니다. 사용자가 앱의 가구 화면에서 사진을 더하게 안내합니다.',
}

/** 벽걸이 가구의 가운데를 둘 높이. 앱(state/library-sync.ts)과 같은 값이어야 두 연결의 결과가 같다. */
const WALL_CENTER = 1400
/** 다른 곳(앱의 라이브러리 화면)과 부딪혔을 때 다시 해 보는 횟수 */
const RETRIES = 3

const asLibrary = (item: FurnitureItem) => item as unknown as LibraryItem

/** 가구의 지금 상태. 앱의 entryOf(app/src/agent/library.ts)와 같다. */
function entryOf(item: FurnitureItem): LibraryEntry {
  const missing = missingDimensions(item)
  let unusual: LibraryEntry['unusual'] = []
  if (missing.length === 0) {
    try {
      const { size } = resolveVariant(item)
      unusual = unusualLengths(item.category, size).map(({ axis, mm, suggestion }) => ({ axis, mm, suggestion }))
    } catch {
      // 기본 조합을 놓을 수 없으면 problems에서 알린다.
    }
  }
  return { item: asLibrary(item), missing, unusual, problems: structureIssues(item).map((i) => i.message) }
}

/** 이름이 섞인 furniture의 오류 문장 대신 쓰는 이유. 앱과 같은 문장이다. */
const furnitureReasons: Record<FurnitureError['code'], string> = {
  INVALID: '가구 형식에 맞지 않는 값이 있습니다(개수나 길이의 한도, 옵션과 규칙이 가리키는 것 등). get_furniture로 지금 내용을 보고 고칩니다',
  MISSING_DIMENSIONS: '이 조합에는 빠진 치수가 있습니다',
  NOT_REGISTERED: '등록되지 않은 값이나 없는 옵션을 골랐습니다',
  EXCLUDED: '규칙이 팔지 않는다고 한 조합입니다',
  RULE_CONFLICT: '두 규칙이 같은 치수를 다르게 정하거나, 규칙으로 더한 치수가 0 이하입니다',
  TOO_MANY_PARTS: '펼친 부품이 한도를 넘습니다',
}

function furnitureReason(error: FurnitureError, item?: FurnitureItem, selection?: LibrarySelection): string {
  const text = furnitureReasons[error.code]
  if (error.code !== 'MISSING_DIMENSIONS' || !item) return text
  return `${text}: ${missingDimensions(item, selection as Selection).join(', ')}`
}

function split(change: ItemChange, allow: readonly string[]): { user: ItemUpdate; agent: ItemUpdate } {
  const user: Record<string, unknown> = {}
  const agent: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(change)) {
    if (value === undefined || field === 'size') continue
    if ((trackedFields as readonly string[]).includes(field) && allow.includes(field)) user[field] = value
    else agent[field] = value
  }
  for (const [axis, value] of Object.entries(change.size ?? {})) {
    if (value === undefined) continue
    const target = (dimensionKeys as readonly string[]).includes(`size.${axis}`) && allow.includes(`size.${axis}`) ? user : agent
    target.size = { ...(target.size as object | undefined), [axis]: value }
  }
  return { user: user as ItemUpdate, agent: agent as ItemUpdate }
}

/** 사용자가 시킨 필드는 사용자 값으로, 나머지는 에이전트 값으로 고친다. 사용자 값인 나머지는 건너뛴다. */
function update(item: FurnitureItem, change: ItemChange, allow: readonly string[]): { item: FurnitureItem; skipped: LibrarySaved['skipped'] } {
  const { user, agent } = split(change, allow)
  try {
    const first = Object.keys(user).length > 0 ? applyUpdate(item, user, { source: 'user' }) : { item, skipped: [] }
    const second = applyUpdate(first.item, agent, { source: 'ai' })
    return { item: second.item, skipped: [...first.skipped, ...second.skipped] }
  } catch (error) {
    if (error instanceof FurnitureError) throw new ConnectionError('FURNITURE_INVALID', undefined, furnitureReason(error))
    throw error
  }
}

/** 같은 주인, 같은 에이전트의 같은 요청이면 같은 id. 저장은 됐는데 답을 기록하지 못했을 때 가구를 두 번 만들지 않는다. */
const registeredId = (owner: string, { agent, id }: Request) =>
  `a${createHash('sha256').update(JSON.stringify(['register', owner, agent, id])).digest('hex').slice(0, 24)}`

function libraryError(error: unknown): never {
  if (error instanceof LibraryError) {
    if (error.code === 'DAMAGED') throw new ConnectionError('FURNITURE_UNREADABLE')
    if (error.code === 'INVALID') throw new ConnectionError('FURNITURE_INVALID', undefined, furnitureReasons.INVALID)
  }
  throw error
}

/**
 * 서버 MCP의 HomeConnection(M3-16). 집과 메모는 AgentHost(주 스레드)에 맡기고, 라이브러리 계산과 이미지는 여기서 한다.
 * 라이브러리는 토큰 주인의 것이고 저장은 AgentHost가 한다. 앱의 AgentLibrary와 같은 규칙으로 고치지만
 * 서버에는 라이브러리 내역(가구별 되돌리기)이 아직 없어 남기지 않는다(M3-15 이후).
 */
export class AgentConnection implements HomeConnection {
  readonly unavailableTools = SERVER_UNAVAILABLE
  readonly #host: HostPort
  readonly #owner: string

  constructor(host: HostPort, owner: string) {
    this.#host = host
    this.#owner = owner
  }

  listHomes: HomeConnection['listHomes'] = () => this.#host.listHomes()
  readHome: HomeConnection['readHome'] = (id) => this.#host.readHome(id)
  findRequest: HomeConnection['findRequest'] = (request) => this.#host.findRequest(request)
  createHome: HomeConnection['createHome'] = (request, home, reply) => this.#host.createHome(request, home, reply)
  renameHome: HomeConnection['renameHome'] = (request, id, name, reply) => this.#host.renameHome(request, id, name, reply)
  edit: HomeConnection['edit'] = (request, id, step) => this.#host.edit(request, id, step)
  undo: HomeConnection['undo'] = (request, id, batchId, reply) => this.#host.undo(request, id, batchId, reply)
  listMemos: NonNullable<HomeConnection['listMemos']> = (id) => this.#host.listMemos(id)
  createMemo: NonNullable<HomeConnection['createMemo']> = (request, memo, reply) => this.#host.createMemo(request, memo, reply)
  updateMemo: NonNullable<HomeConnection['updateMemo']> = (request, id, memoId, change, reply) => this.#host.updateMemo(request, id, memoId, change, reply)
  setMemoDone: NonNullable<HomeConnection['setMemoDone']> = (request, id, memoId, done, reply) => this.#host.setMemoDone(request, id, memoId, done, reply)

  async #all(): Promise<FurnitureItem[]> {
    return (await this.#host.libraryItems().catch(libraryError)).map((s) => s.item)
  }

  async #load(id: string): Promise<StoredItem | undefined> {
    return this.#host.libraryLoad(id).catch(libraryError)
  }

  searchFurniture: HomeConnection['searchFurniture'] = async ({ text, category, size, color, fits }) => {
    const items = await this.#all()
    if (fits) {
      const wanted = text === undefined ? '' : normalizeText(text)
      const found = findFits(items.filter((i) => !wanted || normalizeText(i.name).includes(wanted)), { space: fits, ...(category && { category }) })
      const hits: FurnitureHit[] = found.fits.flatMap(({ item, variants: [best] }) =>
        best ? [{ entry: entryOf(item), variant: { selection: best.selection, size: best.size, ...(best.rotated && { rotated: true }) } }] : [])
      return { hits, incomplete: found.incomplete.length }
    }
    const ranges = Object.fromEntries(Object.entries(size ?? {}).flatMap(([axis, range]) => {
      if (!range) return []
      return [[axis, { ...(range.min !== undefined && { min: range.min }), ...(range.max !== undefined && { max: range.max }) }]]
    }))
    const found = searchLibrary(items, {
      ...(text !== undefined && { text }), ...(category && { category }), ...(color !== undefined && { color }),
      ...(Object.keys(ranges).length > 0 && { size: ranges }),
    })
    return {
      hits: found.hits.map(({ item, variant }) => ({ entry: entryOf(item), ...(variant && { variant: { selection: variant.selection, size: variant.size } }) })),
      incomplete: found.incomplete.length,
    }
  }

  readFurniture: HomeConnection['readFurniture'] = async (id) => {
    const stored = await this.#load(id)
    return stored ? entryOf(stored.item) : null
  }

  furnitureVersion: HomeConnection['furnitureVersion'] = async (id, pick) => {
    const stored = await this.#load(id)
    if (!stored) throw new ConnectionError('FURNITURE_NOT_FOUND')
    const selection = pick(asLibrary(stored.item))
    try {
      return makeVersion(stored.item, selection)
    } catch (error) {
      if (error instanceof FurnitureError) throw new ConnectionError('FURNITURE_INVALID', undefined, furnitureReason(error, stored.item, selection))
      throw error
    }
  }

  mountElevation = (version: FurnitureVersion, ceiling: number): number => {
    if (version.mount !== 'wall') return 0
    const wanted = Math.round(WALL_CENTER - version.size.height / 2)
    return Math.max(0, Math.min(wanted, ceiling - version.size.height))
  }

  registerFurniture: HomeConnection['registerFurniture'] = (request, { name, category, sizing, change }, reply) => this.#mutate(request, async () => {
    const id = registeredId(this.#owner, request)
    const earlier = await this.#load(id)
    // 앞서 같은 요청으로 저장까지 했지만 답을 기록하지 못했다. 다시 만들지 않는다.
    if (earlier) return reply({ entry: entryOf(earlier.item), skipped: [] })
    const blank = createItem({ id, name, category, ...(sizing && { sizing }) }, { source: 'ai' })
    const { item, skipped } = update(blank, change, [])
    await this.#host.librarySave(item, null).catch(libraryError)
    return reply({ entry: entryOf(item), skipped })
  })

  updateFurniture: HomeConnection['updateFurniture'] = (request, id, step, reply) => this.#mutate(request, async () => {
    for (let attempt = 0; ; attempt++) {
      const stored = await this.#load(id)
      if (!stored) throw new ConnectionError('FURNITURE_NOT_FOUND')
      const { change, allow } = step(asLibrary(stored.item))
      const { item, skipped } = update(stored.item, change, allow)
      if (JSON.stringify(item) === JSON.stringify(stored.item)) return reply({ entry: entryOf(item), skipped })
      try {
        await this.#host.librarySave(item, stored.revision)
        return reply({ entry: entryOf(item), skipped })
      } catch (error) {
        if (!(error instanceof LibraryError && error.code === 'CONFLICT') || attempt >= RETRIES) libraryError(error)
      }
    }
  })

  addFurniturePhoto: HomeConnection['addFurniturePhoto'] = () => Promise.reject(new ConnectionError('NOT_SUPPORTED', undefined, SERVER_UNAVAILABLE.add_furniture_photo))

  renderImage: HomeConnection['renderImage'] = (request) => renderServerImage(request)

  /** 요청을 한 번만 처리한다. 가구를 저장한 뒤 답을 기록한다. 기록하지 못해도 등록은 같은 id로, 고치기는 같은 결과로 알아본다. */
  #mutate(request: Request, work: () => Promise<ToolReply>): Promise<Outcome> {
    return this.#host.lockRequest(request, async () => {
      // 권한을 먼저 본다. 회수한 권한으로 예전 답을 받아 가지 못하게 한다.
      await this.#host.libraryWritable()
      const earlier = await this.#host.findRequest(request)
      if (earlier) return { reply: earlier, replayed: true }
      const reply = await work()
      if (!reply.isError) await this.#host.recordRequest(request, reply)
      return { reply, replayed: false }
    })
  }
}
