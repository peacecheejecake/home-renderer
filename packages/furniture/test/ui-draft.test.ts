import { describe, expect, it } from 'vitest'
import { applyUpdate, createItem, type FurnitureItem, type ItemUpdate } from '../src/index.ts'
import {
  applyDraft, applySuggestion, draftOf, lengthAsks, draftProblems, draftUpdate, formatLength, freshId, readLength, rebase, removeOption, removeOptionValue,
  replacePhoto,
} from '../src/ui/draft.ts'

const user = (item: FurnitureItem, update: ItemUpdate) => applyUpdate(item, update).item
const ai = (item: FurnitureItem, update: ItemUpdate) => applyUpdate(item, update, { source: 'ai' }).item

const sofa = () => user(createItem({ id: 'kai', name: '소파', category: 'sofa' }), {
  size: { width: { mm: 1890 }, depth: { mm: 980 }, height: { mm: 800 } },
  options: [
    { id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [1890, 2190] },
    { id: 'c', name: '색상', type: 'choice', values: [{ id: 'white', name: '화이트' }, { id: 'gray', name: '그레이' }] },
  ],
  rules: [
    { id: '1', when: [{ option: 'c', values: ['gray'] }], type: 'add', axis: 'height', value: 10 },
    { id: '2', when: [{ option: 'w', values: [2190, 1890] }], type: 'set', axis: 'depth', value: 1000 },
  ],
  variants: [
    { id: 's1', name: '넓은 그레이', selection: { w: 2190, c: 'gray' } },
    { id: 's2', name: '기본', selection: {} },
  ],
})

describe('양식 값과 저장', () => {
  it('고치지 않으면 바뀐 것이 없고, 저장해도 출처가 그대로다', () => {
    const item = ai(sofa(), { note: '에이전트 비고' })
    const draft = draftOf(item)
    expect(draftUpdate(item, draft)).toEqual({})
    expect(applyDraft(item, draft)).toEqual(item)
    expect(applyDraft(item, draft).provenance?.note?.source).toBe('ai')
  })

  it('고친 필드만 사용자 값이 되고 손대지 않은 에이전트 값은 확인 필요로 남는다', () => {
    const item = ai(createItem({ id: 'a', name: '책장' }), { note: '비고', size: { width: { mm: 2000 } } })
    const draft = { ...draftOf(item), name: '  새 이름 ' }
    const saved = applyDraft(item, draft)
    expect(saved.name).toBe('새 이름')
    expect(saved.provenance?.note?.source).toBe('ai')
    expect(saved.size.width?.source).toBe('ai')
  })

  it('확인만 한 필드와 치수는 값이 같아도 사용자 값이 된다', () => {
    const item = ai(createItem({ id: 'a', name: '책장' }), { note: '비고', size: { width: { mm: 2000 } } })
    const draft = draftOf(item)
    draft.confirmed = ['note']
    draft.size.width = { ...draft.size.width, source: 'user' }
    const saved = applyDraft(item, draft)
    expect(saved.note).toBe('비고')
    expect(saved.provenance?.note).toBeUndefined()
    expect(saved.size.width).toEqual({ mm: 2000, source: 'user', estimated: false })
  })

  it('치수를 비우면 지우고, 읽을 수 없는 치수는 바꾸지 않고 문제로 알린다', () => {
    const item = sofa()
    const draft = draftOf(item)
    draft.size.width = { ...draft.size.width, mm: undefined }
    draft.size.depth = { ...draft.size.depth, mm: null }
    expect(draftUpdate(item, draft).size).toEqual({ width: null })
    expect(draftProblems(draft).map((p) => p.field)).toEqual(['size.depth'])
  })

  it('추정 표시를 바꾸면 치수가 다시 들어간다', () => {
    const item = sofa()
    const draft = draftOf(item)
    draft.size.height = { ...draft.size.height, estimated: true }
    expect(applyDraft(item, draft).size.height).toEqual({ mm: 800, source: 'user', estimated: true })
  })

  it('사진을 더하고 빼고 대표를 바꾼다', () => {
    const photo = (imageId: string) => ({ imageId, width: 10, height: 10 })
    const item = user(sofa(), { addPhotos: [photo('a'), photo('b')], primaryPhoto: 'a' })
    const draft = { ...draftOf(item), photos: [photo('b'), photo('c')], primaryPhoto: 'c' }
    expect(draftUpdate(item, draft)).toMatchObject({ removePhotos: ['a'], addPhotos: [photo('c')], primaryPhoto: 'c' })
    const saved = applyDraft(item, draft)
    expect(saved.photos.map((p) => p.imageId)).toEqual(['b', 'c'])
    expect(saved.primaryPhoto).toBe('c')
  })

  it('자른 사진으로 바꾸면 대표도 따라간다', () => {
    const photo = (imageId: string) => ({ imageId, width: 10, height: 10 })
    const item = user(sofa(), { addPhotos: [photo('a'), photo('b')], primaryPhoto: 'a' })
    const draft = replacePhoto(draftOf(item), 'a', photo('a2'))
    expect(draft.photos.map((p) => p.imageId)).toEqual(['b', 'a2'])
    expect(applyDraft(item, draft).primaryPhoto).toBe('a2')
  })

  it('빈 이름, 빈 옵션 값, 값 없는 규칙을 저장 전에 알린다', () => {
    const draft = draftOf(sofa())
    draft.name = ' '
    draft.options = [...draft.options, { id: 'o3', name: '', type: 'dimension', axis: 'height', values: [] }]
    draft.rules = [...draft.rules, { id: '3', when: [{ option: 'c', values: [] }], type: 'set', axis: 'height', value: Number.NaN }]
    const fields = draftProblems(draft).map((p) => p.field)
    expect(fields).toEqual(expect.arrayContaining(['name', 'options.2', 'rules.2']))
  })
})

describe('옵션 값 지우기', () => {
  it('그 값만 고르는 조건의 규칙은 지우고, 다른 값도 있는 조건에서는 값만 뺀다. 쓰는 변형은 지운다', () => {
    const draft = removeOptionValue(draftOf(sofa()), 'w', 2190)
    expect(draft.options[0]).toMatchObject({ values: [1890] })
    expect(draft.rules.find((r) => r.id === '2')?.when).toEqual([{ option: 'w', values: [1890] }])
    expect(draft.variants.map((v) => v.id)).toEqual(['s2'])
  })

  it('선택 값을 지우면 그 값만 고르는 규칙이 지워지고, 기본값을 쓰던 변형은 남는다', () => {
    const draft = removeOptionValue(draftOf(sofa()), 'c', 'gray')
    expect(draft.rules.map((r) => r.id)).toEqual(['2'])
    expect(draft.variants.map((v) => v.id)).toEqual(['s2'])
  })

  it('기본값(첫 값)을 지우면 고르지 않은 변형도 쓰는 것으로 보고 지운다', () => {
    const draft = removeOptionValue(draftOf(sofa()), 'c', 'white')
    expect(draft.variants.map((v) => v.id)).toEqual(['s1'])
  })

  it('지운 결과는 저장 검사를 통과한다', () => {
    const item = sofa()
    for (const [option, value] of [['w', 2190], ['w', 1890], ['c', 'gray'], ['c', 'white']] as const) {
      expect(() => applyDraft(item, removeOptionValue(draftOf(item), option, value))).not.toThrow()
    }
  })

  it('옵션을 지우면 그 옵션을 조건에 쓰는 규칙을 지우고, 변형에서는 그 옵션만 뺀다', () => {
    const draft = removeOption(draftOf(sofa()), 'c')
    expect(draft.options.map((o) => o.id)).toEqual(['w'])
    expect(draft.rules.map((r) => r.id)).toEqual(['2'])
    expect(draft.variants.find((v) => v.id === 's1')?.selection).toEqual({ w: 2190 })
  })
})

describe('충돌한 편집 합치기', () => {
  it('다른 곳에서 고친 필드는 남고, 내가 고친 필드는 내 값이며, 양쪽이 고친 필드를 알린다', () => {
    const base = sofa()
    const latest = ai(user(base, { note: '다른 탭' }), { link: 'https://agent.example' })
    const draft = { ...draftOf(base), name: '내 이름', note: '내 비고' }
    const { draft: merged, both } = rebase(base, draft, latest)
    const saved = applyDraft(latest, merged)
    expect(saved.name).toBe('내 이름')
    expect(saved.note).toBe('내 비고')
    expect(saved.link).toBe('https://agent.example')
    expect(both).toEqual(['note'])
  })

  it('다른 곳에서 바꾼 치수는 남고 내가 바꾼 치수는 내 값이다', () => {
    const base = sofa()
    const latest = user(base, { size: { height: { mm: 820 } } })
    const draft = draftOf(base)
    draft.size.width = { ...draft.size.width, mm: 2000 }
    const saved = applyDraft(latest, rebase(base, draft, latest).draft)
    expect(saved.size.width?.mm).toBe(2000)
    expect(saved.size.height?.mm).toBe(820)
  })
})

describe('길이 입력', () => {
  it('고른 단위로 읽고, 글에 붙은 단위가 앞선다', () => {
    expect(readLength('206', 'cm')).toEqual({ ok: true, mm: 2060 })
    expect(readLength('2,060', 'mm')).toEqual({ ok: true, mm: 2060 })
    expect(readLength('206cm', 'mm')).toEqual({ ok: true, mm: 2060 })
    expect(readLength('', 'mm')).toEqual({ ok: true, mm: undefined })
    expect(readLength('abc', 'mm').ok).toBe(false)
    expect(readLength('12.5', 'mm').ok).toBe(false)
  })

  it('더하기 규칙은 음수와 0을 받는다', () => {
    expect(readLength('-10', 'mm', true)).toEqual({ ok: true, mm: -10 })
    expect(readLength('−1', 'cm', true)).toEqual({ ok: true, mm: -10 })
    expect(readLength('0', 'mm', true)).toEqual({ ok: true, mm: 0 })
    expect(readLength('-10', 'mm').ok).toBe(false)
  })

  it('mm를 단위에 맞게 쓰고 다시 읽으면 같은 값이다', () => {
    for (const mm of [1, 5, 10, 995, 2060, 123457]) {
      for (const unit of ['mm', 'cm'] as const) {
        expect(readLength(formatLength(mm, unit), unit)).toEqual({ ok: true, mm })
      }
    }
  })

  it('쓰지 않은 id를 만든다', () => {
    expect(freshId(['o1', 'o2', 'o4'], 'o')).toBe('o3')
    expect(freshId([], '')).toBe('1')
  })
})

describe('단위 되묻기', () => {
  const draft = () => draftOf(user(createItem({ id: 'k', name: '소파', category: 'sofa', sizing: 'stretch' }), {
    size: { depth: { mm: 980 }, height: { mm: 800 } },
    options: [
      { id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [206, 2190] },
      { id: 'h', name: '높이', type: 'range', axis: 'height', min: 70, max: 900, step: 10 },
      { id: 'c', name: '색', type: 'choice', values: [{ id: 'a', name: '흰색' }] },
    ],
    rules: [
      { id: '1', when: [{ option: 'c', values: ['a'] }], type: 'set', axis: 'depth', value: 98 },
      { id: '2', when: [{ option: 'c', values: ['a'] }], type: 'add', axis: 'depth', value: 5 },
    ],
  }))

  it('옵션 값, 범위의 끝, set 규칙 값을 보고 add 규칙은 보지 않는다', () => {
    const asks = lengthAsks(draft())
    expect(asks.map((a) => a.place)).toEqual([
      { kind: 'value', option: 'w', value: 206 },
      { kind: 'range', option: 'h', end: 'min' },
      { kind: 'rule', rule: '1' },
    ])
    expect(asks.map((a) => a.suggestion)).toEqual([2060, 700, 980])
  })

  it('제안을 고르면 그 자리만 바뀐다', () => {
    let d = draft()
    for (const ask of lengthAsks(d)) d = applySuggestion(d, ask)
    expect(lengthAsks(d)).toEqual([])
    expect(d.options[0]).toMatchObject({ values: [2060, 2190] })
    expect(d.options[1]).toMatchObject({ min: 700, max: 900 })
    expect(d.rules[0]).toMatchObject({ value: 980 })
  })

  it('제안한 값이 이미 있으면 겹치지 않게 원래 값만 뺀다', () => {
    const d = draft()
    d.options[0] = { ...d.options[0]!, values: [219, 2190] } as typeof d.options[0]
    const [ask] = lengthAsks(d)
    expect(applySuggestion(d, ask!).options[0]).toMatchObject({ values: [2190] })
  })

  it('모듈은 개수를 곱한 너비로 판정하고 모듈 너비를 고친다', () => {
    const d = draftOf(user(createItem({ id: 'm', name: '모듈', category: 'sofa', sizing: 'module' }), {
      options: [{ id: 'm', name: '모듈', type: 'module', width: 90, counts: [2, 3] }],
    }))
    const [ask] = lengthAsks(d)
    expect(ask).toMatchObject({ place: { kind: 'module', option: 'm' }, mm: 90, suggestion: 900 })
    expect(applySuggestion(d, ask!).options[0]).toMatchObject({ width: 900 })
  })

  it('답을 기억하는 열쇠는 자리와 값마다 다르다', () => {
    const keys = lengthAsks(draft()).map((a) => a.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
