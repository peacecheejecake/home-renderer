import { z } from 'zod'
import {
  SCREENSHOT_LIMITS, SCREENSHOT_RESPONSE_VERSION, checkScreenshotResponse, screenshotEntrySchema, screenshotProductSchema,
  type ScreenshotBox, type ScreenshotImageSize, type ScreenshotResponse,
} from './response.ts'

/**
 * 응답 좌표를 원래 스크린샷 크기로 옮긴 결과(M4-8의 regionsImage → photo와 같은 방식).
 * 서버는 모델 한도에 맞춰 줄여 보내므로 상자는 줄인 이미지의 픽셀이다. 앱은 원래 이미지를 자르므로
 * 서버 작업 결과(finish)로 이것을 돌려준다. 상자는 원래 이미지 안의 정수 픽셀 사각형이다.
 */
export interface ScreenshotReading {
  readonly version: typeof SCREENSHOT_RESPONSE_VERSION
  /** 보낸 순서의 원래 스크린샷 크기 */
  readonly images: readonly ScreenshotImageSize[]
  readonly screenshots: ScreenshotResponse['screenshots']
  readonly products: ScreenshotResponse['products']
}

/** 이보다 작게 잘리는 상품 영역은 가구 사진으로 쓸 수 없어 버린다(원래 이미지 픽셀) */
export const MIN_PRODUCT_CROP = 32

/** 서버가 보낸 이미지 하나의 크기. 원래 좌표 = 보낸 좌표 × (original / sent) */
export interface SentScreenshot {
  readonly sent: ScreenshotImageSize
  readonly original: ScreenshotImageSize
}

/** 보낸 이미지 좌표의 상자를 원래 이미지의 정수 픽셀 사각형으로. 이미지 안으로 자르고, 너무 작으면 null */
export function scaleBox(box: ScreenshotBox, image: SentScreenshot): ScreenshotBox | null {
  const fx = image.original.width / image.sent.width
  const fy = image.original.height / image.sent.height
  const left = Math.max(0, Math.floor(box.x * fx))
  const top = Math.max(0, Math.floor(box.y * fy))
  const right = Math.min(image.original.width, Math.ceil((box.x + box.width) * fx))
  const bottom = Math.min(image.original.height, Math.ceil((box.y + box.height) * fy))
  if (!(right - left >= MIN_PRODUCT_CROP && bottom - top >= MIN_PRODUCT_CROP)) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/**
 * 검사를 통과한 응답(보낸 이미지 좌표)을 원래 이미지 좌표로 옮긴다. images는 보낸 순서다.
 * 글자는 그대로 둔다. 정리(길이, 방향 문자)는 양식 제안을 만들 때 한다(drafts.ts).
 */
export function scaleScreenshotResponse(value: ScreenshotResponse, images: readonly SentScreenshot[]): ScreenshotReading {
  return {
    version: SCREENSHOT_RESPONSE_VERSION,
    images: images.map((i) => ({ width: i.original.width, height: i.original.height })),
    screenshots: value.screenshots.map((s) => {
      const image = images[s.image]
      return { ...s, box: s.box && image ? scaleBox(s.box, image) : null }
    }),
    products: value.products,
  }
}

const size = z.strictObject({ width: z.int().positive(), height: z.int().positive() })

export const screenshotReadingSchema = z.strictObject({
  version: z.literal(SCREENSHOT_RESPONSE_VERSION),
  images: z.array(size).min(1).max(SCREENSHOT_LIMITS.images),
  screenshots: z.array(screenshotEntrySchema).max(SCREENSHOT_LIMITS.images),
  products: z.array(screenshotProductSchema).max(SCREENSHOT_LIMITS.products),
})

export type ScreenshotReadingParse =
  | { readonly ok: true; readonly value: ScreenshotReading }
  | { readonly ok: false; readonly problems: readonly string[] }

/**
 * 서버 작업 결과(또는 저장해 둔 결과)를 다시 검사한다. 서버를 거쳐 온 자료라도 앱은 믿지 않는다.
 * 옮긴 뒤의 상자는 원래 이미지 안의 정수 사각형이어야 한다.
 */
export function parseScreenshotReading(raw: unknown): ScreenshotReadingParse {
  const parsed = screenshotReadingSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }
  const reading = parsed.data
  const problems = checkScreenshotResponse(reading, reading.images)
  reading.screenshots.forEach((s, i) => {
    const image = reading.images[s.image]
    const b = s.box
    if (!b || !image) return
    const ok = [b.x, b.y, b.width, b.height].every(Number.isInteger)
      && b.x >= 0 && b.y >= 0 && b.x + b.width <= image.width && b.y + b.height <= image.height
    if (!ok) problems.push(`screenshots[${i}]: 상자가 원래 이미지 안의 정수 사각형이 아니다`)
  })
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: reading }
}
