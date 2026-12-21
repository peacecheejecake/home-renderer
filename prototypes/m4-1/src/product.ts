// 제품 코드를 상대 경로로 가져온다. 실측이 제품의 요청 생성(서버 기능 명세, 이미지 준비)과 응답 처리(floorplan, photo-analysis,
// furniture의 후처리)를 그대로 재게 하려는 것이다. 이 시제품을 위해 제품 패키지에 더한 것은 packages/ai 전송의 auth: 'sign-in'
// (로그인 프로필 자격, 기본값은 서버가 쓰는 키 방식 그대로) 하나뿐이다. 나머지는 M5-1a와 같은 방식이다.
import { createRequire } from 'node:module'

export { SERVER_AI_FEATURES } from '../../../packages/server/src/ai/registry.ts'
export type { AnyAiFeature, SentImage } from '../../../packages/server/src/ai/features.ts'
export { prepareImage, type PreparedImage } from '../../../packages/server/src/ai/prepare.ts'
export {
  DEFAULT_PRICE_TABLE, countImageTokens, createAiRunner, createAnthropicTransport, fitImageSize, imageLimitsFor,
  maxCallCostMicroUsd, microUsdToUsd, priceFor, readImageInfo, sha256Hex, toOutputFormat,
  type AiImageInput, type AiRequest, type AiRunResult, type AiTransport, type ImageSize, type PriceTable, type UsageSegment,
} from '../../../packages/ai/src/index.ts'
export { fakeMessage } from '../../../packages/ai/src/testing.ts'
export {
  draftFloorplan, estimateScale, normalizeRoomName, type FloorplanDraft, type FloorplanResponse,
} from '../../../packages/floorplan/src/recognition/index.ts'
export { syntheticFloorplanResponse, SYNTHETIC_HOUSE } from '../../../packages/floorplan/src/recognition/testing.ts'
export {
  computeSurfaceColors, deltaE2000, hexToRgb, mergeSurfaceColors, srgbToLab, type PhotoColors, type PhotoRegions,
} from '../../../packages/photo-analysis/src/index.ts'
export { synthesizeRoomPhoto, syntheticRoomRegions } from '../../../packages/photo-analysis/src/testing.ts'
export {
  createItem, groupScreenshots, partsPlan, partsRequestOptions, type FurnitureItem, type PartsResponse, type ScreenshotReading,
} from '../../../packages/furniture/src/index.ts'
export { applyUpdate } from '../../../packages/furniture/src/update.ts'
export {
  addEntity, applyChanges, emptyScene, distance, distanceToSegment, faceContains, openingSpan, parseScene, roomRegions,
  type Opening, type Point, type Room, type Scene, type Wall,
} from '../../../packages/scene-core/src/index.ts'

// zod와 캔버스는 제품 패키지가 쓰는 것과 같은 판을 쓴다(시제품은 따로 설치하지 않는다).
export { z } from '../../../packages/ai/node_modules/zod/index.js'

type CanvasModule = typeof import('../../../packages/server/node_modules/@napi-rs/canvas/index.js')
const requireFromServer = createRequire(new URL('../../../packages/server/package.json', import.meta.url))
let canvas: CanvasModule | null = null
export function loadCanvas(): CanvasModule {
  canvas ??= requireFromServer('@napi-rs/canvas') as CanvasModule
  return canvas
}
export { homeScene } from '../../../packages/scene-core/fixtures/home.ts'
export { furnitureCategories } from '../../../packages/scene-core/src/index.ts'
