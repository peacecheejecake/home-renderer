// 모델 선택. 기능 이름은 바깥(서버)이 정하고, 이 패키지는 이름의 뜻을 모른다.

/** 사용자가 확정한 기본 모델(요구사항 5.1). */
export const DEFAULT_MODEL = 'claude-sonnet-5-5'

const FEATURE_NAME = /^[A-Z][A-Z0-9_]*$/

/** 기능별 모델 설정 변수 이름. 예: FLOORPLAN → HOME_RENDERER_AI_MODEL_FLOORPLAN */
export function modelEnvName(feature: string): string {
  if (!FEATURE_NAME.test(feature)) throw new Error(`기능 이름은 대문자와 밑줄만 쓴다: ${feature}`)
  return `HOME_RENDERER_AI_MODEL_${feature}`
}

/** 기능별 설정값이 있으면 그것을, 없거나 비었으면 기본 모델을 돌려준다. */
export function modelFor(feature: string, env: Readonly<Record<string, string | undefined>>, fallback = DEFAULT_MODEL): string {
  const value = env[modelEnvName(feature)]?.trim()
  return value ? value : fallback
}

export interface ImageLimits {
  /** 긴 변 최대 픽셀 */
  readonly maxEdge: number
  /** 시각 토큰 최대 개수 */
  readonly maxTokens: number
}

// 공식 문서 Vision의 해상도 표(2026-12-19 확인). Claude 4.7 이후 모델은 고해상도 단계다.
export const HIGH_RES_LIMITS: ImageLimits = { maxEdge: 2576, maxTokens: 4784 }
export const STANDARD_LIMITS: ImageLimits = { maxEdge: 1568, maxTokens: 1568 }

const STANDARD_TIER = new Set([
  'claude-sonnet-4-6',
  'claude-opus-4-6',
  'claude-haiku-4-5',
  'claude-haiku-4-5-20251001',
  'claude-opus-4-5',
  'claude-opus-4-5-20251101',
])

/**
 * 모델의 이미지 한도. 모르는 모델은 고해상도로 본다.
 * 틀려도 좌표가 어긋나지는 않는다: 이미지 블록마다 oversized_image: 'error'를 붙이므로
 * 한도를 넘으면 서버가 줄이지 않고 거절한다.
 */
export function imageLimitsFor(model: string): ImageLimits {
  return STANDARD_TIER.has(model) ? STANDARD_LIMITS : HIGH_RES_LIMITS
}
