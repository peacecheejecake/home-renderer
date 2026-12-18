import {
  FurnitureError, LibraryError, applyUpdate, createItem, dimensionKeys, findFits, isLibraryError, makeVersion, missingDimensions,
  normalizeText, resolveVariant, searchLibrary, structureIssues, trackedFields, unusualLengths, type FurnitureItem, type ItemUpdate,
  type Selection, type StoredItem,
} from '@home-renderer/furniture'
import {
  ConnectionError, RequestLedger, type FurnitureHit, type ItemChange, type LibraryConnection, type LibraryEntry, type LibraryItem,
  type LibrarySaved, type LibrarySelection, type Outcome, type Request, type ToolReply,
} from '@home-renderer/mcp'
import type { AssetStore } from '@home-renderer/platform'
import { PlatformError } from '@home-renderer/platform'
import { isUnreadable } from '../state/errors.ts'
import type { Library } from '../state/library.ts'
import { changedFields, type LibraryLog, type LogEntry } from '../state/library-log.ts'
import { mountElevation } from '../state/library-sync.ts'
import type { ImageRenderer } from './images.ts'

/** 상품 사진은 가구 화면에서 고른 사진과 같은 크기로 줄인다(library-photos.ts). */
const PHOTO_SIDE = 2048
/** 연결 프로그램이 막는 크기(server/files.ts)보다 조금 넉넉하다. base64는 원래보다 4/3배 길다. */
const MAX_PHOTO_TEXT = Math.ceil((11 * 1024 * 1024 * 4) / 3)
/** 다른 탭과 부딪혔을 때 다시 해 보는 횟수 */
const RETRIES = 3

export interface LibraryHost {
  library: Library
  assets: AssetStore
  log: LibraryLog
  render: ImageRenderer
  /** 끄거나 읽기 전용으로 바꿨으면 ConnectionError를 던진다. */
  check(): void
  /** 바꾸고 저장까지 한 뒤에 부른다. */
  onChanged(entry: LogEntry): void
}

/** 앱이 쓰는 형식과 연결 쪽의 같은 모양(mcp의 library.ts)은 이름만 다르다. */
const asLibrary = (item: FurnitureItem) => item as unknown as LibraryItem

/** 저장소 오류를 에이전트에게 알릴 이유로 바꾼다. 라이브러리의 글은 이유에 넣지 않는다. */
async function reading<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (isLibraryError(error, 'DAMAGED') || isUnreadable(error)) throw new ConnectionError('FURNITURE_UNREADABLE')
    if (error instanceof PlatformError) throw new ConnectionError('UNAVAILABLE', undefined, '브라우저 저장소를 읽지 못했습니다')
    throw error
  }
}

/** 가구의 지금 상태. 초안(빠진 치수), 이상한 치수, 놓을 수 없게 하는 구조 문제 */
export function entryOf(item: FurnitureItem): LibraryEntry {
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

const furnitureReasons: Record<FurnitureError['code'], string> = {
  INVALID: '가구 형식에 맞지 않는 값이 있습니다(개수나 길이의 한도, 옵션과 규칙이 가리키는 것 등). get_furniture로 지금 내용을 보고 고칩니다',
  MISSING_DIMENSIONS: '이 조합에는 빠진 치수가 있습니다',
  NOT_REGISTERED: '등록되지 않은 값이나 없는 옵션을 골랐습니다',
  EXCLUDED: '규칙이 팔지 않는다고 한 조합입니다',
  RULE_CONFLICT: '두 규칙이 같은 치수를 다르게 정하거나, 규칙으로 더한 치수가 0 이하입니다',
  TOO_MANY_PARTS: '펼친 부품이 한도를 넘습니다',
}

/**
 * 에이전트에게 보낼 이유. furniture의 오류 문장에는 가구·옵션 이름이 들어 있어 쓰지 않는다.
 * 이름은 사용자나 상품 페이지가 적은 글이라 안내 문장에 섞으면 지시처럼 읽힐 수 있다(완료 기준 6).
 */
function furnitureReason(error: FurnitureError, item?: FurnitureItem, selection?: LibrarySelection): string {
  const text = furnitureReasons[error.code]
  if (error.code !== 'MISSING_DIMENSIONS' || !item) return text
  return `${text}: ${missingDimensions(item, selection as Selection).join(', ')}`
}

/** 덮어쓰기를 허용한 필드(사용자가 시킨 것)와 나머지(에이전트가 정한 것)로 나눈다. */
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

/** 같은 에이전트의 같은 요청이면 같은 id. 저장은 됐는데 답을 기록하지 못했을 때 다시 온 요청이 가구를 두 번 만들지 않게 한다. */
async function registeredId({ agent, id }: Request): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['register', agent, id])))
  return `a${[...new Uint8Array(digest).subarray(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

function decode(data: string, type: string): Blob {
  const text = atob(data)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return new Blob([bytes], { type })
}

/**
 * 에이전트가 이 브라우저의 가구 라이브러리를 읽고 고치는 길(M2-14).
 * 라이브러리는 여러 집이 함께 쓰므로 집의 실행 취소에 넣지 않는다. 바꾸기 전 내용을 내역(library-log.ts)에 남겨
 * 사용자가 가구별로 되돌릴 수 있게 하고, 처리한 요청도 거기에 둔다. 이미 놓인 가구는 바꾸지 않는다.
 */
export class AgentLibrary implements LibraryConnection {
  private readonly host: LibraryHost
  private ledger: RequestLedger | null = null
  /** 바꾸는 일은 이 탭에서 하나씩 한다. 다른 탭과는 저장할 때 revision으로 가린다. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(host: LibraryHost) {
    this.host = host
  }

  /** 앞서 처리한 라이브러리 요청의 답 */
  async find(request: Request): Promise<ToolReply | null> {
    await this.queue.catch(() => {})
    return (await this.loadLedger()).find(request)
  }

  searchFurniture: LibraryConnection['searchFurniture'] = async ({ text, category, size, color, fits }) => {
    const items = await this.all()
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

  readFurniture: LibraryConnection['readFurniture'] = async (id) => {
    const stored = await reading(() => this.host.library.store.load(id))
    return stored ? entryOf(stored.item) : null
  }

  furnitureVersion: LibraryConnection['furnitureVersion'] = async (id, pick) => {
    const stored = await reading(() => this.host.library.store.load(id))
    if (!stored) throw new ConnectionError('FURNITURE_NOT_FOUND')
    const selection = pick(asLibrary(stored.item))
    try {
      return makeVersion(stored.item, selection)
    } catch (error) {
      if (error instanceof FurnitureError) throw new ConnectionError('FURNITURE_INVALID', undefined, furnitureReason(error, stored.item, selection))
      throw error
    }
  }

  mountElevation: LibraryConnection['mountElevation'] = (version, ceiling) => mountElevation(version, ceiling)

  registerFurniture: LibraryConnection['registerFurniture'] = (request, { name, category, sizing, change }, reply) => this.mutate(request, async () => {
    const id = await registeredId(request)
    const earlier = await reading(() => this.host.library.store.load(id))
    // 앞서 같은 요청으로 저장까지 했지만 답을 기록하지 못했다. 다시 만들지 않는다.
    if (earlier) return { reply: reply({ entry: entryOf(earlier.item), skipped: [] }), entry: null }
    const blank = createItem({ id, name, category, ...(sizing && { sizing }) }, { source: 'ai' })
    const { item, skipped } = update(blank, change, [])
    const info = await this.save(item, null)
    const result = reply({ entry: entryOf(item), skipped })
    return { reply: result, entry: this.entryFor(request, 'registered', null, item, info.revision, result) }
  })

  updateFurniture: LibraryConnection['updateFurniture'] = (request, id, step, reply) => this.mutate(request, () =>
    this.retry(id, async (stored) => {
      const { change, allow } = step(asLibrary(stored.item))
      const { item, skipped } = update(stored.item, change, allow)
      return { item, skipped, reply }
    }, request, 'updated'))

  addFurniturePhoto: LibraryConnection['addFurniturePhoto'] = (request, id, photo, primary, reply) => this.mutate(request, async () => {
    if (!photo.type.startsWith('image/') || photo.data.length > MAX_PHOTO_TEXT) throw new ConnectionError('PHOTO_INVALID', undefined, '이미지가 아니거나 너무 큽니다')
    if (!(await reading(() => this.host.library.store.load(id)))) throw new ConnectionError('FURNITURE_NOT_FOUND')
    let converted
    try {
      const { convertImageFile } = await import('@home-renderer/floorplan')
      converted = await convertImageFile(decode(photo.data, photo.type), { maxSide: PHOTO_SIDE })
    } catch (error) {
      throw new ConnectionError('PHOTO_INVALID', undefined, error instanceof Error && error.name === 'FloorplanImageError' ? error.message : '이 브라우저에서 열 수 없는 이미지입니다')
    }
    // 가구에 적어 저장할 때까지 쥔다. 그 전에 정리가 돌면 지워진다.
    const hold = this.host.assets.hold()
    try {
      const imageId = await this.host.assets.put(converted.blob, hold)
      const added = { imageId, width: converted.width, height: converted.height }
      return await this.retry(id, async (stored) => {
        const { item, skipped } = update(stored.item, { addPhotos: [added], ...(primary && { primaryPhoto: imageId }) }, [])
        if (!item.photos.some((p) => p.imageId === imageId)) throw new ConnectionError('PHOTO_INVALID', undefined, '이 가구에 더할 수 있는 사진 수를 넘었습니다')
        return { item, skipped, reply }
      }, request, 'photo')
    } finally {
      await hold.release()
    }
  })

  renderImage: LibraryConnection['renderImage'] = (request) => this.host.render(request)

  /** 저장된 가구를 다시 읽어 고치고 저장한다. 그사이 다른 곳에서 바뀌었으면 새로 읽어 다시 한다. */
  private async retry(
    id: string,
    act: (stored: StoredItem) => Promise<{ item: FurnitureItem; skipped: LibrarySaved['skipped']; reply: (saved: LibrarySaved) => ToolReply }>,
    request: Request, action: LogEntry['action'],
  ): Promise<{ reply: ToolReply; entry: LogEntry | null }> {
    for (let attempt = 0; ; attempt++) {
      const stored = await reading(() => this.host.library.store.load(id))
      if (!stored) throw new ConnectionError('FURNITURE_NOT_FOUND')
      const { item, skipped, reply } = await act(stored)
      if (JSON.stringify(item) === JSON.stringify(stored.item)) return { reply: reply({ entry: entryOf(item), skipped }), entry: null }
      try {
        const info = await this.save(item, stored.revision)
        const result = reply({ entry: entryOf(item), skipped })
        return { reply: result, entry: this.entryFor(request, action, stored.item, item, info.revision, result) }
      } catch (error) {
        if (!(error instanceof LibraryError && error.code === 'CONFLICT') || attempt >= RETRIES) throw error
      }
    }
  }

  private async save(item: FurnitureItem, base: string | null) {
    this.host.check()
    try {
      return await this.host.library.store.save(item, base)
    } catch (error) {
      if (isLibraryError(error, 'INVALID')) throw new ConnectionError('FURNITURE_INVALID', undefined, furnitureReasons.INVALID)
      if (isLibraryError(error, 'CONFLICT')) throw error
      if (error instanceof PlatformError) throw new ConnectionError('NOT_SAVED')
      throw error
    }
  }

  private entryFor(request: Request, action: LogEntry['action'], before: FurnitureItem | null, after: FurnitureItem, revision: string, reply: ToolReply): LogEntry {
    return {
      id: crypto.randomUUID(), at: Date.now(), agent: request.agent, action, furnitureId: after.id, name: after.name,
      before, revision, fields: changedFields(before, after), request, reply,
    }
  }

  /**
   * 요청을 한 번만 처리한다. 가구를 저장한 뒤 내역(요청과 답 포함)을 저장한다.
   * 내역 저장에 실패해도 가구는 바뀐 것이다. 같은 요청이 다시 오면 등록은 같은 id로 알아보고, 고치기는 다시 해도 결과가 같다.
   */
  private mutate(request: Request, work: () => Promise<{ reply: ToolReply; entry: LogEntry | null }>): Promise<Outcome> {
    this.host.check()
    const run = async (): Promise<Outcome> => {
      const ledger = await this.loadLedger()
      const earlier = ledger.find(request)
      if (earlier) return { reply: earlier, replayed: true }
      this.host.check()
      const { reply, entry } = await work()
      if (!entry) return { reply, replayed: false }
      ledger.once(request, () => ({ reply, changed: true }))
      try {
        await this.host.log.add(entry)
      } catch (error) {
        console.error(error)
      }
      // 내역을 저장한 뒤에 알려야 떠 있는 가구 창이 새 내역까지 읽는다.
      this.host.library.changed()
      this.host.onChanged(entry)
      return { reply, replayed: false }
    }
    const running = this.queue.then(run, run)
    this.queue = running.catch(() => {})
    return running
  }

  private async loadLedger(): Promise<RequestLedger> {
    if (this.ledger) return this.ledger
    const stored = await this.host.log.read().catch(() => ({ entries: [] as LogEntry[] }))
    this.ledger ??= new RequestLedger({ entries: 500, characters: 5_000_000 }, stored.entries.map(({ request, reply }) => ({ request, reply })))
    return this.ledger
  }

  /** 라이브러리 전체. 읽을 수 없는 가구는 빼고 찾는다. */
  private async all(): Promise<FurnitureItem[]> {
    const infos = await reading(() => this.host.library.store.list())
    const loaded = await Promise.all(infos.map(({ id }) => this.host.library.store.load(id).catch(() => undefined)))
    return loaded.flatMap((s) => (s ? [s.item] : []))
  }
}
