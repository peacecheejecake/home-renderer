import type { AiCheckContext, AiEffort, ImageSize } from '@home-renderer/ai'
import type { z } from 'zod'

/** 보낸 이미지 하나. 응답 좌표를 원래 이미지 좌표로 되돌릴 때 scale을 곱한다(scaleBack). */
export interface SentImage {
  readonly hash: string
  readonly original: ImageSize
  readonly sent: ImageSize
  /** 원래 좌표 = 보낸 좌표 × scale */
  readonly scale: { readonly x: number; readonly y: number }
}

/**
 * 기능 하나의 요청 명세(계획 2.2). 기능 모듈(floorplan, photo-analysis, furniture)이 데이터로 갖고,
 * 서버는 이름으로 찾아 실행만 한다. 명세는 순수해야 한다(같은 옵션이면 같은 지시문).
 * 판 번호(promptVersion, schemaVersion)를 바꾸면 이전 결과를 재사용하지 않는다.
 */
export interface AiFeatureSpec<T = unknown, O = unknown> {
  /** 기능 이름. 대문자와 밑줄(HOME_RENDERER_AI_MODEL_<이름>으로 모델을 바꾼다). 예: FLOORPLAN */
  readonly name: string
  readonly promptVersion: number
  readonly schemaVersion: number
  /** 입력 이미지 수 */
  readonly minImages: number
  readonly maxImages: number
  /** 요청 옵션 검사. 재사용 열쇠에 들어가므로 JSON 값만 쓴다 */
  readonly options: z.ZodType<O>
  readonly schema: z.ZodType<T>
  readonly maxOutputTokens: number
  /** '보통 비용'에 쓰는 평균 출력 토큰(M4-1 실측). 없으면 보통 비용을 보이지 않는다 */
  readonly typicalOutputTokens?: number
  readonly effort?: AiEffort
  readonly cacheSystem?: boolean
  /**
   * 지시문과 이미지 뒤의 글. context.images는 보낼 이미지의 크기(서버가 줄인 뒤)다.
   * 비용 계산 때와 실제로 보낼 때 같은 크기라 지시문 길이가 같다.
   */
  prompt(options: O, context: { readonly images: readonly ImageSize[] }): { readonly system: string; readonly text: string }
  /** 범위 검사(보낸 이미지 좌표 기준). 문제 목록. 비면 통과 */
  check?(value: T, context: AiCheckContext & { readonly options: O }): readonly string[]
  /** 저장하고 돌려줄 결과. 좌표를 원래 이미지로 되돌리는 등. 없으면 받은 값 그대로 */
  finish?(value: T, context: { readonly images: readonly SentImage[]; readonly options: O }): unknown
}

// 명세를 한 표에 담으려고 형식 인자를 지운다. 꺼내 쓰는 쪽(service)은 options로 검사한 값만 넘긴다.
export type AnyAiFeature = AiFeatureSpec<any, any>

const NAME = /^[A-Z][A-Z0-9_]{0,39}$/

/** 기능 이름 → 명세. 같은 이름을 두 번 넣으면 던진다. */
export class AiFeatureRegistry {
  readonly #specs = new Map<string, AnyAiFeature>()

  constructor(specs: readonly AnyAiFeature[] = []) {
    for (const spec of specs) this.add(spec)
  }

  add(spec: AnyAiFeature): void {
    if (!NAME.test(spec.name)) throw new Error(`기능 이름은 대문자와 밑줄만 쓴다: ${spec.name}`)
    if (this.#specs.has(spec.name)) throw new Error(`기능이 겹친다: ${spec.name}`)
    if (!(Number.isInteger(spec.minImages) && spec.minImages >= 0 && spec.maxImages >= spec.minImages && spec.maxImages <= 20)) {
      throw new Error(`이미지 수가 잘못되었다: ${spec.name}`)
    }
    if (!(Number.isInteger(spec.maxOutputTokens) && spec.maxOutputTokens > 0)) throw new Error(`최대 출력이 잘못되었다: ${spec.name}`)
    this.#specs.set(spec.name, spec)
  }

  get(name: string): AnyAiFeature | null {
    return this.#specs.get(name) ?? null
  }

  names(): string[] {
    return [...this.#specs.keys()].sort()
  }
}

/** 형식 검사를 돕는 항등 함수 */
export function defineAiFeature<T, O>(spec: AiFeatureSpec<T, O>): AiFeatureSpec<T, O> {
  return spec
}
