import {
  createItem, defaultScreenshotAssignment, groupScreenshots, moveScreenshot, pageTextProduct, scaleScreenshotResponse,
  type DimensionQuestion, type DimensionReading, type LibrarySuggestionDraft, type ScreenshotProduct, type ScreenshotResponse,
} from '@home-renderer/furniture'
import { blankItem, formItem } from '@home-renderer/furniture/ui'
import { describe, expect, it } from 'vitest'
import { AI_FEATURE_VIEWS } from '../src/state/ai/features.ts'
import {
  MIN_KEPT, SCREENSHOT_FEATURE, answerQuestions, answeredProduct, changeAnswer, defaultCrop, formSuggestions, normalizeCrop, productOutput, questionKey, shotOutput, statusBarHeight,
} from '../src/state/ai/screenshot.ts'

describe('스크린샷 자르기(M4-10b)', () => {
  it('상태 표시줄 높이는 세로 휴대폰 화면이면 너비의 16%, 그 밖은 높이의 4%이고 기본 자르기가 그만큼 위를 잘라 낸다', () => {
    expect(statusBarHeight({ width: 1179, height: 2556 })).toBe(189)
    expect(statusBarHeight({ width: 1080, height: 2400 })).toBe(173)
    expect(statusBarHeight({ width: 1920, height: 1080 })).toBe(43)
    expect(statusBarHeight({ width: 100, height: 140 })).toBe(16)
    expect(statusBarHeight({ width: 1000, height: 1200 })).toBe(48)
    expect(defaultCrop({ width: 390, height: 844 })).toEqual({ top: 62, bottom: 0, bands: [] })
  })

  it('잘라 내도 최소 높이는 남기고, 가릴 줄은 남긴 부분 안으로 자른다', () => {
    const size = { width: 400, height: 800 }
    expect(normalizeCrop({ top: 790, bottom: 50, bands: [] }, size)).toEqual({ top: 800 - MIN_KEPT, bottom: 0, bands: [] })
    expect(normalizeCrop({ top: 100, bottom: 700, bands: [] }, size)).toEqual({ top: 100, bottom: 800 - MIN_KEPT - 100, bands: [] })
    expect(normalizeCrop({ top: 50, bottom: 50, bands: [{ y: 0, height: 80 }, { y: 700, height: 200 }, { y: 10, height: 20 }, { y: 300.4, height: 9.7 }] }, size))
      .toEqual({ top: 50, bottom: 50, bands: [{ y: 50, height: 30 }, { y: 700, height: 50 }, { y: 300, height: 10 }] })
    // 숫자가 아닌 값과 음수는 0으로 본다.
    expect(normalizeCrop({ top: Number.NaN, bottom: -5, bands: [{ y: 10, height: -3 }] }, size)).toEqual({ top: 0, bottom: 0, bands: [] })
    // 최소 높이보다 작은 그림은 자르지 못한다.
    expect(normalizeCrop({ top: 10, bottom: 10, bands: [] }, { width: 50, height: 40 })).toEqual({ top: 0, bottom: 0, bands: [] })
  })

  it('보낼 크기는 남긴 부분이고, 긴 스크롤 캡처는 긴 변 4096 안으로 줄인다', () => {
    expect(shotOutput({ top: 51, bottom: 44, bands: [] }, { width: 390, height: 844 })).toEqual({ width: 390, height: 749, scale: 1 })
    const long = shotOutput({ top: 0, bottom: 0, bands: [] }, { width: 1179, height: 8192 })
    expect(long).toEqual({ width: 590, height: 4096, scale: 0.5 })
    expect(productOutput({ x: 0, y: 0, width: 4000, height: 1000 })).toEqual({ width: 2048, height: 512, scale: 0.512 })
    expect(productOutput({ x: 5, y: 5, width: 300, height: 200 })).toEqual({ width: 300, height: 200, scale: 1 })
  })
})

describe('스크린샷 읽기 기능 표', () => {
  it('작업 목록은 결과를 양식에서 본다고 알리고, 공통 제안 창으로 열면 그 뜻을 말한다', () => {
    const view = AI_FEATURE_VIEWS[SCREENSHOT_FEATURE]!
    expect(view).toMatchObject({ title: '상품 스크린샷 읽기', sends: '자른 스크린샷' })
    expect(view.elsewhere).toContain('가구 등록 양식')
    expect(() => view.toSuggestions({}, { scene: {} as never, jobId: 'j', request: null })).toThrow('가구 등록 양식에서 봅니다')
  })
})

describe('양식 제안 묶음', () => {
  const drafts: LibrarySuggestionDraft[] = [
    { field: 'name', value: '읽은 소파', source: 'ai', confidence: 0.8 },
    { field: 'size.width', value: { mm: 2000, estimated: false }, source: 'ai', confidence: 0.9 },
    { field: 'options', value: Array.from({ length: 21 }, (_, i) => ({ id: `o${i}`, name: `옵션 ${i}`, type: 'choice', values: [{ id: 'a', name: 'A' }] })), source: 'ai' },
  ]

  it('지금 양식에 넣을 수 없는 초안은 빼고 알리며, 지금 값과 같은 것은 보이지 않는다', () => {
    const item = formItem(blankItem('n'), { ...formDraft(), size: { ...formDraft().size, width: { mm: 2000, estimated: false, source: 'ai' } } })
    const { suggestions, rows, dropped } = formSuggestions(item, drafts)
    expect(dropped).toEqual(['options'])
    expect(suggestions.items.map((s) => s.field)).toEqual(['name', 'size.width'])
    expect(rows.map((r) => r.item.field)).toEqual(['name'])
    expect(rows[0]).toMatchObject({ selected: true, userValue: false })
  })
})

function formDraft() {
  const item = createItem({ id: 'n', name: '새 가구' })
  return {
    ...structuredClone(item), name: '', confirmed: [],
    size: { width: { mm: undefined, estimated: false, source: undefined }, depth: { mm: undefined, estimated: false, source: undefined }, height: { mm: undefined, estimated: false, source: undefined } },
  } as unknown as Parameters<typeof formItem>[1]
}

describe('되묻기 답의 열쇠', () => {
  const PHONE = { width: 1170, height: 2532 }
  const dim = (d: Partial<DimensionReading> & Pick<DimensionReading, 'axis' | 'image'>): DimensionReading => ({
    text: '', value: null, unit: null, scope: 'overall', label: null, option: null, confidence: 0.9, ...d,
  })
  /** 0번 장에 '좌면 45', 1번 장에 '팔걸이 60'(둘 다 단위 없음), 깊이는 장마다 90·95·100cm. 2번 장은 처음에 상품 아님이다 */
  const response = (): ScreenshotResponse => ({
    screenshots: [0, 1, 2].map((image) => ({ image, product: image < 2 ? 'p' : null, box: null })),
    products: [{
      key: 'p', name: '시험 소파', category: 'sofa', brand: null, price: null, color: null, options: [], confidence: 0.8,
      dimensions: [
        dim({ image: 0, axis: 'height', value: 45, scope: 'part', label: '좌면 높이', text: '좌면 45' }),
        dim({ image: 1, axis: 'height', value: 60, scope: 'part', label: '팔걸이 높이', text: '팔걸이 60' }),
        dim({ image: 0, axis: 'depth', value: 90, unit: 'cm', text: 'D90cm' }),
        dim({ image: 1, axis: 'depth', value: 95, unit: 'cm', text: 'D95cm' }),
        dim({ image: 2, axis: 'depth', value: 100, unit: 'cm', text: 'D100cm' }),
      ],
    }],
  })
  const reading = scaleScreenshotResponse(response(), [PHONE, PHONE, PHONE].map((s) => ({ sent: s, original: s })))
  const productOf = (assignment = defaultScreenshotAssignment(reading)): ScreenshotProduct =>
    groupScreenshots(reading, { assignment }).products[0]!
  const answer = (product: ScreenshotProduct, id: string, mm: number, answers = new Map<string, number>()) =>
    new Map(answers).set(questionKey(product, product.questions.find((q) => q.id === id)!), mm)
  const references = (product: ScreenshotProduct) => product.drafts.find((d) => d.field === 'references')?.value

  it('장을 옮겨 같은 id가 다른 참고 치수를 가리키면 앞 답을 쓰지 않는다', () => {
    const before = productOf()
    expect(before.questions.map((q) => [q.id, q.target])).toEqual([
      ['size.depth', { kind: 'size', axis: 'depth' }],
      ['reference.0', { kind: 'reference', name: '좌면 높이' }],
      ['reference.1', { kind: 'reference', name: '팔걸이 높이' }],
    ])
    const answers = answer(before, 'reference.0', 450)
    expect(references(answeredProduct(before, answers))).toEqual([{ name: '좌면 높이', mm: 450 }])

    // 0번 장을 '상품 아님'으로 옮기면 reference.0은 팔걸이 높이가 되고, 깊이는 한 값(95cm)만 남아 묻지 않는다.
    const after = productOf(moveScreenshot(defaultScreenshotAssignment(reading), 0, null))
    expect(after.questions.find((q) => q.id === 'reference.0')?.target).toEqual({ kind: 'reference', name: '팔걸이 높이' })
    const applied = answeredProduct(after, answers)
    expect(references(applied)).toBeUndefined()
    expect(applied.questions.map((q) => q.id)).toEqual(['reference.0'])
  })

  it('장을 옮겨도 같은 질문이면 답을 그대로 쓰고, 크기 축의 질문이 바뀌면(장마다 다른 값) 다시 묻는다', () => {
    const before = productOf()
    const answers = answer(before, 'reference.1', 600, answer(before, 'size.depth', 900))
    const done = answeredProduct(before, answers)
    expect(done.questions.map((q) => q.id)).toEqual(['reference.0'])
    expect(done.drafts.find((d) => d.field === 'size.depth')?.value).toEqual({ mm: 900, estimated: false })

    // 2번 장(D100cm)을 이 상품으로 옮기면 깊이 질문의 선택지가 바뀐다. 팔걸이 높이 질문은 그대로다.
    const after = productOf(moveScreenshot(defaultScreenshotAssignment(reading), 2, 'p'))
    expect(after.questions.find((q) => q.id === 'size.depth')?.choices.map((c) => c.mm)).toEqual([900, 950, 1000])
    const applied = answeredProduct(after, answers)
    expect(applied.questions.map((q) => q.id)).toEqual(['size.depth', 'reference.0'])
    expect(applied.drafts.find((d) => d.field === 'size.depth')).toBeUndefined()
    expect(references(applied)).toEqual([{ name: '팔걸이 높이', mm: 600 }])
  })
})

describe('옵션 값 치수의 되묻기(4a55fb9 뒤 app 후속)', () => {
  const PHONE = { width: 1170, height: 2532 }
  const dim = (d: Partial<DimensionReading> & Pick<DimensionReading, 'axis'>): DimensionReading => ({
    image: 0, text: '', value: null, unit: null, scope: 'overall', label: null, option: null, confidence: 0.9, ...d,
  })
  /**
   * 색상 회색·베이지 소파. 회색 깊이는 90mm로, 베이지 깊이는 단위 없이 90으로 읽혔다(되묻는다).
   * 베이지를 90mm로 답하면 두 값이 같아져 보통 깊이 90mm가 되고, 소파로는 너무 작아 '이상한 값' 질문이 새로 생긴다.
   * 900mm로 답하면 값이 달라 깊이 치수 목록 옵션이 된다. extra로 치수를 더한다.
   */
  const productOf = (extra: DimensionReading[] = []): ScreenshotProduct => {
    const response: ScreenshotResponse = {
      screenshots: [{ image: 0, product: 'p', box: null }],
      products: [{
        key: 'p', name: '시험 소파', category: 'sofa', brand: null, price: null, color: null, confidence: 0.8,
        options: [{ name: '색상', values: ['회색', '베이지'] }],
        dimensions: [
          dim({ axis: 'width', value: 200, unit: 'cm', text: 'W 200cm' }),
          dim({ axis: 'depth', value: 90, unit: 'mm', option: '회색', text: '회색 D 90mm' }),
          dim({ axis: 'depth', value: 90, option: '베이지', text: '베이지 D 90' }),
          ...extra,
        ],
      }],
    }
    const reading = scaleScreenshotResponse(response, [{ sent: PHONE, original: PHONE }])
    return groupScreenshots(reading, { assignment: defaultScreenshotAssignment(reading) }).products[0]!
  }
  const keyOf = (product: ScreenshotProduct, id: string, answers: ReadonlyMap<string, number> = new Map()) =>
    answerQuestions(product, answers).questions.find((s) => s.question.id === id)!.key
  const shown = (product: ScreenshotProduct, answers: ReadonlyMap<string, number>) =>
    answerQuestions(product, answers).questions.map((s) => [s.question.id, s.question.reason, s.answer])
  const draft = (product: ScreenshotProduct, field: string) => product.drafts.find((d) => d.field === field)?.value

  it('옵션 답으로 새로 생긴 질문이 보이고, 답한 옵션 질문은 답과 함께 남으며, 새 질문에 답하면 그 축 초안이 생긴다', () => {
    const base = productOf()
    expect(base.questions.map((q) => q.id)).toEqual(['option.0.1.depth'])
    const option = keyOf(base, 'option.0.1.depth')
    let answers = changeAnswer(base, new Map(), option, 90)
    // 새 질문(보통 깊이의 이상한 값)은 그것을 만든 옵션 질문 바로 뒤에 보인다.
    expect(shown(base, answers)).toEqual([['option.0.1.depth', 'NO_UNIT', 90], ['size.depth', 'UNUSUAL', undefined]])
    expect(draft(answerQuestions(base, answers).product, 'size.depth')).toBeUndefined()
    answers = changeAnswer(base, answers, keyOf(base, 'size.depth', answers), 900)
    expect(shown(base, answers)).toEqual([['option.0.1.depth', 'NO_UNIT', 90], ['size.depth', 'UNUSUAL', 900]])
    const done = answerQuestions(base, answers).product
    expect(done.questions).toEqual([])
    expect(draft(done, 'size.depth')).toEqual({ mm: 900, estimated: false })
    expect(answeredProduct(base, answers).drafts).toEqual(done.drafts)
  })

  it('옵션 답을 되돌리거나 바꿔 새 질문이 사라지면 그 질문의 답도 지워져, 같은 질문이 다시 생겨도 답하지 않은 것으로 보인다', () => {
    const base = productOf()
    const option = keyOf(base, 'option.0.1.depth')
    const first = changeAnswer(base, new Map(), option, 90)
    const unusual = keyOf(base, 'size.depth', first)
    const both = changeAnswer(base, first, unusual, 900)
    // 되돌리기('답 바꾸기')
    const reverted = changeAnswer(base, both, option, null)
    expect([...reverted.keys()]).toEqual([])
    expect(shown(base, reverted)).toEqual([['option.0.1.depth', 'NO_UNIT', undefined]])
    expect(draft(answerQuestions(base, reverted).product, 'size.depth')).toBeUndefined()
    // 다른 값으로 바꾸면 새 질문 없이 깊이 치수 목록 옵션이 된다. 앞 답(900)은 어디에도 들어가지 않는다.
    const changed = changeAnswer(base, both, option, 900)
    expect([...changed.entries()]).toEqual([[option, 900]])
    const product = answerQuestions(base, changed).product
    expect(shown(base, changed)).toEqual([['option.0.1.depth', 'NO_UNIT', 900]])
    expect(draft(product, 'size.depth')).toBeUndefined()
    expect(draft(product, 'options')).toMatchObject([{ type: 'dimension', axis: 'depth', values: [90, 900] }])
    // 다시 90으로 답하면 새 질문은 답하지 않은 상태로 다시 묻는다.
    expect(shown(base, changeAnswer(base, changed, option, 90))).toEqual([['option.0.1.depth', 'NO_UNIT', 90], ['size.depth', 'UNUSUAL', undefined]])
  })

  it('옵션 답으로 사라진 보통 치수 질문은 보이지 않고, 그 답은 다른 질문에 들어가지 않는다', () => {
    // 옵션 없는 깊이 'D 9'(단위 없음)도 있다. 옵션 답이 900이면 깊이는 옵션이 정해 보통 깊이 질문이 없어진다.
    const base = productOf([dim({ axis: 'depth', value: 9, text: 'D 9' })])
    expect(base.questions.map((q) => q.id)).toEqual(['size.depth', 'option.0.1.depth'])
    const plain = keyOf(base, 'size.depth')
    const option = keyOf(base, 'option.0.1.depth')
    // 보통 깊이를 먼저 답하고 옵션에 답해도 옵션 답이 먼저 들어가 결과가 같다.
    const answers = changeAnswer(base, changeAnswer(base, new Map(), plain, 90), option, 900)
    expect(answers.has(plain)).toBe(false)
    expect(shown(base, answers)).toEqual([['option.0.1.depth', 'NO_UNIT', 900]])
    const product = answerQuestions(base, answers).product
    expect(draft(product, 'size.depth')).toBeUndefined()
    expect(draft(product, 'options')).toMatchObject([{ type: 'dimension', axis: 'depth', values: [90, 900] }])
    // 지워지지 않은 답 목록을 그대로 주어도(다른 탭 등) 넣는 순서는 옵션 답이 먼저다.
    const raw = new Map([[plain, 90], [option, 900]])
    expect(answerQuestions(base, raw).product.drafts).toEqual(product.drafts)
  })

  it('옵션만 다른 두 질문은 열쇠가 달라 한 답이 둘에 들어가지 않고, 옵션 없는 질문의 열쇠는 예전과 같다', () => {
    const base = productOf([
      dim({ axis: 'height', value: 85, option: '회색', text: 'H 85' }),
      dim({ axis: 'height', value: 85, option: '베이지', text: 'H 85' }),
      dim({ axis: 'height', value: 45, scope: 'part', label: '좌면 높이', text: '좌면 45' }),
    ])
    const grey = base.questions.find((q) => q.id === 'option.0.0.height')!
    const beige = base.questions.find((q) => q.id === 'option.0.1.height')!
    // 근거 글·까닭·선택지가 같아도(문장만 옵션 값이 다르다) 열쇠는 다르다.
    expect({ ...grey, id: '', target: null, message: '' }).toEqual({ ...beige, id: '', target: null, message: '' })
    expect(questionKey(base, grey)).not.toBe(questionKey(base, beige))
    expect(JSON.parse(questionKey(base, grey))[1]).toEqual(['size', 'height', '색상', '회색'])
    const answers = changeAnswer(base, new Map(), questionKey(base, grey), 850)
    const list = answerQuestions(base, answers).questions
    expect(list.find((s) => s.question.id === 'option.0.0.height')?.answer).toBe(850)
    expect(list.find((s) => s.question.id === 'option.0.1.height')?.answer).toBeUndefined()
    // 옵션 없는 질문의 열쇠: 옵션 질문이 생기기 전 공식 그대로의 글자다(이미 받은 답이 계속 맞는다).
    const old = (q: DimensionQuestion) => JSON.stringify([
      'p', q.target.kind === 'size' ? ['size', q.target.axis] : ['reference', q.target.name], q.reason,
      q.readings.map((r) => [r.image, r.text]), q.choices.map((c) => c.mm),
    ])
    const seat = base.questions.find((q) => q.id === 'reference.0')!
    expect(seat.target).toEqual({ kind: 'reference', name: '좌면 높이' })
    expect(questionKey(base, seat)).toBe(old(seat))
    const other = productOf()
    const unusual = answerQuestions(other, changeAnswer(other, new Map(), keyOf(other, 'option.0.1.depth'), 90)).product.questions[0]!
    expect(unusual.target).toEqual({ kind: 'size', axis: 'depth' })
    expect(questionKey(other, unusual)).toBe(old(unusual))
  })

  it('질문 이름에 옵션 이름과 값을 보인다(답한 뒤에는 질문 문장이 보이지 않으므로)', async () => {
    const { questionLabel } = await import('../src/ui/ScreenshotAi.tsx')
    const base = productOf([dim({ axis: 'height', value: 45, scope: 'part', label: '좌면 높이', text: '좌면 45' })])
    const option = base.questions.find((q) => q.id === 'option.0.1.depth')!
    expect(questionLabel(option)).toBe('옵션 ‘색상 베이지’의 깊이')
    expect(questionLabel(base.questions.find((q) => q.id === 'reference.0')!)).toBe('참고 치수 좌면 높이')
    expect(questionLabel({ ...option, target: { kind: 'size', axis: 'depth' } })).toBe('깊이')
  })

  it('링크로 채우기의 정리 결과(pageTextProduct)도 복사 없이 옵션 답을 받아 새 질문을 보인다', () => {
    const page = pageTextProduct({
      product: {
        name: '시험 소파', category: 'sofa', brand: null, price: null, color: null, confidence: 0.8,
        options: [{ name: '색상', values: ['회색', '베이지'] }],
        dimensions: [
          { text: '회색 D 90mm', value: 90, unit: 'mm', axis: 'depth', scope: 'overall', label: null, option: '회색', confidence: 0.9 },
          { text: '베이지 D 90', value: 90, unit: null, axis: 'depth', scope: 'overall', label: null, option: '베이지', confidence: 0.9 },
        ],
      },
    })!
    const answers = changeAnswer(page, new Map(), keyOf(page, 'option.0.1.depth'), 90)
    expect(shown(page, answers)).toEqual([['option.0.1.depth', 'NO_UNIT', 90], ['size.depth', 'UNUSUAL', undefined]])
  })

  it('복사한 묶음에는 옵션 답이 들어가지 않으므로, 답한 것으로 보이지 않고 오류를 남긴다(조용히 버리지 않는다)', () => {
    const base = productOf()
    const answers = changeAnswer(base, new Map(), keyOf(base, 'option.0.1.depth'), 90)
    const errors: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { errors.push(args) }
    try {
      const copied = answerQuestions({ ...base }, answers)
      expect(copied.questions.map((s) => [s.question.id, s.answer])).toEqual([['option.0.1.depth', undefined]])
      expect(errors).toHaveLength(1)
    } finally {
      console.error = original
    }
    // groupScreenshots가 돌려준 그대로면 들어간다.
    expect(answerQuestions(base, answers).questions[0]!.answer).toBe(90)
  })
})
