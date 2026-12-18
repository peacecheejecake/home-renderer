import {
  applyChanges, createId, furnitureVersionId, invertChanges, type Actor, type Change, type FurnitureVersion, type Scene,
} from '@home-renderer/scene-core'
import { ConnectionError, RequestLedger, type HomeConnection, type HomeState, type Request } from './connection.ts'
import type { MemoConnection, MemoRecord } from './memos.ts'
import { AXES, type ImageRequest, type ItemChange, type LibraryEntry, type LibraryItem, type LibrarySaved, type Skipped } from './library.ts'

interface Step {
  id: string
  label: string
  actor: Actor
  inverse: Change[]
}
interface Stored {
  id: string
  name: string
  scene: Scene
  steps: Step[]
}

/** 메모리에만 있는 집. 시험에 쓰고, 다른 구현의 본보기로 삼는다. */
export class MemoryConnection implements HomeConnection {
  readonly #homes = new Map<string, Stored>()
  readonly ledger: RequestLedger
  readOnly = false
  /** 라이브러리. 시험이 직접 넣고 본다. */
  readonly library = new Map<string, LibraryItem>()
  /** 마지막으로 그린 이미지의 요청 */
  lastImage: ImageRequest | null = null
  /** 메모. 열쇠는 집과 메모 id. 시험이 직접 넣고 본다. */
  readonly memos = new Map<string, MemoRecord>()
  /** 메모의 시각 */
  now: () => number = Date.now

  constructor(ledger = new RequestLedger()) { this.ledger = ledger }

  add(name: string, scene: Scene, id = createId()): string {
    this.#homes.set(id, { id, name, scene, steps: [] })
    return id
  }

  /** 앱에서 사용자가 고친 것 */
  editAsUser(homeId: string, make: (scene: Scene) => Change[], label = '사용자 편집') {
    const home = this.#get(homeId)
    this.#apply(home, createId(), label, { type: 'user' }, make(home.scene))
  }

  state(homeId: string): HomeState { return stateOf(this.#get(homeId)) }

  async listHomes() {
    return [...this.#homes.values()].map(({ id, name, scene }) => ({ id, name, rooms: Object.keys(scene.rooms).length }))
  }

  async readHome(homeId: string) {
    const home = this.#homes.get(homeId)
    return home ? stateOf(home) : null
  }

  findRequest: HomeConnection['findRequest'] = async (request) => this.ledger.find(request)

  createHome: HomeConnection['createHome'] = async (request, { name, scene }, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const used = new Set([...this.#homes.values()].map((h) => h.name))
      let unique = name
      for (let n = 2; used.has(unique); n++) unique = `${name} ${n}`
      return { reply: reply(this.state(this.add(unique, scene))), changed: true }
    })
  }

  renameHome: HomeConnection['renameHome'] = async (request, homeId, name, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const home = this.#get(homeId)
      home.name = name
      return { reply: reply(stateOf(home)), changed: true }
    })
  }

  edit: HomeConnection['edit'] = async (request, homeId, step) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const home = this.#get(homeId)
      const { batch, reply } = step(stateOf(home))
      if (batch) this.#apply(home, batch.id, batch.label, batch.actor, batch.changes)
      return { reply, changed: batch !== null }
    })
  }

  undo: HomeConnection['undo'] = async (request, homeId, batchId, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const home = this.#get(homeId)
      const before = stateOf(home)
      if (before.lastBatch?.id !== batchId) throw new ConnectionError('NOT_LAST_BATCH')
      home.scene = applyChanges(home.scene, home.steps.pop()!.inverse)
      return { reply: reply(before, stateOf(home)), changed: true }
    })
  }

  // ---- 라이브러리: 시험용으로 줄인 구현. 실제 계산(규칙, 범위, 검색)은 app이 furniture로 한다. ----

  /** 사용자가 등록한 가구처럼 넣는다(출처 기록이 없으면 사용자 값). */
  addFurniture(item: Partial<LibraryItem> & Pick<LibraryItem, 'id' | 'name'>) {
    this.library.set(item.id, { category: 'other', sizing: 'fixed', size: {}, options: [], rules: [], variants: [], references: [], photos: [], mount: 'floor', rug: false, ...item })
  }

  searchFurniture: HomeConnection['searchFurniture'] = async ({ text, category }) => ({
    hits: [...this.library.values()].filter((i) => (text === undefined || i.name.includes(text)) && (category === undefined || i.category === category)).map((i) => ({ entry: entryOf(i) })),
    incomplete: 0,
  })

  readFurniture: HomeConnection['readFurniture'] = async (id) => {
    const item = this.library.get(id)
    return item ? entryOf(item) : null
  }

  furnitureVersion: HomeConnection['furnitureVersion'] = async (id, pick) => {
    const item = this.library.get(id)
    if (!item) throw new ConnectionError('FURNITURE_NOT_FOUND')
    const selection = pick(item)
    const size: Record<string, number | undefined> = Object.fromEntries(AXES.map((a) => [a, item.size[a]?.mm]))
    for (const option of item.options) {
      const value = selection[option.id]
      if (value === undefined) continue
      if (option.type === 'dimension' || option.type === 'range') size[option.axis] = value as number
      if (option.type === 'module') size.width = (value as number) * option.width
    }
    const missing = AXES.filter((a) => size[a] === undefined)
    if (missing.length > 0) throw new ConnectionError('FURNITURE_INVALID', undefined, `빠진 치수: ${missing.join(', ')}`)
    const content = {
      furnitureId: item.id, name: item.name, category: item.category,
      options: item.options.filter((o) => selection[o.id] !== undefined).map((o) => ({ name: o.name, value: String(o.type === 'choice' ? o.values.find((v) => v.id === selection[o.id])?.name : selection[o.id]) })),
      size: { width: size.width!, depth: size.depth!, height: size.height! },
      estimated: { width: false, depth: false, height: false }, mount: item.mount, rug: item.rug,
    }
    return { id: furnitureVersionId(content), ...content } satisfies FurnitureVersion
  }

  mountElevation(version: FurnitureVersion, ceiling: number) {
    return version.mount === 'wall' ? Math.max(0, Math.min(1400 - version.size.height / 2, ceiling - version.size.height)) : 0
  }

  registerFurniture: HomeConnection['registerFurniture'] = async (request, { name, category, sizing, change }, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const id = `agent-${request.id}`
      const item: LibraryItem = {
        id, name, category, sizing: sizing ?? 'fixed', size: {}, options: [], rules: [], variants: [], references: [], photos: [], mount: 'floor', rug: false,
        provenance: { name: { source: 'ai' }, category: { source: 'ai' }, sizing: { source: 'ai' }, mount: { source: 'document', confidence: 0 }, rug: { source: 'document', confidence: 0 } },
      }
      const saved = applyChange(item, change, [])
      this.library.set(id, saved.entry.item)
      return { reply: reply(saved), changed: true }
    })
  }

  updateFurniture: HomeConnection['updateFurniture'] = async (request, id, step, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const item = this.library.get(id)
      if (!item) throw new ConnectionError('FURNITURE_NOT_FOUND')
      const { change, allow } = step(item)
      const saved = applyChange(item, change, allow)
      const changed = JSON.stringify(saved.entry.item) !== JSON.stringify(item)
      this.library.set(id, saved.entry.item)
      return { reply: reply(saved), changed }
    })
  }

  addFurniturePhoto: HomeConnection['addFurniturePhoto'] = async (request: Request, id, photo, primary, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const item = this.library.get(id)
      if (!item) throw new ConnectionError('FURNITURE_NOT_FOUND')
      const imageId = `image-${photo.bytes}-${photo.data.length}`
      const saved = applyChange(item, { addPhotos: [{ imageId, width: 1, height: 1 }], ...(primary && { primaryPhoto: imageId }) }, [])
      this.library.set(id, saved.entry.item)
      return { reply: reply(saved), changed: true }
    })
  }

  renderImage: HomeConnection['renderImage'] = async (request) => {
    this.lastImage = request
    // 1×1 PNG
    return { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', mimeType: 'image/png', width: 1, height: 1 }
  }

  // ---- 메모: 시험용 구현. 앱과 서버는 memo 모듈의 저장소로 구현한다. ----

  /** 사람이 앱에서 쓴 메모처럼 넣는다. */
  addMemo(memo: Omit<MemoRecord, 'createdAt' | 'updatedAt' | 'done' | 'author'> & Partial<MemoRecord>) {
    const at = this.now()
    const record: MemoRecord = { done: false, author: { id: 'user', name: '사용자' }, createdAt: at, updatedAt: at, ...memo }
    this.memos.set(memoKey(record.homeId, record.id), record)
    return record
  }

  listMemos: NonNullable<MemoConnection['listMemos']> = async (homeId) => {
    this.#get(homeId)
    return [...this.memos.values()].filter((m) => m.homeId === homeId).map((m) => copy(m))
  }

  createMemo: NonNullable<MemoConnection['createMemo']> = async (request, memo, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      this.#get(memo.homeId)
      const key = memoKey(memo.homeId, memo.id)
      const stored = this.memos.get(key)
      if (stored) {
        if (stored.text !== memo.text || JSON.stringify(stored.target) !== JSON.stringify(memo.target)) throw new ConnectionError('REQUEST_REUSED')
        return { reply: reply(copy(stored)), changed: true }
      }
      if ([...this.memos.values()].filter((m) => m.homeId === memo.homeId).length >= MEMO_LIMIT) throw new ConnectionError('MEMO_LIMIT')
      const at = this.now()
      const record: MemoRecord = { ...memo, done: false, author: null, createdAt: at, updatedAt: at }
      this.memos.set(key, record)
      return { reply: reply(copy(record)), changed: true }
    })
  }

  updateMemo: NonNullable<MemoConnection['updateMemo']> = async (request, homeId, memoId, change, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const memo = this.#memo(homeId, memoId)
      if (change.expectText !== undefined && memo.text !== change.expectText) throw new ConnectionError('MEMO_CONFLICT')
      const next = {
        ...memo, ...(change.text !== undefined && { text: change.text }),
        ...(change.target !== undefined && { target: change.target, place: change.place ?? null }), updatedAt: this.now(),
      }
      this.memos.set(memoKey(homeId, memoId), next)
      return { reply: reply(copy(next)), changed: true }
    })
  }

  setMemoDone: NonNullable<MemoConnection['setMemoDone']> = async (request, homeId, memoId, done, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const memo = this.#memo(homeId, memoId)
      const next = memo.done === done ? memo : { ...memo, done, updatedAt: this.now() }
      this.memos.set(memoKey(homeId, memoId), next)
      return { reply: reply(copy(next)), changed: true }
    })
  }

  #memo(homeId: string, memoId: string): MemoRecord {
    this.#get(homeId)
    const memo = this.memos.get(memoKey(homeId, memoId))
    if (!memo) throw new ConnectionError('MEMO_NOT_FOUND')
    return memo
  }

  #get(homeId: string): Stored {
    const home = this.#homes.get(homeId)
    if (!home) throw new ConnectionError('HOME_NOT_FOUND')
    return home
  }

  #checkWritable() { if (this.readOnly) throw new ConnectionError('READ_ONLY') }

  #apply(home: Stored, id: string, label: string, actor: Actor, changes: readonly Change[]) {
    home.steps.push({ id, label, actor, inverse: invertChanges(home.scene, changes) })
    home.scene = applyChanges(home.scene, changes)
  }
}

/** memo의 MEMO_BACKUP_LIMIT와 같은 한 집의 메모 수 한도 */
const MEMO_LIMIT = 5000
const memoKey = (homeId: string, id: string) => JSON.stringify([homeId, id])

function stateOf({ id, name, scene, steps }: Stored): HomeState {
  const last = steps.at(-1)
  return { id, name, scene, lastBatch: last?.actor.type === 'agent' ? { id: last.id, label: last.label, actor: last.actor } : null }
}

function entryOf(item: LibraryItem): LibraryEntry {
  const defined = new Set(item.options.flatMap((o) => (o.type === 'choice' ? [] : [o.type === 'module' ? 'width' : o.axis])))
  return { item, missing: AXES.filter((a) => !item.size[a] && !defined.has(a)), unusual: [], problems: [] }
}

/** 사용자 값(출처 기록 없이 값이 있음)은 허용한 필드만 바꾼다. 허용한 필드는 사용자 값이 된다. */
function applyChange(item: LibraryItem, change: ItemChange, allow: readonly string[]): LibrarySaved {
  const next = JSON.parse(JSON.stringify(item)) as LibraryItem & Record<string, unknown>
  const provenance = { ...item.provenance }
  const skipped: Skipped[] = []
  const isUser = (field: string) => {
    const value = (item as unknown as Record<string, unknown>)[field]
    return provenance[field] ? provenance[field]!.source === 'user' : value !== undefined && !(Array.isArray(value) && value.length === 0)
  }
  for (const [field, value] of Object.entries(change)) {
    if (field === 'size' || field === 'addPhotos') continue
    const allowed = allow.includes(field)
    if (isUser(field) && !allowed) { skipped.push({ field, reason: 'USER_VALUE' }); continue }
    if (value === null) delete next[field]
    else next[field] = JSON.parse(JSON.stringify(value))
    if (allowed) delete provenance[field]
    else provenance[field] = { source: 'ai' }
  }
  for (const [axis, value] of Object.entries(change.size ?? {}) as [typeof AXES[number], { mm: number; estimated?: boolean } | null][]) {
    const allowed = allow.includes(`size.${axis}`)
    if (item.size[axis]?.source === 'user' && !allowed) { skipped.push({ field: `size.${axis}`, reason: 'USER_VALUE' }); continue }
    if (value === null) delete next.size[axis]
    else next.size[axis] = { mm: value.mm, source: allowed ? 'user' : 'ai', estimated: value.estimated ?? false }
  }
  for (const photo of change.addPhotos ?? []) if (!next.photos.some((p) => p.imageId === photo.imageId)) next.photos.push(photo)
  next.provenance = provenance
  return { entry: entryOf(next), skipped }
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
