import { furnitureItemSchema, type FurnitureItem } from './model.ts'

/**
 * 라이브러리 저장소(계획 2.9의 3). 가구 하나를 문서 하나로 저장한다. 서버에서는 행 하나가 된다.
 * 브라우저 구현은 documentLibraryStore에 platform의 문서 저장소를 넣어 만든다(furniture는 platform을 참조하지 않는다).
 * M3의 서버 구현은 같은 인터페이스를 따르고 testing의 libraryStoreContract를 통과해야 한다.
 */

export interface LibraryEntryInfo {
  /** 가구의 id */
  id: string
  /** 저장할 때마다 바뀌는 값. 같은지만 비교한다. */
  revision: string
  /** 마지막으로 저장한 시각(epoch ms) */
  updatedAt: number
}

export interface StoredItem extends LibraryEntryInfo {
  item: FurnitureItem
}

export interface LibraryStore {
  /** 저장된 모든 가구. 내용은 읽지 않는다. 순서는 정해져 있지 않다. */
  list(): Promise<LibraryEntryInfo[]>
  /** 없으면 undefined. 저장된 내용이 형식에 맞지 않으면 LibraryError(DAMAGED). */
  load(id: string): Promise<StoredItem | undefined>
  /**
   * 부른 시점의 item을 저장한다. 형식에 맞지 않으면 아무것도 저장하지 않고 LibraryError(INVALID).
   * base는 이 편집의 바탕이 된 revision이고 새 가구는 null이다. 저장된 것이 그 뒤에 바뀌었거나 지워졌으면
   * LibraryError(CONFLICT)이며 저장된 내용은 그대로다.
   *
   * 서로 다른 연결(다른 탭, 다른 기기)이 같은 base로 동시에 저장하면 정확히 하나만 성공하고 나머지는 CONFLICT다.
   * 같은 연결에서 앞선 저장이 끝나기 전에 같은 base로 겹쳐 부른 저장은 정하지 않는다. 구현에 따라 모두 성공해
   * 마지막에 부른 내용이 남거나(platform 문서 저장소), 하나만 성공하고 나머지가 CONFLICT다. 어느 쪽이든
   * 성공한 저장 중 하나의 내용이 남는다. 부르는 쪽은 두 경우를 모두 다루거나, 앞선 저장을 기다린 뒤 그 revision으로 저장한다.
   */
  save(item: FurnitureItem, base: string | null): Promise<LibraryEntryInfo>
  /** 없는 가구를 지워도 성공한다. */
  delete(id: string): Promise<void>
}

export type LibraryErrorCode =
  /** 바탕이 된 revision이 그사이 바뀌었거나 지워졌다. */
  | 'CONFLICT'
  /** 저장하려는 가구가 형식에 맞지 않는다. */
  | 'INVALID'
  /** 저장된 내용이 형식에 맞지 않는다. */
  | 'DAMAGED'
  /** 더 새로운 앱이 저장한 형식이다. */
  | 'NEWER_FORMAT'

/** 저장소 자체의 오류(공간 부족, 막힘, 네트워크)는 구현의 오류를 그대로 던진다. 앱이 집 저장과 같은 방식으로 다룬다. */
export class LibraryError extends Error {
  readonly code: LibraryErrorCode
  constructor(code: LibraryErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'LibraryError'
    this.code = code
  }
}

export const isLibraryError = (error: unknown, code?: LibraryErrorCode): error is LibraryError =>
  error instanceof LibraryError && (code === undefined || error.code === code)

/** 저장 문서의 형식 번호. 항목의 필수 필드를 바꾸면 올리고 읽을 때 변환한다. */
export const LIBRARY_FORMAT = 1

/** 저장할 문서. 저장 전에 형식을 검사하고 깊이 복사한다. */
export function toLibraryDocument(item: FurnitureItem): { format: number; item: FurnitureItem } {
  const parsed = furnitureItemSchema.safeParse(item)
  if (!parsed.success) {
    throw new LibraryError('INVALID', `저장할 수 없는 가구입니다: ${parsed.error.issues[0]?.message ?? ''}`)
  }
  return { format: LIBRARY_FORMAT, item: structuredClone(parsed.data) }
}

/** 저장된 문서에서 가구를 꺼낸다. */
export function fromLibraryDocument(data: unknown, id: string): FurnitureItem {
  const format = (data as { format?: unknown } | null)?.format
  if (typeof format === 'number' && format > LIBRARY_FORMAT) {
    throw new LibraryError('NEWER_FORMAT', `가구 ${id}는 더 새로운 앱이 저장했습니다. 앱을 새로 고쳐 주세요`)
  }
  const parsed = furnitureItemSchema.safeParse((data as { item?: unknown } | null)?.item)
  if (format !== LIBRARY_FORMAT || !parsed.success || parsed.data.id !== id) {
    throw new LibraryError('DAMAGED', `가구 ${id}의 저장된 내용이 손상됐습니다`, parsed.success ? {} : { cause: parsed.error })
  }
  return parsed.data
}

/** 시험과 저장소가 막힌 환경에서 쓰는 메모리 구현. 다른 탭과 나누지 않는다. */
export function createMemoryLibraryStore(): LibraryStore {
  const items = new Map<string, { info: LibraryEntryInfo; body: string }>()
  let counter = 0
  return {
    async list() {
      return Array.from(items.values(), ({ info }) => ({ ...info }))
    },
    async load(id) {
      const stored = items.get(id)
      return stored && { ...stored.info, item: fromLibraryDocument(JSON.parse(stored.body), id) }
    },
    async save(item, base) {
      const body = JSON.stringify(toLibraryDocument(item))
      await Promise.resolve()
      if ((items.get(item.id)?.info.revision ?? null) !== base) {
        throw new LibraryError('CONFLICT', `가구 ${item.id}가 그사이 다른 곳에서 바뀌었습니다`)
      }
      const info = { id: item.id, revision: `m${++counter}`, updatedAt: Date.now() }
      items.set(item.id, { info, body })
      return { ...info }
    },
    async delete(id) {
      items.delete(id)
    },
  }
}

/**
 * 문서 저장소의 모양. platform의 DocumentStore가 그대로 맞는다.
 * save는 base가 다르면 code가 'CONFLICT'인 오류로 실패해야 한다.
 */
export interface DocumentStoreLike {
  load(name: string): Promise<{ revision: string; updatedAt: number; data: unknown } | undefined>
  save(name: string, data: unknown, base: string | null): Promise<{ revision: string; updatedAt: number }>
  list(): Promise<{ name: string; revision: string; updatedAt: number }[]>
  delete(name: string): Promise<void>
}

/** 문서 이름의 앞부분. 집 문서('home:')와 섞이지 않는다. */
export const LIBRARY_PREFIX = 'furniture:'

const isConflict = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'CONFLICT'

/**
 * 문서 저장소 위의 라이브러리. 브라우저에서는 platform의 IndexedDB 문서 저장소를 넣는다.
 * 같은 저장소의 다른 문서는 건드리지 않는다. 충돌은 LibraryError(CONFLICT)로 바꾸고, 그 밖의 저장소 오류는 그대로 던진다.
 */
export function documentLibraryStore(documents: DocumentStoreLike, prefix = LIBRARY_PREFIX): LibraryStore {
  return {
    async list() {
      return (await documents.list())
        .filter(({ name }) => name.startsWith(prefix))
        .map(({ name, revision, updatedAt }) => ({ id: name.slice(prefix.length), revision, updatedAt }))
    },
    async load(id) {
      const stored = await documents.load(prefix + id)
      return stored && { id, revision: stored.revision, updatedAt: stored.updatedAt, item: fromLibraryDocument(stored.data, id) }
    },
    async save(item, base) {
      const document = toLibraryDocument(item)
      try {
        const { revision, updatedAt } = await documents.save(prefix + document.item.id, document, base)
        return { id: document.item.id, revision, updatedAt }
      } catch (error) {
        if (isConflict(error)) throw new LibraryError('CONFLICT', `가구 ${item.id}가 그사이 다른 곳에서 바뀌었습니다`, { cause: error })
        throw error
      }
    },
    async delete(id) {
      await documents.delete(prefix + id)
    },
  }
}
