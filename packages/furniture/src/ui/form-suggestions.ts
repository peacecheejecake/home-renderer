import { FurnitureError, DEFAULT_VALUE, axes, createItem, type FurnitureItem, type LibraryPhoto } from '../model.ts'
import {
  applyLibrarySuggestions, libraryFieldUpdate, reviewLibrarySuggestions,
  type LibraryField, type LibrarySuggestionResult, type LibrarySuggestions,
} from '../suggestions.ts'
import { applyUpdate, confirmDimensions, type ItemUpdate } from '../update.ts'
import { draftUpdate, type Draft } from './draft.ts'

/**
 * 등록·수정 양식에 AI·문서 제안을 넣는 부분(M4-10b 스크린샷 읽기, 뒤의 M4-11·M4-12도 쓴다).
 *
 * 양식은 저장할 때 바탕 항목과 다른 필드만 사용자 값으로 넣는다(draftUpdate). 제안 값을 양식에만 넣으면 저장할 때
 * 사용자 값이 되어 '확인 필요'가 사라진다. 그래서 사용자 값이 아닌 필드에 고른 제안은 바탕 항목에 그 출처로 얹고(fills),
 * 양식에도 같은 값을 넣는다. 저장하면 바탕과 같은 그 필드는 손대지 않은 것으로 보여 제안의 출처가 남는다.
 * 사용자가 그 뒤 값을 고치면 바탕과 달라져 사용자 값이 된다.
 */

/** 바탕 항목에 얹은 제안 값 하나 */
export interface FormFill {
  field: LibraryField
  value: unknown
  source: 'ai' | 'document'
  confidence?: number
}

/**
 * 아직 저장하지 않은 새 가구의 바탕. 이름도 기본값(사용자 값 아님)으로 둔다.
 * 그래야 아무것도 적지 않은 양식에서 이름·종류 제안이 기본으로 골라진다.
 */
export function blankItem(id: string): FurnitureItem {
  const item = createItem({ id, name: '새 가구' })
  return { ...item, provenance: { ...item.provenance, name: DEFAULT_VALUE } }
}

/** 바탕 항목에 얹은 제안 값들. 형식이 맞지 않거나 사용자 값이라 건너뛴 것은 넣지 않는다. */
export function withFills(item: FurnitureItem, fills: readonly FormFill[]): FurnitureItem {
  let current = item
  for (const fill of fills) {
    try {
      const origin = { source: fill.source, ...(fill.confidence !== undefined && { confidence: fill.confidence }) }
      current = applyUpdate(current, libraryFieldUpdate(fill.field, fill.value), origin).item
    } catch (error) {
      if (!(error instanceof FurnitureError)) throw error
    }
  }
  return current
}

/**
 * 지금 양식을 항목으로 본 것. 양식에서 바꾼 필드는 사용자 값이다. 제안을 만들 때 '이미 입력한 값'을 알아보는 데 쓴다.
 * 적는 중이라 형식이 맞지 않는 필드(빈 이름, 숫자가 아닌 치수, 덜 적은 옵션)는 바탕 값으로 둔다.
 */
export function formItem(base: FurnitureItem, draft: Draft): FurnitureItem {
  const named = draft.name.trim() === '' ? { ...draft, name: base.name } : draft
  const update = draftUpdate(base, named) as Record<string, unknown>
  let item = base
  for (const [key, value] of Object.entries(update)) {
    if (key === 'size') {
      for (const [axis, one] of Object.entries(value as Record<string, unknown>)) item = tryUpdate(item, { size: { [axis]: one } } as ItemUpdate)
    } else {
      item = tryUpdate(item, { [key]: value } as ItemUpdate)
    }
  }
  const confirmed = axes.filter((a) => draft.size[a].source === 'user' && item.size[a] && item.size[a].source !== 'user')
  return confirmed.length > 0 ? confirmDimensions(item, confirmed) : item
}

function tryUpdate(item: FurnitureItem, update: ItemUpdate): FurnitureItem {
  try {
    return applyUpdate(item, update, { source: 'user' }).item
  } catch (error) {
    if (error instanceof FurnitureError) return item
    throw error
  }
}

export interface FormApplyResult {
  draft: Draft
  fills: FormFill[]
  result: LibrarySuggestionResult
}

/**
 * 고른 제안을 양식에 넣는다. current는 formItem(지금 양식), base는 fills를 얹기 전의 바탕이다.
 * - 사용자 값이 아닌 필드: 바탕에 제안의 출처로 얹고(fills) 양식에도 넣는다. 치수는 출처가 'ai'든 'document'든 양식에서 '확인 필요'로 보인다.
 * - 사용자 값인데 고른 필드: 사용자가 직접 시킨 것이라 양식에만 넣는다(저장하면 사용자 값).
 * photos는 함께 넣을 가구 사진이다. 대표 사진이 없으면 첫 장이 대표가 된다.
 */
export function applyFormSuggestions(
  current: FurnitureItem, draft: Draft, fills: readonly FormFill[], suggestions: LibrarySuggestions, chosen: Iterable<string>,
  photos: readonly LibraryPhoto[] = [],
): FormApplyResult {
  const reviewed = new Map(reviewLibrarySuggestions(current, suggestions).map((r) => [r.item.id, r]))
  const result = applyLibrarySuggestions(current, suggestions, chosen)
  const next: Draft = structuredClone(draft)
  let nextFills = [...fills]
  for (const id of result.applied) {
    const s = suggestions.items.find((x) => x.id === id)!
    const byUser = reviewed.get(id)?.userValue ?? false
    if (!byUser) {
      nextFills = [
        ...nextFills.filter((f) => f.field !== s.field),
        { field: s.field, value: structuredClone(s.value), source: s.source, ...(s.confidence !== undefined && { confidence: s.confidence }) },
      ]
    }
    if (s.field.startsWith('size.')) {
      const axis = s.field.slice('size.'.length) as keyof Draft['size']
      const d = result.item.size[axis]!
      next.size[axis] = { mm: d.mm, estimated: d.estimated, source: byUser ? 'user' : d.source }
    } else {
      const value = (result.item as Record<string, unknown>)[s.field]
      ;(next as Record<string, unknown>)[s.field] = structuredClone(value)
      next.confirmed = next.confirmed.filter((f) => f !== s.field)
    }
  }
  const known = new Set(next.photos.map((p) => p.imageId))
  const added = photos.filter((p) => !known.has(p.imageId))
  if (added.length > 0) {
    next.photos = [...next.photos, ...added]
    if (next.primaryPhoto === undefined) next.primaryPhoto = added[0]!.imageId
  }
  return { draft: next, fills: nextFills, result }
}
