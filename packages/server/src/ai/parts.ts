import { partsRequestSpec, type PartsRequestOptions, type PartsResponse } from '@home-renderer/furniture'
import { defineAiFeature } from './features.ts'

/**
 * 부품 3D 제안의 결과(M4-11). 보낸 옵션(확정 치수, 너비 범위)을 함께 돌려준다. 앱이 partsRequestSpec.parse로 다시 검사하고,
 * 그때의 항목으로 치수에 맞춰 본다(furniture partsPlan). 맞지 않으면 앱이 제안을 버리고 기본 모양을 둔다.
 */
export interface PartsJobResult {
  readonly version: number
  readonly options: PartsRequestOptions
  readonly response: PartsResponse
}

/**
 * 부품 3D 제안(FN-2, FN-4). 명세는 furniture의 partsRequestSpec을 그대로 옮긴다. 대표 사진 한 장과 확정 치수를 보낸다.
 * 같은 사진·같은 옵션이면 재사용 열쇠가 같아 비용 없이 이전 결과를 돌려준다.
 */
export const partsFeature = defineAiFeature({
  name: 'PARTS',
  promptVersion: partsRequestSpec.promptVersion,
  schemaVersion: partsRequestSpec.version,
  minImages: 1,
  maxImages: partsRequestSpec.maxImages,
  options: partsRequestSpec.options,
  schema: partsRequestSpec.schema,
  maxOutputTokens: partsRequestSpec.maxOutputTokens,
  // M4-1 실측(보고서 5.1): 평균 sonnet 2,390, opus 2,254토큰.
  typicalOutputTokens: 2400,
  prompt: (options) => ({ system: partsRequestSpec.system, text: partsRequestSpec.buildUser(options) }),
  check: (value, { options }) => partsRequestSpec.check(value, options),
  finish: (value, { options }): PartsJobResult => ({ version: partsRequestSpec.version, options, response: value }),
})
