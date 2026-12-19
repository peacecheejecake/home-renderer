import { describe, expect, it } from 'vitest'
import {
  applyUpdate, createItem, createLibrarySuggestions, reviewLibrarySuggestions, type FurnitureItem, type LibrarySuggestionDraft,
} from '../src/index.ts'
import { applyDraft, draftOf, type Draft } from '../src/ui/draft.ts'
import { applyFormSuggestions, blankItem, formItem, withFills, type FormFill } from '../src/ui/form-suggestions.ts'

/** 새 가구 양식의 처음 값(FurnitureForm과 같다): 이름은 비어 있다 */
const newDraft = (id = 'n'): Draft => ({ ...draftOf(createItem({ id, name: '새 가구' })), name: '' })

const drafts: LibrarySuggestionDraft[] = [
  { field: 'name', value: '읽은 소파', source: 'ai', confidence: 0.8 },
  { field: 'category', value: 'sofa', source: 'ai', confidence: 0.8 },
  { field: 'size.width', value: { mm: 2000, estimated: false }, source: 'ai', confidence: 0.9 },
  { field: 'note', value: '가격: 399,000원', source: 'ai', confidence: 0.7 },
]

/** 양식의 저장(FurnitureForm.save)을 흉내 낸다: 제안을 얹은 바탕에 양식 값을 사용자 값으로 넣는다 */
const save = (base: FurnitureItem, fills: readonly FormFill[], draft: Draft) => applyDraft(withFills(base, fills), draft)

describe('양식에 넣는 제안(M4-10b)', () => {
  it('빈 새 양식에서는 이름·종류·치수 제안이 모두 기본으로 골라진다', () => {
    const current = formItem(blankItem('n'), newDraft())
    const suggestions = createLibrarySuggestions(current, { id: 's', items: drafts })
    const rows = reviewLibrarySuggestions(current, suggestions)
    expect(rows.map((r) => [r.item.field, r.selected, r.userValue])).toEqual([
      ['name', true, false], ['category', true, false], ['size.width', true, false], ['note', true, false],
    ])
  })

  it('양식에 이미 적은 값(이름, 종류, 너비)은 직접 정한 값이라 고르지 않은 상태다', () => {
    const draft: Draft = { ...newDraft(), name: '우리 소파', category: 'bed' }
    draft.size = { ...draft.size, width: { mm: 1800, estimated: false, source: 'user' } }
    const current = formItem(blankItem('n'), draft)
    const rows = reviewLibrarySuggestions(current, createLibrarySuggestions(current, { id: 's', items: drafts }))
    expect(rows.map((r) => [r.item.field, r.selected, r.userValue])).toEqual([
      ['name', false, true], ['category', false, true], ['size.width', false, true], ['note', true, false],
    ])
  })

  it('적는 중이라 형식이 맞지 않는 필드는 바탕 값으로 두고 나머지는 읽는다', () => {
    const draft: Draft = { ...newDraft(), note: '메모' }
    draft.size = { ...draft.size, depth: { mm: null, estimated: false, source: undefined } }
    draft.options = [{ id: 'o', name: '', type: 'choice', values: [] }]
    const current = formItem(blankItem('n'), draft)
    expect(current.note).toBe('메모')
    expect(current.options).toEqual([])
    expect(current.size.depth).toBeUndefined()
  })

  it('넣은 제안은 저장해도 AI 출처(확인 필요)로 남고, 그 뒤 고친 필드만 사용자 값이 된다', () => {
    const draft = { ...newDraft(), name: '우리 소파' }
    const current = formItem(blankItem('n'), draft)
    const suggestions = createLibrarySuggestions(current, { id: 's', items: drafts })
    const chosen = reviewLibrarySuggestions(current, suggestions).filter((r) => r.selected).map((r) => r.item.id)
    const photo = { imageId: 'p1', width: 300, height: 200 }
    const next = applyFormSuggestions(current, draft, [], suggestions, chosen, [photo])
    expect(next.result.applied).toEqual(['1', '2', '3'])
    expect(next.draft).toMatchObject({ name: '우리 소파', category: 'sofa', note: '가격: 399,000원', photos: [photo], primaryPhoto: 'p1' })
    expect(next.draft.size.width).toEqual({ mm: 2000, estimated: false, source: 'ai' })
    expect(next.fills.map((f) => f.field)).toEqual(['category', 'size.width', 'note'])

    const saved = save(blankItem('n'), next.fills, next.draft)
    expect(saved.name).toBe('우리 소파')
    expect(saved.provenance?.name).toBeUndefined()
    expect(saved.provenance?.category).toEqual({ source: 'ai', confidence: 0.8 })
    expect(saved.provenance?.note?.source).toBe('ai')
    expect(saved.size.width).toEqual({ mm: 2000, estimated: false, source: 'ai' })
    expect(saved.photos).toEqual([photo])

    // 넣은 뒤 사용자가 비고를 고치면 그 필드만 사용자 값이다.
    const edited = save(blankItem('n'), next.fills, { ...next.draft, note: '고친 비고' })
    expect(edited.provenance?.note).toBeUndefined()
    expect(edited.provenance?.category?.source).toBe('ai')
  })

  it('직접 정한 값을 일부러 고르면 사용자 값으로 들어가고 바탕에 얹지 않는다', () => {
    const draft = { ...newDraft(), name: '우리 소파' }
    const current = formItem(blankItem('n'), draft)
    const suggestions = createLibrarySuggestions(current, { id: 's', items: drafts })
    const next = applyFormSuggestions(current, draft, [], suggestions, ['0'])
    expect(next.result.applied).toEqual(['0'])
    expect(next.fills).toEqual([])
    expect(next.draft.name).toBe('읽은 소파')
    const saved = save(blankItem('n'), next.fills, next.draft)
    expect(saved.name).toBe('읽은 소파')
    expect(saved.provenance?.name).toBeUndefined()
  })

  it('저장된 가구의 사용자 값은 바탕에서도 덮어쓰지 않는다', () => {
    const stored = applyUpdate(createItem({ id: 'k', name: '카이 소파', category: 'sofa' }), { size: { width: { mm: 1890 } } }).item
    const draft = draftOf(stored)
    const current = formItem(stored, draft)
    const suggestions = createLibrarySuggestions(current, { id: 's', items: drafts })
    const rows = reviewLibrarySuggestions(current, suggestions)
    expect(rows.find((r) => r.item.field === 'size.width')).toMatchObject({ userValue: true, selected: false })
    // 고르지 않은 것을 바탕에 얹어도(잘못된 fills) 사용자 값은 그대로다.
    const kept = withFills(stored, [{ field: 'size.width', value: { mm: 2000, estimated: false }, source: 'ai' }])
    expect(kept.size.width).toEqual(stored.size.width)
  })

  it('같은 필드에 다시 넣으면 앞의 것을 바꾸고, 이미 있는 사진은 두 번 넣지 않는다', () => {
    const draft = newDraft()
    const photo = { imageId: 'p1', width: 300, height: 200 }
    const current = formItem(blankItem('n'), draft)
    const first = applyFormSuggestions(current, draft, [], createLibrarySuggestions(current, { id: 'a', items: [drafts[2]!] }), ['0'], [photo])
    const again = formItem(withFills(blankItem('n'), first.fills), first.draft)
    const second = applyFormSuggestions(again, first.draft, first.fills,
      createLibrarySuggestions(again, { id: 'b', items: [{ ...drafts[2]!, value: { mm: 2100, estimated: false } }] }), ['0'], [photo])
    expect(second.fills).toEqual([{ field: 'size.width', value: { mm: 2100, estimated: false }, source: 'ai', confidence: 0.9 }])
    expect(second.draft.photos).toEqual([photo])
    expect(second.draft.size.width.mm).toBe(2100)
  })
})
