import { describe, expect, it } from 'vitest'
import {
  FurnitureError, applyLibrarySuggestions, applyUpdate, createItem, createLibrarySuggestions, isUserValue,
  parseLibrarySuggestions, rebaseLibrarySuggestions, reviewLibrarySuggestions,
  type FurnitureItem, type LibrarySuggestionDraft,
} from '../src/index.ts'

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const ai = (field: LibrarySuggestionDraft['field'], value: unknown, confidence = 0.6): LibrarySuggestionDraft =>
  ({ field, value, source: 'ai', confidence })

/** 이름과 너비는 사용자가 정했고, 색은 AI가 넣었고, 깊이는 비어 있다. 높이는 사용자가 일부러 비웠다. */
function sofa(): FurnitureItem {
  let item = createItem({ id: 'sofa', name: '소파', category: 'sofa' })
  item = applyUpdate(item, { size: { width: { mm: 2000 }, height: null } }).item
  return applyUpdate(item, { color: '#808080' }, { source: 'ai', confidence: 0.4 }).item
}

const suggestions = createLibrarySuggestions(sofa(), {
  id: 's',
  items: [
    ai('name', '3인 소파'), ai('color', '#aa0000', 0.8), ai('size.depth', { mm: 900 }), ai('size.width', { mm: 2100 }),
    ai('size.height', { mm: 800, estimated: true }), ai('category', 'sofa'), ai('note', '패브릭'),
  ],
})

describe('라이브러리 제안', () => {
  it('상태와 기본 선택: 사용자 값은 고르지 않은 상태, 같은 값은 same이다', () => {
    const review = reviewLibrarySuggestions(sofa(), suggestions)
    expect(review.map((r) => [r.item.field, r.status, r.userValue, r.selected])).toEqual([
      ['name', 'ready', true, false], ['color', 'ready', false, true], ['size.depth', 'ready', false, true],
      ['size.width', 'ready', true, false], ['size.height', 'ready', true, false], ['category', 'same', true, false],
      ['note', 'ready', false, true],
    ])
    expect(review[3]!.current).toEqual({ mm: 2000, estimated: false })
  })

  it('고른 항목만 적용하고 AI 출처와 신뢰도가 남는다', () => {
    const { item, applied, skipped } = applyLibrarySuggestions(sofa(), suggestions, ['1', '2', '6'])
    expect(applied).toEqual(['1', '2', '6'])
    expect(skipped).toEqual([])
    expect(item.color).toBe('#aa0000')
    expect(item.provenance?.color).toEqual({ source: 'ai', confidence: 0.8 })
    expect(item.size.depth).toEqual({ mm: 900, source: 'ai', estimated: false })
    expect(item.note).toBe('패브릭')
    expect(item.name).toBe('소파')
    expect(item.size.width).toEqual({ mm: 2000, source: 'user', estimated: false })
  })

  it('고른 사용자 값은 사용자 값으로 남는다', () => {
    const { item } = applyLibrarySuggestions(sofa(), suggestions, ['0', '3', '4'])
    expect(item.name).toBe('3인 소파')
    expect(isUserValue(item, 'name')).toBe(true)
    expect(item.size.width).toEqual({ mm: 2100, source: 'user', estimated: false })
    expect(item.size.height).toEqual({ mm: 800, source: 'user', estimated: true })
    expect(item.provenance?.['size.height']).toBeUndefined()
  })

  it('수락한 AI 값을 사용자가 고치면 출처 기록이 사라진다', () => {
    const { item } = applyLibrarySuggestions(sofa(), suggestions, ['1'])
    const edited = applyUpdate(item, { color: '#000000' }).item
    expect(edited.provenance?.color).toBeUndefined()
    expect(isUserValue(edited, 'color')).toBe(true)
  })

  it('그사이 바뀐 항목과 사용자 값이 된 항목은 적용하지 않는다', () => {
    let item = applyUpdate(sofa(), { color: '#123456' }, { source: 'ai' }).item
    item = applyUpdate(item, { note: '패브릭' }).item
    item = applyUpdate(item, { size: { depth: { mm: 900 } } }).item
    const review = reviewLibrarySuggestions(item, suggestions)
    expect(review.filter((r) => r.status === 'changed').map((r) => r.item.field)).toEqual(['color', 'size.depth', 'note'])
    const result = applyLibrarySuggestions(item, suggestions, ['1', '2', '6'])
    expect(result.item).toEqual(item)
    expect(result.skipped.map((s) => s.reason)).toEqual(['CHANGED', 'CHANGED', 'CHANGED'])
    const rebased = rebaseLibrarySuggestions(item, suggestions)
    expect(reviewLibrarySuggestions(item, rebased)[1]).toMatchObject({ status: 'ready', selected: true })
    expect(reviewLibrarySuggestions(item, rebased)[2]).toMatchObject({ status: 'same' })
  })

  it('항목이 없거나 다른 항목이면 대상 없음이다', () => {
    expect(reviewLibrarySuggestions(undefined, suggestions).every((r) => r.status === 'gone')).toBe(true)
    const other = createItem({ id: 'other', name: '의자' })
    const result = applyLibrarySuggestions(other, suggestions, ['1'])
    expect(result.item).toEqual(other)
    expect(result.skipped).toEqual([{ item: '1', reason: 'GONE' }])
  })

  it('before를 사용자 값이 아니라고 거짓으로 적어도 사용자 값은 바뀌지 않는다', () => {
    const forged = parseLibrarySuggestions({
      id: 'f', itemId: 'sofa',
      items: [{ id: 'x', field: 'name', value: '바뀜', before: { value: '소파', userValue: false }, source: 'ai' }],
    })
    const item = sofa()
    expect(reviewLibrarySuggestions(item, forged)[0]!.status).toBe('changed')
    expect(applyLibrarySuggestions(item, forged, ['x']).item.name).toBe('소파')
  })

  it('형식이 틀린 제안은 거절하고, JSON을 거쳐도 같다', () => {
    const bad = (items: LibrarySuggestionDraft[]) => () => createLibrarySuggestions(sofa(), { items })
    expect(bad([ai('color', 'red')])).toThrow(FurnitureError)
    expect(bad([ai('size.depth', 900)])).toThrow(FurnitureError)
    expect(bad([ai('color', '#aaaaaa'), ai('color', '#bbbbbb')])).toThrow(FurnitureError)
    expect(bad([ai('note', null)])).toThrow(FurnitureError)
    expect(parseLibrarySuggestions(json(suggestions))).toEqual(suggestions)
  })

  it('무작위 선택에서 고르지 않은 사용자 값은 바뀌지 않는다', () => {
    const fields = ['name', 'color', 'size.depth', 'size.width', 'size.height', 'category', 'note'] as const
    for (let mask = 0; mask < 1 << suggestions.items.length; mask++) {
      const chosen = suggestions.items.filter((_, i) => mask & (1 << i)).map((s) => s.id)
      const { item } = applyLibrarySuggestions(sofa(), suggestions, chosen)
      const before = sofa()
      for (const [i, field] of fields.entries()) {
        if (chosen.includes(String(i))) continue
        if (field.startsWith('size.')) {
          const axis = field.slice(5) as 'width'
          expect(item.size[axis]).toEqual(before.size[axis])
        } else expect(item[field as 'name']).toEqual(before[field as 'name'])
      }
      expect(item.provenance?.['size.height'] ?? null).toEqual(chosen.includes('4') ? null : { source: 'user' })
    }
  })
})
