import {
  LIBRARY_FORMAT, fromLibraryDocument, isLibraryError, toLibraryDocument, type FurnitureItem, type LibraryStore, type StoredItem,
} from '@home-renderer/furniture'
import type { AssetStore } from '@home-renderer/platform'
import { createId } from '@home-renderer/scene-core'
import { collectImages, readContainerHeader, readContainerImages, usedSizes, writeContainer } from './container.ts'
import { UserError } from './errors.ts'

/**
 * 라이브러리 내보내기 파일. 모양은 container.ts를 따르고, 머리말은 { format, items, images }다.
 * 항목은 저장소의 문서와 같은 형식(LIBRARY_FORMAT)으로 검사한다. 브라우저 저장소가 지워져도 이 파일로 되살린다.
 */
const MAGIC = 'HOMELIB1'
export const LIBRARY_FILE_EXTENSION = '.homelibrary'
/** 한 파일에 넣는 가구의 수. 라이브러리 300개를 넉넉히 넘는다. */
export const MAX_FILE_ITEMS = 2000

const damaged = (cause?: unknown) => new UserError('파일이 손상되었거나 이 앱의 라이브러리 파일이 아닙니다.', { cause })

/** 사진을 rename으로 바꾼 가구. null이면 그 사진을 뺀다. */
function renamePhotos(item: FurnitureItem, rename: (id: string) => string | null): FurnitureItem {
  const photos = item.photos.flatMap((p) => {
    const imageId = rename(p.imageId)
    return imageId === null ? [] : [{ ...p, imageId }]
  })
  const primary = item.primaryPhoto === undefined ? undefined : rename(item.primaryPhoto)
  const { primaryPhoto: _, ...rest } = item
  return { ...rest, photos, ...(primary !== null && primary !== undefined && { primaryPhoto: primary }) }
}

/** 가구들을 사진까지 파일 하나로 만든다. 저장소에서 찾지 못한 사진은 빼고 그 수를 알린다. */
export async function createLibraryFile(
  items: readonly FurnitureItem[], getImage: (id: string) => Promise<Blob | undefined>,
): Promise<{ file: Blob; missing: number }> {
  if (items.length > MAX_FILE_ITEMS) throw new UserError(`가구가 ${MAX_FILE_ITEMS}개를 넘어 파일 하나로 내보낼 수 없습니다.`)
  const images = await collectImages(items.flatMap((item) => item.photos.map((p) => p.imageId)), getImage)
  const complete = items.map((item) => toLibraryDocument(
    images.missing.size > 0 ? renamePhotos(item, (id) => (images.missing.has(id) ? null : id)) : item,
  ).item)
  const file = writeContainer(MAGIC, { format: LIBRARY_FORMAT, items: complete }, images, '사진이 너무 많아 파일 하나로 내보낼 수 없습니다.')
  return { file, missing: images.missing.size }
}

/** 라이브러리 파일을 읽고 검사한다. 저장소는 건드리지 않는다. 맞지 않으면 UserError를 던진다. */
export async function readLibraryFile(
  file: Blob, decode: (image: Blob) => Promise<{ width: number; height: number }>,
): Promise<{ items: FurnitureItem[]; images: Map<string, Blob> }> {
  const header = await readContainerHeader(file, MAGIC, damaged)
  const { format, items } = header
  if (typeof format === 'number' && format > LIBRARY_FORMAT) throw new UserError('더 새로운 버전의 앱에서 만든 파일이라 열 수 없습니다.')
  if (!Array.isArray(items) || items.length > MAX_FILE_ITEMS) throw damaged()
  const parsed: FurnitureItem[] = []
  const ids = new Set<string>()
  for (const raw of items) {
    const id = (raw as { id?: unknown } | null)?.id
    if (typeof id !== 'string' || ids.has(id)) throw damaged()
    ids.add(id)
    try {
      parsed.push(fromLibraryDocument({ format, item: raw }, id))
    } catch (cause) {
      if (isLibraryError(cause, 'NEWER_FORMAT')) throw new UserError('더 새로운 버전의 앱에서 만든 파일이라 열 수 없습니다.', { cause })
      throw damaged(cause)
    }
  }
  const images = await readContainerImages(file, MAGIC, header, usedSizes(parsed.flatMap((item) => item.photos)), decode, damaged)
  return { items: parsed, images }
}

/** 파일의 가구 하나를 어떻게 할지. 같은 id가 이미 있을 때만 묻는다. */
export type ImportChoice = 'mine' | 'theirs' | 'both'

export interface ImportPlan {
  /** 사진 id를 이 저장소의 것으로 바꾼 가구 */
  items: FurnitureItem[]
  /** 같은 id의 가구가 이미 있고 내용이 다른 것. 파일의 가구와 지금 저장된 가구 */
  clashes: { theirs: FurnitureItem; mine: StoredItem }[]
  /** 내용까지 같아 넘어갈 가구의 수 */
  same: number
  /** 사진을 쥐고 있다. 다 쓰면 놓는다. */
  release(): Promise<void>
}

const sameContent = (a: FurnitureItem, b: FurnitureItem) => JSON.stringify(toLibraryDocument(a)) === JSON.stringify(toLibraryDocument(b))

/**
 * 읽은 파일의 사진을 저장하고, 이미 있는 가구와 겹치는지 본다. 가구는 아직 저장하지 않는다.
 * 사진은 가구를 저장할 때까지 정리가 지우지 않도록 쥔다. 다 쓰면 release를 부른다.
 */
export async function prepareImport(
  assets: AssetStore, store: LibraryStore, read: { items: FurnitureItem[]; images: Map<string, Blob> },
): Promise<ImportPlan> {
  const hold = assets.hold()
  try {
    const ids = new Map<string, string>()
    // 파일에 적힌 id는 믿지 않고 저장소가 내용으로 만든 id로 바꾼다.
    for (const [old, blob] of read.images) ids.set(old, await assets.put(blob, hold))
    const items = read.items.map((item) => renamePhotos(item, (id) => ids.get(id)!))
    const clashes: ImportPlan['clashes'] = []
    let same = 0
    const fresh: FurnitureItem[] = []
    for (const item of items) {
      const mine = await store.load(item.id).catch((error: unknown) => {
        // 손상된 가구와 같은 id면 묻지 않고 덮어쓰지도 않는다. 파일의 가구는 새 id로 둔다.
        if (isLibraryError(error)) return 'broken' as const
        throw error
      })
      if (mine === 'broken') fresh.push({ ...item, id: createId() })
      else if (!mine) fresh.push(item)
      else if (sameContent(mine.item, item)) same += 1
      else clashes.push({ theirs: item, mine })
    }
    return { items: fresh, clashes, same, release: () => hold.release() }
  } catch (error) {
    await hold.release()
    throw error
  }
}

export interface ImportResult {
  added: number
  replaced: number
  kept: number
  /** 그사이 다른 곳에서 바뀌어 바꾸지 않은 가구의 이름 */
  conflicts: string[]
}

/** 고른 대로 저장한다. 'theirs'도 고른 뒤 그사이 바뀌었으면 덮어쓰지 않고 알린다. */
export async function applyImport(
  store: LibraryStore, plan: Pick<ImportPlan, 'items' | 'clashes'>, choices: ReadonlyMap<string, ImportChoice>,
): Promise<ImportResult> {
  const result: ImportResult = { added: 0, replaced: 0, kept: 0, conflicts: [] }
  for (const item of plan.items) {
    try {
      await store.save(item, null)
      result.added += 1
    } catch (error) {
      if (!isLibraryError(error, 'CONFLICT')) throw error
      result.conflicts.push(item.name)
    }
  }
  for (const { theirs, mine } of plan.clashes) {
    const choice = choices.get(theirs.id) ?? 'mine'
    if (choice === 'mine') {
      result.kept += 1
      continue
    }
    try {
      if (choice === 'theirs') {
        await store.save(theirs, mine.revision)
        result.replaced += 1
      } else {
        await store.save({ ...theirs, id: createId() }, null)
        result.added += 1
      }
    } catch (error) {
      if (!isLibraryError(error, 'CONFLICT')) throw error
      result.conflicts.push(theirs.name)
    }
  }
  return result
}
