// 공간 사진 분석(M4-8, PH-3). 화면을 부르지 않는 순수 모듈이라 서버와 브라우저에서 함께 쓴다.
export {
  EXCLUDE_KINDS, PHOTO_RESPONSE_VERSION, REGION_LIMITS, SURFACES, checkPhotoRegions, photoRegionsSchema,
  type ExcludeKind, type ExcludeRegion, type ImageSize, type PhotoRegions, type Point, type Surface, type SurfaceRegion,
} from './response.ts'
export { photoRequestSpec, type ParseResult, type PhotoRequestInput } from './spec.ts'
export {
  PhotoAnalysisError, createFakeAnalyzer,
  type AnalyzeRequest, type AnalyzeResult, type FakeAnalyzerOptions, type PhotoAnalysisErrorCode, type PhotoAnalyzer,
} from './analyzer.ts'
export { deltaE2000, hexToRgb, labToHex, labToSrgb, rgbToHex, srgbToLab, type Lab } from './lab.ts'
export { fillPolygon, polygonArea } from './mask.ts'
export {
  DEFAULT_COLOR_OPTIONS, computeSurfaceColors, skipReasonText,
  type ColorOptions, type PhotoColorInput, type PhotoColors, type PixelImage, type SkipReason, type SkippedSurface, type SurfaceColor,
} from './colors.ts'
export {
  DEFAULT_MERGE_OPTIONS, mergeSurfaceColors, roomColorDrafts, weightedMedian,
  type MergeOptions, type MergedSurfaceColor, type PhotoSurfaceColor, type RoomColors,
} from './merge.ts'
