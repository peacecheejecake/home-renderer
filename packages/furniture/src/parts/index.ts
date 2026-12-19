// 부품 3D 제안(M4-11, FN-2·FN-4)의 화면 없는 부분. 서버(요청 명세)와 앱(치수에 맞춰 보기, 양식 제안)이 함께 쓴다.
export { PARTS_LIMITS, PARTS_RESPONSE_VERSION, partsResponseSchema, partsSolidSchema, type PartsResponse, type PartsSolid } from './response.ts'
export { partsRequestOptions, partsRequestOptionsSchema, partsRequestSpec, type PartsParseResult, type PartsRequestOptions } from './spec.ts'
export { itemSizes, optionAxes, type ItemSizes, type ShapeSize } from './sizes.ts'
export { checkPartsFit, partsPlan, responseParts, widthBounds, type PartsFitProblem, type PartsPlan } from './fit.ts'
