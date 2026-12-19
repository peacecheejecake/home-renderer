import { furnitureCategories } from '@home-renderer/scene-core'
import { z } from 'zod'
import { cleanLine } from '../product-page.ts'

/**
 * 상품 스크린샷 읽기 응답 형식(계획 M4 2.8, FN-3·9·10·11). Claude는 여러 장의 스크린샷에서 장마다 상품 영역 상자,
 * 어느 장이 같은 상품인지, 이름과 읽은 치수(값, 단위 표기 원문, 축, 전체·부분)를 적기만 한다.
 * 단위 환산, 되묻기, 묶음 합치기, 자를 영역의 좌표 옮기기는 코드가 한다(drafts.ts, scale.ts).
 *
 * 구조화 출력 제한 때문에 선택 필드(optional)를 쓰지 않고 null로 비운다. min·max 같은 제약은
 * 보낼 때 빠지지만 받은 뒤 이 스키마로 다시 검사하므로 지켜진다. 판 번호는 형식이 바뀔 때 올린다.
 * M4-1 실측 전에 정한 형식이라 실측 결과에 따라 바뀔 수 있다.
 */
export const SCREENSHOT_RESPONSE_VERSION = 1

/** 응답 항목 수와 글자 수의 한도. 넘으면 응답 전체를 받지 않는다. */
export const SCREENSHOT_LIMITS = {
  /** 한 요청의 스크린샷 수. 1GB 서버에서 긴 스크린샷을 하나씩 풀어 준비하므로 작게 둔다. M4-1에서 다시 정한다 */
  images: 6,
  products: 6,
  /** 상품 하나의 치수 읽기 수 */
  dimensions: 60,
  options: 10,
  /** 옵션 하나의 값 수 */
  values: 30,
  /**
   * 응답 글자의 상한. 라이브러리 글자 한도(100)보다 넉넉히 받고 정리할 때 자른다.
   * 이름이 조금 길다고 응답 전체를 버리지 않기 위해서다.
   */
  text: 300,
} as const

/** 치수를 잴 축. other는 지름, 좌면 높이처럼 세 축이 아닌 것이며 참고 치수로만 쓴다. */
export const SCREENSHOT_AXES = ['width', 'depth', 'height', 'other'] as const
export type ScreenshotAxis = (typeof SCREENSHOT_AXES)[number]

const text = z.string().max(SCREENSHOT_LIMITS.text)
const confidence = z.number().min(0).max(1).describe('0~1. 잘 보이고 확실하면 1에 가깝다')
const imageIndex = z.int().min(0).max(SCREENSHOT_LIMITS.images - 1).describe('보낸 순서의 스크린샷 번호. 첫 장이 0')
const key = text.min(1).max(40).describe('응답 안에서 겹치지 않는 상품 이름표. 예: p1')

const boxSchema = z.strictObject({
  x: z.number().describe('왼쪽 위 x(픽셀)'),
  y: z.number().describe('왼쪽 위 y(픽셀)'),
  width: z.number().positive(),
  height: z.number().positive(),
})

export const screenshotEntrySchema = z.strictObject({
  image: imageIndex,
  product: key.nullable().describe('이 장이 보여 주는 상품의 key. 상품이 아닌 화면(광고, 목록, 알림만 있음)이면 null'),
  box: boxSchema.nullable()
    .describe('이 장에서 가구 사진이 보이는 영역(픽셀). 상태 표시줄, 알림, 단추, 글은 넣지 않는다. 가구 사진이 없으면 null'),
})

const dimensionSchema = z.strictObject({
  image: imageIndex.describe('이 치수를 읽은 스크린샷 번호'),
  text: text.describe('치수를 읽은 글자 그대로(예: "W1200 x D600 x H750 mm" 중 이 값에 해당하는 부분과 단위 표기)'),
  value: z.number().positive().nullable().describe('읽은 숫자 그대로. 단위를 바꾸지 않는다. 읽을 수 없으면 null'),
  unit: text.max(20).nullable()
    .describe('이 값에 붙거나 이 값이 속한 줄·표에 적힌 단위 표기 그대로(mm, cm, m, 센티 등). 어디에도 없으면 null'),
  axis: z.enum(SCREENSHOT_AXES).describe('가로(폭, W)는 width, 세로(깊이, D)는 depth, 높이(H)는 height, 그 밖(지름 등)은 other'),
  scope: z.enum(['overall', 'part']).describe('가구 전체의 바깥 치수면 overall, 내부 칸·서랍·상판 두께 같은 부분 치수면 part'),
  label: text.max(100).nullable().describe('부분 치수나 other 치수의 이름(예: 내부 칸 높이). 전체 치수면 null'),
  option: text.max(100).nullable().describe('이 치수가 특정 옵션 값에만 해당하면 그 옵션 값 이름(options의 values 중 하나). 아니면 null'),
  confidence,
})

const optionSchema = z.strictObject({
  name: text.min(1).max(100).describe('옵션 이름(예: 색상, 사이즈)'),
  values: z.array(text.min(1).max(100)).min(1).max(SCREENSHOT_LIMITS.values).describe('고를 수 있는 값 이름'),
})

export const screenshotProductSchema = z.strictObject({
  key,
  name: text.nullable().describe('상품 이름 그대로. 보이지 않으면 null'),
  category: z.enum(furnitureCategories).nullable().describe('가구 종류. 알 수 없으면 null'),
  brand: text.max(100).nullable(),
  price: text.max(100).nullable().describe('보이는 판매 가격 글자 그대로'),
  color: text.max(100).nullable().describe('이 상품의 색 이름. 고를 수 있는 색이 여럿이면 options에 적고 null'),
  options: z.array(optionSchema).max(SCREENSHOT_LIMITS.options),
  dimensions: z.array(dimensionSchema).max(SCREENSHOT_LIMITS.dimensions),
  confidence: confidence.describe('같은 상품으로 묶은 것과 이름이 맞는지. 0~1'),
})

export const screenshotResponseSchema = z.strictObject({
  screenshots: z.array(screenshotEntrySchema).max(SCREENSHOT_LIMITS.images).describe('보낸 스크린샷마다 하나'),
  products: z.array(screenshotProductSchema).max(SCREENSHOT_LIMITS.products),
})

export type ScreenshotResponse = z.infer<typeof screenshotResponseSchema>
export type ScreenshotEntry = ScreenshotResponse['screenshots'][number]
export type ScreenshotProductReading = ScreenshotResponse['products'][number]
export type DimensionReading = ScreenshotProductReading['dimensions'][number]
export type OptionReading = ScreenshotProductReading['options'][number]
export interface ScreenshotBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

export interface ScreenshotImageSize {
  readonly width: number
  readonly height: number
}

/**
 * 상품 key를 정리한 것. 모델이 쓴 글이라 제어·방향 문자를 지운다. 겹침 검사와 묶기는 정리한 key로 한다.
 * 정리해서 비면 '?'다(그런 key가 둘이면 겹침으로 거절된다).
 */
export function screenshotKey(key: string): string {
  return cleanLine(key, 40) ?? '?'
}

/**
 * 스키마로 알 수 없는 값의 범위와 서로 맞는지를 검사한다(계획 2.2, 5.1). 문제 목록을 돌려주고, 비면 통과다.
 * - 스크린샷 번호가 보낸 장 수 안이고, 장마다 한 번만 나온다.
 * - 상품 key가 (정리한 뒤에도) 겹치지 않고, 스크린샷의 product가 있는 key다.
 * - 상자가 이미지에서 이미지 크기만큼 넘게 벗어나지 않는다. 조금 나간 상자는 옮길 때 이미지 안으로 자른다(M4-8과 같다).
 */
export function checkScreenshotResponse(value: ScreenshotResponse, images: readonly ScreenshotImageSize[]): string[] {
  const problems: string[] = []
  const count = images.length
  const keys = new Set<string>()
  value.products.forEach((p, i) => {
    const k = screenshotKey(p.key)
    if (keys.has(k)) problems.push(`products[${i}]: key ${JSON.stringify(k)}가 겹친다`)
    keys.add(k)
    p.dimensions.forEach((d, j) => {
      if (d.image >= count) problems.push(`products[${i}].dimensions[${j}]: ${d.image}번 스크린샷은 보내지 않았다(${count}장)`)
    })
  })
  const seen = new Set<number>()
  value.screenshots.forEach((s, i) => {
    const where = `screenshots[${i}]`
    if (s.image >= count) {
      problems.push(`${where}: ${s.image}번 스크린샷은 보내지 않았다(${count}장)`)
      return
    }
    if (seen.has(s.image)) problems.push(`${where}: ${s.image}번 스크린샷이 두 번 나온다`)
    seen.add(s.image)
    if (s.product !== null && !keys.has(screenshotKey(s.product))) problems.push(`${where}: 없는 상품 ${JSON.stringify(screenshotKey(s.product))}`)
    if (s.box) {
      const { width: w, height: h } = images[s.image]!
      const b = s.box
      const ok = [b.x, b.y, b.width, b.height].every(Number.isFinite)
        && b.x >= -w && b.y >= -h && b.x + b.width <= 2 * w && b.y + b.height <= 2 * h
      if (!ok) problems.push(`${where}: 상자 (${b.x}, ${b.y}, ${b.width}×${b.height})가 이미지(${w}×${h})에서 너무 멀다`)
    }
  })
  return problems
}
