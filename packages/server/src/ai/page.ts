import { pageRequestSpec, type PageRequestOptions, type PageResponse, type PageResult } from '@home-renderer/furniture'
import { defineAiFeature } from './features.ts'

/**
 * 상품 페이지 글 정리(M4-12 기준 3, 계획 2.8 상품 링크의 3). JSON-LD·Open Graph가 없는 페이지에서
 * 상품 가져오기(POST /api/library/import)가 돌려준 글을 사용자가 확인한 뒤에만 보낸다. 이미지는 보내지 않는다.
 * 앱은 분석 입력 없이(source upload, inputs []) 글을 옵션으로 보낸다. 같은 글이면 재사용 열쇠가 같아 비용 없이 이전 결과를 쓴다.
 * 결과는 응답 그대로이고, 단위 처리와 양식 제안은 앱이 furniture pageTextProduct로 한다.
 */
export const pageFeature = defineAiFeature<PageResponse, PageRequestOptions>({
  name: 'PAGE',
  promptVersion: pageRequestSpec.promptVersion,
  schemaVersion: pageRequestSpec.version,
  minImages: 0,
  maxImages: 0,
  options: pageRequestSpec.options,
  schema: pageRequestSpec.schema,
  maxOutputTokens: pageRequestSpec.maxOutputTokens,
  // 상품 하나의 응답 어림. M4-1 실측으로 다시 정한다.
  typicalOutputTokens: 800,
  prompt: (options) => ({ system: pageRequestSpec.system, text: pageRequestSpec.buildUser(options) }),
  finish: (value): PageResult => ({ version: pageRequestSpec.version, response: value }),
})
