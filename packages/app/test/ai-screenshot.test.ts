import {
  createItem, defaultScreenshotAssignment, groupScreenshots, moveScreenshot, scaleScreenshotResponse,
  type DimensionReading, type LibrarySuggestionDraft, type ScreenshotProduct, type ScreenshotResponse,
} from '@home-renderer/furniture'
import { blankItem, formItem } from '@home-renderer/furniture/ui'
import { describe, expect, it } from 'vitest'
import { AI_FEATURE_VIEWS } from '../src/state/ai/features.ts'
import {
  MIN_KEPT, SCREENSHOT_FEATURE, answeredProduct, defaultCrop, formSuggestions, normalizeCrop, productOutput, questionKey, shotOutput, statusBarHeight,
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
