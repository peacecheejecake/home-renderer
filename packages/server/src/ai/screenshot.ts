import {
  SCREENSHOT_RESPONSE_VERSION, scaleScreenshotResponse, screenshotRequestSpec, type ScreenshotResponse,
} from '@home-renderer/furniture'
import { z } from 'zod'
import { defineAiFeature } from './features.ts'

/**
 * 상품 스크린샷 읽기(M4-10, FN-3·9·10·11). 명세는 furniture가 갖고 서버는 실행만 한다(계획 2.2).
 * 여러 장을 한 요청으로 보내고, 결과는 상자 좌표를 원래 스크린샷 크기로 옮긴 ScreenshotReading이다.
 * 묶기, 단위 처리, 양식 제안은 앱이 furniture의 groupScreenshots로 한다(양식의 종류·사용자 값을 앱이 알기 때문이다).
 * 옵션은 없다. 같은 스크린샷이면 같은 결과를 다시 쓴다.
 */
export const screenshotFeature = defineAiFeature<ScreenshotResponse, Record<string, never>>({
  name: 'SCREENSHOT',
  promptVersion: screenshotRequestSpec.promptVersion,
  schemaVersion: SCREENSHOT_RESPONSE_VERSION,
  minImages: 1,
  maxImages: screenshotRequestSpec.maxImages,
  options: z.strictObject({}),
  schema: screenshotRequestSpec.schema,
  maxOutputTokens: screenshotRequestSpec.maxOutputTokens,
  // M4-1 실측(보고서 5.1): 평균 sonnet 1,020토큰(장 수에 따라 150~3,077). 없으면 '보통' 비용이 보이지 않는다.
  typicalOutputTokens: 1100,
  prompt: () => ({ system: screenshotRequestSpec.system, text: screenshotRequestSpec.buildUser() }),
  check: (value, { images }) => screenshotRequestSpec.check(value, { images }),
  finish: (value, { images }) => scaleScreenshotResponse(value, images.map((i) => ({ sent: i.sent, original: i.original }))),
})
