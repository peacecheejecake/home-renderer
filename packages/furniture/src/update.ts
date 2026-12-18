import type { Part } from '@home-renderer/scene-core'
import {
  FurnitureError, LIBRARY_LIMITS, axes, parseItem, trackedFields,
  type Axis, type FurnitureCategory, type FurnitureItem, type FurnitureOption, type LibraryPhoto, type Reference,
  type Rule, type SavedVariant, type ShapeKind, type SizingMode, type TrackedField, type UpdateOrigin,
} from './model.ts'

/**
 * 라이브러리 항목 고치기. 사용자가 정한 값은 AI나 문서 출처의 수정으로 덮어쓰지 않고 건너뛴 항목을 알린다(계획 M2-5의 10).
 *
 * 사용자 값의 판정은 장면과 같다: 값이 있는데 출처 기록이 없거나, 기록이 'user'(사용자가 일부러 비움)인 필드.
 * 치수는 치수마다 source로 판정한다.
 */

/** null은 비우기다. name처럼 비울 수 없는 필드에는 null이 없다. */
export interface ItemUpdate {
  name?: string
  category?: FurnitureCategory
  sizing?: SizingMode
  shape?: ShapeKind | null
  options?: FurnitureOption[]
  rules?: Rule[]
  variants?: SavedVariant[]
  references?: Reference[]
  parts?: Part[] | null
  color?: string | null
  primaryPhoto?: string | null
  link?: string | null
  note?: string | null
  mount?: 'floor' | 'wall'
  rug?: boolean
  /** 치수(mm). estimated를 빼면 false다. */
  size?: Partial<Record<Axis, { mm: number; estimated?: boolean } | null>>
  /** 사진 더하기. 이미 있는 사진은 다시 넣지 않는다. */
  addPhotos?: LibraryPhoto[]
  /** 사진 빼기(imageId). 사용자만 할 수 있다. */
  removePhotos?: string[]
}

export interface Skipped {
  /** 필드 이름, 치수는 'size.width'처럼, 사진은 'photos' */
  field: string
  reason: 'USER_VALUE' | 'USER_ONLY' | 'LIMIT'
}

export interface UpdateResult {
  item: FurnitureItem
  skipped: Skipped[]
}

/** 필드가 사용자가 정한 값인지 */
export function isUserValue(item: FurnitureItem, field: TrackedField): boolean {
  const record = item.provenance?.[field]
  if (record) return record.source === 'user'
  const value = (item as Record<string, unknown>)[field]
  // 빈 목록은 아무도 채우지 않은 것이다. 사용자가 일부러 비웠으면 'user' 기록이 있다.
  return value !== undefined && !(Array.isArray(value) && value.length === 0)
}

/**
 * 고친 항목과 건너뛴 필드. 결과는 형식을 검사하며 맞지 않으면 FurnitureError(INVALID)를 던진다.
 * 원래 항목은 바꾸지 않는다.
 */
export function applyUpdate(item: FurnitureItem, update: ItemUpdate, origin: UpdateOrigin = { source: 'user' }): UpdateResult {
  const next: FurnitureItem = structuredClone(item)
  const provenance: NonNullable<FurnitureItem['provenance']> = { ...item.provenance }
  const skipped: Skipped[] = []
  const byUser = origin.source === 'user'
  const record = byUser ? undefined
    : { source: origin.source, ...(origin.confidence !== undefined && { confidence: origin.confidence }) }

  const unknown = Object.keys(update).filter((k) =>
    !(trackedFields as readonly string[]).includes(k) && !['size', 'addPhotos', 'removePhotos'].includes(k))
  if (unknown.length > 0) throw new FurnitureError('INVALID', `고칠 수 없는 필드입니다: ${unknown.join(', ')}`)
  const fields = trackedFields.filter((k): k is TrackedField & keyof ItemUpdate => update[k as keyof ItemUpdate] !== undefined)
  for (const field of fields) {
    if (!byUser && isUserValue(item, field)) {
      skipped.push({ field, reason: 'USER_VALUE' })
      continue
    }
    const value = update[field]
    if (value === null || (byUser && Array.isArray(value) && value.length === 0)) {
      if (value === null) delete (next as Record<string, unknown>)[field]
      else (next as Record<string, unknown>)[field] = []
      // 사용자가 비운 필드는 기록을 남겨 AI가 다시 채우지 않게 한다.
      if (byUser) provenance[field] = { source: 'user' }
      else delete provenance[field]
    } else {
      ;(next as Record<string, unknown>)[field] = structuredClone(value)
      if (record) provenance[field] = record
      else delete provenance[field]
    }
  }

  if (update.size) {
    const size = { ...next.size }
    for (const axis of axes) {
      const value = update.size[axis]
      if (value === undefined) continue
      const key = `size.${axis}` as const
      const userCleared = size[axis] === undefined && provenance[key]?.source === 'user'
      if (!byUser && (size[axis]?.source === 'user' || userCleared)) {
        skipped.push({ field: key, reason: 'USER_VALUE' })
        continue
      }
      if (value === null) {
        delete size[axis]
        // 사용자가 비운 치수는 기록을 남겨 AI가 다시 채우지 않게 한다.
        if (byUser) provenance[key] = { source: 'user' }
      } else {
        size[axis] = { mm: value.mm, source: origin.source, estimated: value.estimated ?? false }
        delete provenance[key]
      }
    }
    next.size = size
  }

  if (update.removePhotos && update.removePhotos.length > 0) {
    if (byUser) {
      const removed = new Set(update.removePhotos)
      next.photos = next.photos.filter((p) => !removed.has(p.imageId))
      if (next.primaryPhoto !== undefined && removed.has(next.primaryPhoto)) {
        delete next.primaryPhoto
        delete provenance.primaryPhoto
      }
    } else {
      skipped.push({ field: 'photos', reason: 'USER_ONLY' })
    }
  }
  for (const photo of update.addPhotos ?? []) {
    if (next.photos.some((p) => p.imageId === photo.imageId)) continue
    if (next.photos.length >= LIBRARY_LIMITS.photos) {
      skipped.push({ field: 'photos', reason: 'LIMIT' })
      break
    }
    next.photos = [...next.photos, { ...photo }]
  }

  if (Object.keys(provenance).length > 0) next.provenance = provenance
  else delete next.provenance
  return { item: parseItem(next), skipped }
}

/** 사용자가 확인한 치수. 출처가 사용자가 되고 추정 표시가 없어진다. 없는 치수는 그대로다. */
export function confirmDimensions(item: FurnitureItem, which: readonly Axis[] = axes): FurnitureItem {
  const size = { ...item.size }
  for (const axis of which) {
    const d = size[axis]
    if (d) size[axis] = { mm: d.mm, source: 'user', estimated: false }
  }
  return parseItem({ ...item, size })
}
