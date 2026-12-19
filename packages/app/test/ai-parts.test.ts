import { applyUpdate, createItem, partsRequestOptions, type FurnitureItem, type PartsResponse } from '@home-renderer/furniture'
import { deltaE2000, hexToRgb, srgbToLab, type PixelImage } from '@home-renderer/photo-analysis'
import { describe, expect, it } from 'vitest'
import { AI_FEATURE_VIEWS } from '../src/state/ai/features.ts'
import { PARTS_FEATURE, colorDraft, partsReview, productColor, readPartsJob, type PartsJob } from '../src/state/ai/parts.ts'

/** 부품 3D 제안과 사진 색 상자(M4-11)의 앱 쪽 계산. 사진은 코드로 칠한 합성 픽셀이다. */

type Rgb = [number, number, number]

/** 바탕색 위에 네모들을 칠한 RGBA 픽셀 */
function paint(width: number, height: number, background: Rgb, boxes: [Rgb, number, number, number, number][] = []): PixelImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const hit = boxes.findLast(([, bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh)
      const [r, g, b] = hit ? hit[0] : background
      data.set([r, g, b, 255], (y * width + x) * 4)
    }
  }
  return { data, width, height }
}

const near = (hex: string | null, rgb: Rgb, limit = 2) => {
  expect(hex).not.toBeNull()
  const [r, g, b] = hexToRgb(hex!)
  expect(deltaE2000(srgbToLab(r, g, b), srgbToLab(...rgb))).toBeLessThan(limit)
}

const BROWN: Rgb = [139, 90, 60]
const WHITE: Rgb = [250, 250, 250]

describe('상품 사진의 대표색(기준 3)', () => {
  it('흰 배경 위 상품이면 배경을 빼고 상품 색을 낸다(빼지 않으면 배경색이 나온다)', () => {
    // 상품이 넓이의 약 30%라 배경을 빼지 않으면 중앙값이 흰색이다.
    const photo = paint(200, 200, WHITE, [[BROWN, 60, 50, 80, 150]])
    near(productColor(photo), BROWN)
  })

  it('상품 영역 상자 안만 잰다', () => {
    const shot = paint(300, 600, [20, 20, 20], [[WHITE, 0, 100, 300, 300], [BROWN, 100, 150, 100, 200], [[200, 0, 0], 0, 560, 300, 40]])
    near(productColor(shot, { x: 0, y: 100, width: 300, height: 300 }), BROWN)
    // 상자 밖(검은 상태 표시줄, 빨간 탭 막대)을 넣으면 달라진다(대조군).
    const whole = productColor(shot)
    const [r, g, b] = hexToRgb(whole!)
    expect(deltaE2000(srgbToLab(r, g, b), srgbToLab(...BROWN))).toBeGreaterThan(5)
  })

  it('상품이 사진을 채우면(테두리도 상품 색) 빼지 않고 그 색을 낸다', () => {
    near(productColor(paint(120, 120, [128, 128, 128], [[[60, 60, 60], 50, 100, 20, 20]])), [128, 128, 128])
  })

  it('색이 있는 배경은 배경으로 보지 않는다', () => {
    // 초록 테두리가 넓지만 무채색이 아니라 빼지 않는다. 가운데 상품(초록보다 좁음)이 아니라 초록이 나온다.
    near(productColor(paint(100, 100, [40, 160, 60], [[BROWN, 40, 40, 20, 20]])), [40, 160, 60])
  })

  it('밝기 상·하위의 그림자·반사는 잘라 낸다', () => {
    const photo = paint(200, 200, WHITE, [[BROWN, 40, 40, 120, 120], [[10, 10, 10], 40, 140, 120, 20], [[255, 255, 230], 40, 40, 120, 10]])
    near(productColor(photo), BROWN, 3)
  })

  it('너무 작은 영역은 잴 수 없다', () => {
    expect(productColor(paint(10, 10, WHITE), { x: 3, y: 3, width: 1, height: 1 })).toBeNull()
  })

  it('색 제안은 AI 출처의 소문자 #rrggbb다', () => {
    expect(colorDraft('#AABBCC')).toEqual({ field: 'color', value: '#aabbcc', source: 'ai', confidence: 0.6 })
  })
})

const e = (ratio: number, mm = 0) => ({ ratio, mm })
const whole = { from: e(0), to: e(1) }
const response = (extra: Partial<PartsResponse> = {}): PartsResponse => ({
  parts: [
    { type: 'box', name: '상판', x: whole, y: whole, z: { from: e(1, -30), to: e(1) }, color: null },
    { type: 'box', name: '가운데 서랍', x: { from: e(0.5, -350), to: e(0.5, 350) }, y: { from: e(1, -20), to: e(1) }, z: { from: e(0.6), to: e(1, -30) }, color: null },
  ],
  module: [], estimates: { width: null, depth: 600, height: null }, confidence: 0.8, ...extra,
})

function desk(patch: (item: FurnitureItem) => FurnitureItem = (i) => i): FurnitureItem {
  return patch(applyUpdate(createItem({ id: 'd', name: '책상', category: 'desk' }), { size: { width: { mm: 1200 }, height: { mm: 750 } } }).item)
}

describe('부품 제안 결과(기준 1, 2, 4)', () => {
  it('기능 표에 있고, 결과는 가구 등록 양식에서 본다', () => {
    expect(AI_FEATURE_VIEWS[PARTS_FEATURE]?.elsewhere).toMatch(/가구 등록 양식/)
    expect(() => AI_FEATURE_VIEWS[PARTS_FEATURE]!.toSuggestions({}, { scene: {} as never, jobId: 'j', request: null })).toThrow(/양식/)
  })

  it('서버 결과를 다시 검사한다', () => {
    const options = partsRequestOptions(desk())
    expect(readPartsJob({ version: 1, options, response: response() })).toEqual({ options, response: response() })
    expect(() => readPartsJob({ version: 2, options, response: response() })).toThrow(/형식이 맞지 않습니다/)
    expect(() => readPartsJob({ version: 1, options: { ...options, category: 'x' }, response: response() })).toThrow(/형식이 맞지 않습니다/)
    expect(() => readPartsJob({ version: 1, options, response: { ...response(), parts: [] } })).toThrow(/형식이 맞지 않습니다/)
    expect(() => readPartsJob(null)).toThrow(/형식이 맞지 않습니다/)
  })

  it('맞는 부품, 짐작한 깊이(추정), 대표색을 함께 제안하고 기본으로 고른다', () => {
    const job: PartsJob = { options: partsRequestOptions(desk()), response: response() }
    const review = partsReview(desk(), job, '#8b5a3c')
    expect(review.plan.rejected).toEqual([])
    expect(review.rows.map((r) => [r.item.field, r.selected])).toEqual([['parts', true], ['size.depth', true], ['color', true]])
    expect(review.rows[1]!.item.value).toEqual({ mm: 600, estimated: true })
  })

  it('너비 최소에서 서랍이 밖으로 나가면 부품 제안이 없고(기본 모양 유지), 추정 치수와 색은 남는다', () => {
    const narrow = desk((i) => ({ ...i, options: [{ id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [600, 1200] }] }))
    const review = partsReview(narrow, { options: partsRequestOptions(narrow), response: response() }, '#8b5a3c')
    expect(review.plan.rejected).toMatchObject([{ name: '가운데 서랍', kind: 'outside' }])
    expect(review.rows.map((r) => r.item.field)).toEqual(['size.depth', 'color'])
  })

  it('양식에 사용자가 정한 색은 고르지 않은 상태로 보인다', () => {
    const own = applyUpdate(desk(), { color: '#112233' }).item
    const review = partsReview(own, { options: partsRequestOptions(own), response: response() }, '#8b5a3c')
    expect(review.rows.find((r) => r.item.field === 'color')).toMatchObject({ userValue: true, selected: false, current: '#112233' })
  })
})
