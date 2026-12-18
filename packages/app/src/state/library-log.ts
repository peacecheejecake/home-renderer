import { parseItem, type FurnitureItem } from '@home-renderer/furniture'
import type { Request, ToolReply } from '@home-renderer/mcp'
import type { DocumentStore } from '@home-renderer/platform'
import type { Library } from './library.ts'
import { UserError } from './errors.ts'

/**
 * 에이전트가 가구 라이브러리를 바꾼 내역(계획 2.8, M2-14의 8). 라이브러리는 여러 집이 함께 쓰므로 집의 실행 취소에 넣지 않고,
 * 가구마다 바꾸기 전의 내용을 남겨 사용자가 직전 내용으로 되돌리게 한다.
 * 처리한 요청과 그 답도 여기에 둔다. 새로 고친 뒤에 같은 요청이 다시 와도 두 번 적용하지 않기 위해서다.
 */

/** 라이브러리 문서('furniture:'), 집 문서('home:')와 섞이지 않는 이름 */
export const LIBRARY_LOG = 'agent-library'
const FORMAT = 1
/** 남기는 내역의 수. 오래된 것부터 버린다. */
const MAX_ENTRIES = 100

export interface LogField {
  field: string
  from?: unknown
  to?: unknown
}

export interface LogEntry {
  id: string
  at: number
  agent: string
  /** registered: 등록, updated: 고침, photo: 사진 더하기 */
  action: 'registered' | 'updated' | 'photo'
  furnitureId: string
  /** 바꾼 뒤의 이름 */
  name: string
  /** 바꾸기 전. 새로 등록했으면 null */
  before: FurnitureItem | null
  /** 바꾼 뒤의 revision. 지금 저장된 것과 같아야 되돌린다(그 뒤에 바뀌었으면 되돌리지 않는다). */
  revision: string
  fields: LogField[]
  undone?: true
  request: Request
  reply: ToolReply
}

export interface LibraryLogData {
  entries: LogEntry[]
}

/** 읽을 수 없는 항목은 버린다. 내역이 망가져도 라이브러리와 에이전트 연결은 계속 쓸 수 있어야 한다. */
export function parseLog(data: unknown): LibraryLogData {
  const { format, entries } = (data ?? {}) as { format?: unknown; entries?: unknown }
  if (format !== FORMAT || !Array.isArray(entries)) return { entries: [] }
  const ok = entries.flatMap((raw): LogEntry[] => {
    const e = raw as Partial<LogEntry> | null
    if (!e || typeof e.id !== 'string' || typeof e.furnitureId !== 'string' || typeof e.revision !== 'string' || typeof e.at !== 'number'
      || typeof e.agent !== 'string' || !['registered', 'updated', 'photo'].includes(e.action as string) || !Array.isArray(e.fields)
      || typeof e.request?.id !== 'string' || typeof e.reply?.body?.message !== 'string') return []
    let before: FurnitureItem | null = null
    if (e.before !== null) {
      try { before = parseItem(e.before) } catch { return [] }
    }
    return [{ ...(e as LogEntry), before, name: typeof e.name === 'string' ? e.name : '' }]
  })
  return { entries: ok }
}

/** 내역이 쥔 사진. 되돌리면 다시 쓰게 되므로 정리(cleanup.ts)가 지우지 않게 한다. */
export const logImages = (data: unknown): string[] =>
  parseLog(data).entries.flatMap((e) => e.before?.photos.map((p) => p.imageId) ?? [])

/** 바뀐 필드와 짧은 이전·새 값. 목록 필드는 개수만 보인다. */
export function changedFields(before: FurnitureItem | null, after: FurnitureItem): LogField[] {
  const show = (value: unknown): unknown => {
    if (value === undefined) return undefined
    if (Array.isArray(value)) return `${value.length}개`
    if (value !== null && typeof value === 'object' && 'mm' in value) return `${(value as { mm: number }).mm}mm`
    if (typeof value === 'string' && value.length > 60) return `${value.slice(0, 60)}…`
    return value
  }
  const fields: LogField[] = []
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after)])
  for (const key of keys) {
    if (key === 'id' || key === 'provenance') continue
    if (key === 'size') {
      for (const axis of ['width', 'depth', 'height'] as const) {
        const [a, b] = [before?.size[axis], after.size[axis]]
        if (JSON.stringify(a) !== JSON.stringify(b)) fields.push({ field: `size.${axis}`, from: show(a), to: show(b) })
      }
      continue
    }
    const [a, b] = [(before as Record<string, unknown> | null)?.[key], (after as Record<string, unknown>)[key]]
    // 대표 사진은 화면이 사진으로 보여주도록 id를 자르지 않고 남긴다.
    const keep = key === 'primaryPhoto' ? (v: unknown) => v : show
    if (JSON.stringify(a) !== JSON.stringify(b)) fields.push({ field: key, from: keep(a), to: keep(b) })
  }
  return fields
}

/** 사람이 읽을 필드 이름 */
export const fieldNames: Record<string, string> = {
  name: '이름', category: '종류', sizing: '치수 방식', shape: '모양', options: '옵션', rules: '규칙', variants: '저장한 변형',
  references: '참고 치수', parts: '부품', color: '색', photos: '사진', primaryPhoto: '대표 사진', link: '링크', note: '비고',
  mount: '설치', rug: '깔개', 'size.width': '너비', 'size.depth': '깊이', 'size.height': '높이',
}

/** 내역 문서 하나. 같은 문서를 여러 탭이 고칠 수 있어 revision으로 저장하고, 부딪히면 다시 읽는다. */
export class LibraryLog {
  private readonly documents: DocumentStore

  constructor(documents: DocumentStore) {
    this.documents = documents
  }

  async read(): Promise<LibraryLogData & { revision: string | null }> {
    const stored = await this.documents.load(LIBRARY_LOG)
    return { ...parseLog(stored?.data), revision: stored?.revision ?? null }
  }

  /** change로 고친 내역을 저장한다. 다른 탭과 부딪히면 새로 읽어 다시 한다. */
  async update(change: (entries: LogEntry[]) => LogEntry[]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const { entries, revision } = await this.read()
      const next = change(entries).slice(-MAX_ENTRIES)
      try {
        await this.documents.save(LIBRARY_LOG, { format: FORMAT, entries: next }, revision)
        return
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'CONFLICT' || attempt >= 4) throw error
      }
    }
  }

  add(entry: LogEntry): Promise<void> {
    return this.update((entries) => [...entries, entry])
  }
}

/** 그 가구의 내역 중 지금 되돌릴 수 있는 것(가장 최근이고 되돌리지 않은 것) */
export function revertible(entries: readonly LogEntry[]): Set<string> {
  const latest = new Map<string, LogEntry>()
  for (const entry of entries) latest.set(entry.furnitureId, entry)
  return new Set([...latest.values()].filter((e) => !e.undone).map((e) => e.id))
}

/**
 * 에이전트가 바꾸기 전의 내용으로 되돌린다. 새로 등록한 가구면 라이브러리에서 지운다.
 * 그 뒤에 사용자나 다른 곳이 그 가구를 바꿨으면 그 변경을 잃지 않도록 되돌리지 않는다. 놓인 가구는 바뀌지 않는다.
 */
export async function revertEntry(log: LibraryLog, library: Library, entryId: string): Promise<void> {
  const { entries } = await log.read()
  const entry = entries.find((e) => e.id === entryId)
  if (!entry || !revertible(entries).has(entryId)) throw new UserError('이미 되돌렸거나 더 최근에 바뀐 내역이 있어 되돌릴 수 없습니다.')
  let current
  try {
    current = await library.store.load(entry.furnitureId)
  } catch {
    current = undefined
  }
  if ((current?.revision ?? null) !== entry.revision) {
    throw new UserError('그 뒤에 이 가구가 다시 바뀌어 되돌리지 않았습니다. 가구를 열어 직접 고쳐 주세요.')
  }
  if (entry.before === null) await library.store.delete(entry.furnitureId)
  else await library.store.save(entry.before, entry.revision)
  try {
    await log.update((list) => list.map((e) => (e.id === entryId ? { ...e, undone: true as const } : e)))
  } finally {
    // 내역을 고친 뒤에 알려야 화면이 되돌린 표시까지 읽는다.
    library.changed()
  }
}
