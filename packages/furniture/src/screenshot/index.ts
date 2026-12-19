// 상품 스크린샷 읽기(M4-10, FN-3·9·10·11)의 화면 없는 부분. 서버(요청 명세, 좌표 옮기기)와 앱(묶기, 양식 제안)이 함께 쓴다.
export {
  SCREENSHOT_AXES, SCREENSHOT_LIMITS, SCREENSHOT_RESPONSE_VERSION, checkScreenshotResponse, screenshotKey,
  screenshotEntrySchema, screenshotProductSchema, screenshotResponseSchema,
  type DimensionReading, type OptionReading, type ScreenshotAxis, type ScreenshotBox, type ScreenshotEntry,
  type ScreenshotImageSize, type ScreenshotProductReading, type ScreenshotResponse,
} from './response.ts'
export { screenshotRequestSpec, type ScreenshotParseResult } from './spec.ts'
export {
  MIN_PRODUCT_CROP, parseScreenshotReading, scaleBox, scaleScreenshotResponse, screenshotReadingSchema,
  type ScreenshotReading, type ScreenshotReadingParse, type SentScreenshot,
} from './scale.ts'
export {
  answerDimensionQuestion, defaultScreenshotAssignment, groupScreenshots, moveScreenshot, readUnit,
  type DimensionChoice, type DimensionQuestion, type ScreenshotAssignment, type ScreenshotGroupOptions, type ScreenshotGrouping, type ScreenshotProduct,
} from './drafts.ts'
