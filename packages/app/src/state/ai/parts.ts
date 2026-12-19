import {
  PARTS_RESPONSE_VERSION, partsPlan, partsRequestOptionsSchema, partsRequestSpec,
  type FurnitureItem, type LibrarySuggestionDraft, type PartsPlan, type PartsRequestOptions, type PartsResponse,
} from '@home-renderer/furniture'
import { computeSurfaceColors, deltaE2000, srgbToLab, type PixelImage, type Point } from '@home-renderer/photo-analysis'
import type { AiFeatureView } from './features.ts'
import { formSuggestions } from './screenshot.ts'

/**
 * 부품 3D 제안(M4-11, FN-2·FN-4)과 사진 색 상자의 앱 쪽 계산. 화면은 ui/PartsAi.tsx다.
 *
 * - 서버 PARTS 작업은 대표 사진과 확정 치수로 부품을 받아 보낸 옵션과 함께 돌려준다. 치수에 맞춰 보기(뒤집힘·범위 밖이면 버림)와
 *   양식 제안은 furniture partsPlan으로 이 브라우저가 그때의 양식 항목으로 한다.
 * - 대표색은 AI 없이 상품 사진(스크린샷에서 자른 상품 영역 등)의 픽셀로 잰다. 계산은 photo-analysis의 computeSurfaceColors를
 *   그대로 쓴다. furniture와 photo-analysis는 서로 참조하지 않으므로(기능 모듈끼리 직접 참조 금지) 여기서 잇는다.
 */

export const PARTS_FEATURE = 'PARTS'

/** 결과를 양식에서 보는 기능. 창을 닫으면 결과를 볼 곳이 없어 작업 목록에서는 안내만 보인다 */
export const partsFeature: AiFeatureView = {
  name: PARTS_FEATURE,
  title: '사진으로 3D 부품 제안',
  sends: '가구 사진',
  elsewhere: '결과는 가구 등록 양식의 ‘사진으로 3D 부품 제안’에서 봅니다.',
  toSuggestions() {
    throw new Error('부품 제안 결과는 가구 등록 양식에서 봅니다. 양식에서 다시 제안을 받아 주세요.')
  },
}

export interface PartsJob {
  options: PartsRequestOptions
  response: PartsResponse
}

/** 서버 결과(server src/ai/parts.ts의 PartsJobResult)를 다시 검사한다. 형식이 맞지 않으면 화면에 보일 문장으로 던진다 */
export function readPartsJob(raw: unknown): PartsJob {
  const r = raw as { version?: unknown; options?: unknown; response?: unknown } | null
  const options = partsRequestOptionsSchema.safeParse(r?.options)
  const parsed = r?.version === PARTS_RESPONSE_VERSION && options.success ? partsRequestSpec.parse(r.response, options.data) : null
  if (!parsed?.ok || !options.success) throw new Error('부품 제안 결과의 형식이 맞지 않습니다. 앱을 새로 고치거나 다시 받아 주세요.')
  return { options: options.data, response: parsed.value }
}

/** 대표색의 신뢰도. 상품 영역 안 배경을 어림으로 빼므로 높게 주지 않는다. M4-1에서 다시 정한다 */
export const PRODUCT_COLOR_CONFIDENCE = 0.6

/** 대표색을 재는 사본의 긴 변. 한 장에 수 밀리초다 */
export const COLOR_SIDE = 256

/** 이만큼 배경색에 가까운 픽셀은 배경으로 보고 뺀다(ΔE2000). 임시 기준값, M4-1에서 다시 정한다 */
const BACKGROUND_DELTA = 10
/** 테두리 띠의 이 비율 이상이 한 색이어야 배경으로 본다 */
const BACKGROUND_SHARE = 0.8
/** 배경으로 볼 색의 최대 채도(Lab a·b 거리). 상품 사진 배경은 대개 흰색·회색이다 */
const BACKGROUND_CHROMA = 12
/** 배경을 빼고 남은 픽셀이 영역의 이 비율보다 적으면 상품이 화면을 채운 것으로 보고 빼지 않는다 */
const MIN_PRODUCT_SHARE = 0.1

export interface PixelBox { x: number; y: number; width: number; height: number }

const rect = (b: PixelBox): Point[] => [
  { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
]

/**
 * 상품 사진의 대표색(FN-2의 '사진 색을 입힌 상자', 계획 1장 7). box는 pixels 좌표의 상품 영역이고, 없으면 사진 전체다.
 * 상품 사진은 흰 배경이 많아 그대로 재면 배경색이 나온다. 그래서 영역 테두리 띠가 거의 한 가지 무채색이면 그 색을 배경으로 보고
 * 가까운 픽셀을 뺀 뒤(투명으로 만들어 computeSurfaceColors가 건너뛰게 한다) 남은 픽셀의 밝기 상·하위를 잘라 중앙값을 낸다.
 * 상품이 영역을 거의 채워 남은 픽셀이 적으면 빼지 않고 잰다. 잴 수 없으면 null.
 */
export function productColor(pixels: PixelImage, box?: PixelBox): string | null {
  const x0 = Math.max(0, Math.floor(box?.x ?? 0))
  const y0 = Math.max(0, Math.floor(box?.y ?? 0))
  const x1 = Math.min(pixels.width, Math.ceil(box ? box.x + box.width : pixels.width))
  const y1 = Math.min(pixels.height, Math.ceil(box ? box.y + box.height : pixels.height))
  if (x1 - x0 < 2 || y1 - y0 < 2) return null
  const area = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
  const band = Math.max(1, Math.round(Math.min(area.width, area.height) * 0.06))
  const inner = { x: x0 + band, y: y0 + band, width: area.width - 2 * band, height: area.height - 2 * band }
  const measure = (image: PixelImage, excludes: PixelBox[], minPixels: number) => computeSurfaceColors({
    imageId: 'product',
    pixels: image,
    regions: {
      surfaces: [{ surface: 'floor', polygon: rect(area), confidence: 1 }],
      excludes: excludes.filter((b) => b.width > 0 && b.height > 0).map((b) => ({ kind: 'other' as const, polygon: rect(b) })),
    },
  }, { minPixels, minAreaRatio: 0 }).surfaces[0] ?? null

  const border = measure(pixels, [inner], 16)
  const total = area.width * area.height
  if (border && Math.hypot(border.lab.a, border.lab.b) <= BACKGROUND_CHROMA) {
    const masked = new Uint8ClampedArray(pixels.data)
    let ring = 0
    let ringBackground = 0
    let kept = 0
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * pixels.width + x) * 4
        const background = deltaE2000(srgbToLab(masked[i]!, masked[i + 1]!, masked[i + 2]!), border.lab) < BACKGROUND_DELTA
        const onRing = x < inner.x || y < inner.y || x >= inner.x + inner.width || y >= inner.y + inner.height
        if (onRing) {
          ring++
          if (background) ringBackground++
        }
        if (background) masked[i + 3] = 0
        else if (masked[i + 3]! >= 128) kept++
      }
    }
    if (ringBackground >= ring * BACKGROUND_SHARE && kept >= total * MIN_PRODUCT_SHARE) {
      const product = measure({ data: masked, width: pixels.width, height: pixels.height }, [], 16)
      if (product) return product.hex
    }
  }
  return measure(pixels, [], 16)?.hex ?? null
}

/** 대표색 제안 초안. 상품 영역은 AI(스크린샷 읽기)가 짚었거나 사용자가 고른 사진이라 출처는 'ai'로 둔다(확인 필요로 보인다) */
export const colorDraft = (hex: string): LibrarySuggestionDraft =>
  ({ field: 'color', value: hex.toLowerCase(), source: 'ai', confidence: PRODUCT_COLOR_CONFIDENCE })

/**
 * 지금 양식 항목으로 본 부품 제안: 치수에 맞춰 본 결과(plan)와 양식 제안 묶음. 부품이 맞지 않으면 묶음에 부품이 없다(기본 모양 유지).
 * color를 주면 대표색 제안을 함께 넣는다.
 */
export function partsReview(item: FurnitureItem, job: PartsJob, color: string | null) {
  const plan: PartsPlan = partsPlan(item, job.response)
  const drafts = color ? [...plan.drafts, colorDraft(color)] : plan.drafts
  return { plan, ...formSuggestions(item, drafts, 'parts') }
}
