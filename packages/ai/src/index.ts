// Claude 호출 공통 패키지. 서버에서만 쓴다(키는 서버에만 있다, 요구사항 5.1).
// 기능(평면도, 사진, 가구)을 모른다. 각 기능 모듈이 요청 명세를 갖고, 이 패키지는 실행만 한다.

export type { AiErrorDetail, AiErrorKind, LimitReason } from './errors.ts'
export {
  countImageTokens, fitImageSize, fitsImageLimits, readImageInfo, scaleBack,
  type AiImageMediaType, type ImageSize,
} from './images.ts'
export {
  DEFAULT_MODEL, HIGH_RES_LIMITS, STANDARD_LIMITS, imageLimitsFor, modelEnvName, modelFor,
  type ImageLimits,
} from './models.ts'
export {
  DEFAULT_PRICE_TABLE, UnknownModelPriceError, costMicroUsd, maxCallCostMicroUsd, microUsdToUsd, parsePriceTable,
  priceFor, priceTableSchema, segmentCostMicroUsd,
  type ModelPrice, type PriceTable, type UsageSegment,
} from './prices.ts'
export { reuseKey, sha256Hex, type ReuseKeyInput, type ReuseOptionValue } from './reuse.ts'
export {
  classifyError, createAiRunner, defaultSleep, retryAfterMs,
  type AiCheckContext, type AiEffort, type AiFailure, type AiImageInput, type AiLogEvent, type AiRequest,
  type AiRunBase, type AiRunner, type AiRunnerOptions, type AiRunOptions, type AiRunResult, type AiSuccess,
} from './run.ts'
export { SchemaConversionError, structuredOutputProblems, toOutputFormat, type JsonSchema, type OutputFormat } from './schema.ts'
export {
  DEFAULT_BASE_URL, ResponseInterruptedError, createAnthropicTransport,
  type AiTransport, type AnthropicTransportOptions, type CountTokensParams, type MessageParams, type TransportCallOptions,
} from './transport.ts'
