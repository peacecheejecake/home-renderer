// 평면도 인식의 순수 부분(M4-6). 화면(React)을 부르지 않아 서버에서도 쓸 수 있다.
export {
  FIXTURE_SYMBOLS, FLOORPLAN_RESPONSE_VERSION, RECOGNITION_LIMITS, checkFloorplanResponse, floorplanResponseSchema,
  type DimensionReading, type FixtureReading, type FixtureSymbol, type FloorplanResponse, type ImageSize,
  type OpeningReading, type RoomReading, type WallReading,
} from './response.ts'
export { floorplanRequestSpec, type FloorplanRequestInput, type ParseResult } from './spec.ts'
export { DEFAULT_SCALE_TOLERANCE, estimateScale, type DimensionMismatch, type ScaleEstimate, type ScaleOptions } from './scale.ts'
export { checkChains, type ChainOptions, type ChainResult, type ChainStatus } from './chains.ts'
export { fixWalls, type AxisGuide, type DraftWall, type WallFixResult, type WallOptions } from './walls.ts'
export { displayRoomName, matchRoomName, normalizeRoomName, roomTypeOfFixture, type RoomNameMatch } from './rooms.ts'
export {
  defaultSelection, draftFloorplan,
  type DimensionResult, type DraftInput, type DraftOptions, type FloorplanDraft, type FloorplanNotice, type ScaleStatus,
} from './draft.ts'
export {
  FloorplanRecognitionError, createFakeRecognizer,
  type FakeRecognizerOptions, type FloorplanRecognizer, type RecognizeRequest, type RecognizeResult,
} from './recognizer.ts'
