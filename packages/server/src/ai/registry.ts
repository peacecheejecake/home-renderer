import type { AnyAiFeature } from './features.ts'
import { floorplanFeature } from './floorplan.ts'
import { pageFeature } from './page.ts'
import { partsFeature } from './parts.ts'
import { photoFeature } from './photo.ts'
import { screenshotFeature } from './screenshot.ts'

/**
 * 운영 서버에 등록하는 기능 명세. 기능별 명세(평면도 FLOORPLAN, 사진 PHOTO, 스크린샷 SCREENSHOT, 부품 PARTS,
 * 상품 페이지 PAGE)는 뒤 task(M4-7, M4-9~12)가 기능 모듈에서 만들어 여기에 더한다.
 * 비어 있으면 모든 작업 요청이 UNKNOWN_FEATURE다.
 */
export const SERVER_AI_FEATURES: readonly AnyAiFeature[] = [
  floorplanFeature,
  photoFeature,
  screenshotFeature,
  partsFeature,
  pageFeature,
]
