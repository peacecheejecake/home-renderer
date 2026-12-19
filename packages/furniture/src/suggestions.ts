import { createId, sameValue, suggestionEvidenceSchema } from '@home-renderer/scene-core'
import { z } from 'zod'
import { FurnitureError, dimensionKeys, trackedFields, type Axis, type DimensionKey, type FurnitureItem, type TrackedField } from './model.ts'
import { applyUpdate, isUserValue, type ItemUpdate, type Skipped } from './update.ts'

/**
 * 라이브러리 항목 하나에 대한 AI·문서 제안(계획 M4 2.5). 라이브러리에 바로 쓰지 않는 순수 데이터다.
 * 고른 항목만 applyUpdate로 적용하므로 사용자 값 보호와 건너뛴 항목 알림은 applyUpdate의 것을 그대로 쓴다.
 */

export type LibraryField = TrackedField | DimensionKey
const libraryFields = [...trackedFields, ...dimensionKeys] as [LibraryField, ...LibraryField[]]

const id = z.string().min(1).max(200).refine((s) => s !== '__proto__', '쓸 수 없는 id입니다')

const librarySuggestionSchema = z.strictObject({
  id,
  field: z.enum(libraryFields),
  /** ItemUpdate의 그 필드 값. 치수는 { mm, estimated }다. 비우는 제안은 없다. */
  value: z.unknown().refine((v) => v !== undefined && v !== null, '제안 값이 없습니다'),
  /** 제안을 만든 때의 값. 치수는 { mm, estimated }다. value가 없으면 비어 있던 필드다. */
  before: z.strictObject({ value: z.unknown().optional(), userValue: z.boolean() }),
  source: z.enum(['ai', 'document']),
  confidence: z.number().min(0).max(1).optional(),
  evidence: suggestionEvidenceSchema.optional(),
})

export const librarySuggestionsSchema = z.strictObject({
  id,
  /** 제안 대상인 라이브러리 항목 */
  itemId: id,
  items: z.array(librarySuggestionSchema).max(200),
})

export type LibrarySuggestion = z.infer<typeof librarySuggestionSchema>
export type LibrarySuggestions = z.infer<typeof librarySuggestionsSchema>
export type LibrarySuggestionDraft = Omit<LibrarySuggestion, 'id' | 'before' | 'value'> & { id?: string; value: unknown }

/** 장면 제안과 같은 상태다(scene-core SuggestionStatus). 새 요소가 없어 applied는 없다. */
export type LibrarySuggestionStatus = 'ready' | 'same' | 'changed' | 'gone'

export interface ReviewedLibrarySuggestion {
  item: LibrarySuggestion
  status: LibrarySuggestionStatus
  current?: unknown
  /** '직접 정한 값'. 고르면 사용자 값으로 남는다. */
  userValue: boolean
  /** 처음에 고른 상태로 보일지 */
  selected: boolean
}

export interface LibrarySuggestionSkip {
  item: string
  /** CHANGED, GONE, SAME은 적용하는 때의 상태, 나머지는 applyUpdate가 건너뛴 이유(Skipped)와 형식 오류다. */
  reason: 'CHANGED' | 'GONE' | 'SAME' | Skipped['reason'] | 'INVALID'
  message?: string
}

export interface LibrarySuggestionResult {
  item: FurnitureItem
  applied: string[]
  skipped: LibrarySuggestionSkip[]
}

const axisOf = (field: LibraryField): Axis | undefined =>
  field.startsWith('size.') ? field.slice('size.'.length) as Axis : undefined

/**
 * 제안의 '지금 값'. 치수는 출처를 뺀 { mm, estimated }로 비교하고, 출처는 userValue로 따로 본다.
 * 사용자 값 판정은 applyUpdate와 같다.
 */
export function readLibraryField(item: FurnitureItem, field: LibraryField): { value?: unknown; userValue: boolean } {
  const axis = axisOf(field)
  if (!axis) {
    const value = (item as Record<string, unknown>)[field]
    return { ...(value !== undefined && { value }), userValue: isUserValue(item, field as TrackedField) }
  }
  const d = item.size[axis]
  if (d) return { value: { mm: d.mm, estimated: d.estimated }, userValue: d.source === 'user' }
  return { userValue: item.provenance?.[field as DimensionKey]?.source === 'user' }
}

/** 제안 필드 하나를 applyUpdate의 입력으로. 양식이 제안 값을 바탕 항목에 얹을 때도 쓴다(ui/draft.ts). */
export const libraryFieldUpdate = (field: LibraryField, value: unknown): ItemUpdate => {
  const axis = axisOf(field)
  return axis ? { size: { [axis]: value } } as ItemUpdate : { [field]: JSON.parse(JSON.stringify(value)) as unknown } as ItemUpdate
}

/** 비교할 제안 값. 치수의 estimated를 빼면 false다. */
const proposed = (s: LibrarySuggestion) => {
  if (!axisOf(s.field)) return s.value
  const { mm, estimated } = s.value as { mm: number; estimated?: boolean }
  return { mm, estimated: estimated ?? false }
}

/** 제안 묶음을 검사한다. 형식이 맞지 않거나 한 필드에 제안이 둘 이상이면 FurnitureError(INVALID). */
export function parseLibrarySuggestions(input: unknown): LibrarySuggestions {
  const parsed = librarySuggestionsSchema.safeParse(input)
  if (!parsed.success) throw new FurnitureError('INVALID', `제안: ${parsed.error.issues[0]?.message ?? '형식이 맞지 않습니다'}`)
  const ids = new Set<string>()
  const fields = new Set<string>()
  for (const s of parsed.data.items) {
    if (ids.has(s.id)) throw new FurnitureError('INVALID', `제안 항목 ${s.id}가 겹칩니다`)
    if (fields.has(s.field)) throw new FurnitureError('INVALID', `${s.field}에 제안이 둘 이상입니다`)
    ids.add(s.id)
    fields.add(s.field)
    const axis = axisOf(s.field)
    if (axis && !z.strictObject({ mm: z.int().positive(), estimated: z.boolean().optional() }).safeParse(s.value).success) {
      throw new FurnitureError('INVALID', `${s.field}: 치수 제안은 { mm, estimated }입니다`)
    }
  }
  return parsed.data
}

/**
 * 제안 묶음을 만든다. 지금 값과 '직접 정한 값' 여부를 before로 적는다.
 * 값의 형식은 지금 항목에 사용자가 넣는다고 보고 applyUpdate로 검사한다. 맞지 않으면 FurnitureError(INVALID).
 */
export function createLibrarySuggestions(
  item: FurnitureItem, input: { id?: string; items: readonly LibrarySuggestionDraft[] },
): LibrarySuggestions {
  const items = input.items.map((draft, index) => {
    applyUpdate(item, libraryFieldUpdate(draft.field, draft.value))
    return { ...draft, id: draft.id ?? String(index), before: readLibraryField(item, draft.field) }
  })
  return parseLibrarySuggestions({ id: input.id ?? createId(), itemId: item.id, items })
}

function reviewOne(item: FurnitureItem | undefined, s: LibrarySuggestion): ReviewedLibrarySuggestion {
  if (!item) return { item: s, status: 'gone', userValue: false, selected: false }
  const now = readLibraryField(item, s.field)
  const status: LibrarySuggestionStatus = now.userValue !== s.before.userValue || !sameValue(now.value, s.before.value) ? 'changed'
    : sameValue(now.value, proposed(s)) ? 'same' : 'ready'
  return {
    item: s, status, ...(now.value !== undefined && { current: now.value }), userValue: now.userValue,
    selected: status === 'ready' && !now.userValue,
  }
}

/** 지금 항목에서 각 제안의 상태. 항목이 지워졌거나 다른 항목이면 모두 대상 없음이다. */
export function reviewLibrarySuggestions(item: FurnitureItem | undefined, suggestions: LibrarySuggestions): ReviewedLibrarySuggestion[] {
  const target = item?.id === suggestions.itemId ? item : undefined
  return suggestions.items.map((s) => reviewOne(target, s))
}

/** '그사이 바뀜' 항목의 before를 지금 값으로 바꾼 새 묶음. itemIds를 주면 그 항목만 바꾼다. */
export function rebaseLibrarySuggestions(
  item: FurnitureItem, suggestions: LibrarySuggestions, itemIds?: readonly string[],
): LibrarySuggestions {
  if (item.id !== suggestions.itemId) return suggestions
  const only = itemIds && new Set(itemIds)
  return {
    ...suggestions,
    items: suggestions.items.map((s) =>
      (only && !only.has(s.id)) || reviewOne(item, s).status !== 'changed' ? s : { ...s, before: readLibraryField(item, s.field) }),
  }
}

/**
 * 고른 항목만 applyUpdate로 적용한다. 원래 항목은 바꾸지 않는다.
 * - 사용자 값이 아닌 필드는 { source, confidence }로 적용해 그 출처로 남는다. 그사이 사용자 값이 되었으면 applyUpdate가 건너뛴다.
 * - 고른 항목이 사용자 값이면 사용자가 직접 시킨 것이므로 { source: 'user' }로 적용한다. 그 필드만 바뀌고 사용자 값으로 남는다.
 * 상태는 적용하는 때의 항목으로 다시 판정한다.
 */
export function applyLibrarySuggestions(
  item: FurnitureItem, suggestions: LibrarySuggestions, selected: Iterable<string>,
): LibrarySuggestionResult {
  const chosen = new Set(selected)
  const target = item.id === suggestions.itemId ? item : undefined
  let current = item
  const applied: string[] = []
  const skipped: LibrarySuggestionSkip[] = []
  const reasons = { same: 'SAME', changed: 'CHANGED', gone: 'GONE' } as const
  for (const s of suggestions.items) {
    if (!chosen.has(s.id)) continue
    const review = reviewOne(target && current, s)
    if (review.status !== 'ready') {
      skipped.push({ item: s.id, reason: reasons[review.status] })
      continue
    }
    const origin = review.userValue ? { source: 'user' as const }
      : { source: s.source, ...(s.confidence !== undefined && { confidence: s.confidence }) }
    try {
      const result = applyUpdate(current, libraryFieldUpdate(s.field, s.value), origin)
      if (result.skipped.length > 0) {
        skipped.push(...result.skipped.map((k) => ({ item: s.id, reason: k.reason })))
        continue
      }
      current = result.item
      applied.push(s.id)
    } catch (error) {
      if (!(error instanceof FurnitureError)) throw error
      skipped.push({ item: s.id, reason: 'INVALID', message: error.message })
    }
  }
  return { item: current, applied, skipped }
}
