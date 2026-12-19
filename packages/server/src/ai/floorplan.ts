import { floorplanRequestSpec, type FloorplanResponse, type ImageSize } from '@home-renderer/floorplan/recognition'
import { z } from 'zod'
import { defineAiFeature } from './features.ts'

/**
 * 평면도 인식 작업의 결과(M4-7). 응답 좌표는 보낸(줄인) 이미지 기준이고, 앱이 image 크기로 배경 이미지에 맞춰 늘린다
 * (draftFloorplan). hash는 보낸 원래 이미지라 다른 기기에서 결과를 열 때 어느 층의 배경인지 찾는 데 쓴다.
 */
export interface FloorplanJobResult {
  readonly version: number
  readonly image: ImageSize
  readonly original: ImageSize
  readonly hash: string
  readonly response: FloorplanResponse
}

/**
 * 평면도 인식(FP-4~6, FP-9, RM-4). 명세는 floorplan 모듈의 floorplanRequestSpec을 그대로 옮긴다.
 * 배경 이미지 한 장을 보내고, 옵션은 없다(축척을 맞췄는지 등은 앱이 결과를 제안으로 바꿀 때 본다).
 */
export const floorplanFeature = defineAiFeature({
  name: 'FLOORPLAN',
  promptVersion: 1,
  schemaVersion: floorplanRequestSpec.version,
  minImages: 1,
  maxImages: 1,
  options: z.strictObject({}),
  schema: floorplanRequestSpec.schema,
  maxOutputTokens: floorplanRequestSpec.maxOutputTokens,
  // 벽 40개·치수 20개 정도의 평면도 응답 어림. M4-1 실측으로 다시 정한다.
  typicalOutputTokens: 6000,
  prompt: (_options, { images }) => ({
    system: floorplanRequestSpec.system,
    text: floorplanRequestSpec.buildUser({ image: images[0] ?? { width: 0, height: 0 } }),
  }),
  check: (value, { images }) => floorplanRequestSpec.check(value, { images }),
  finish: (value, { images }): FloorplanJobResult => {
    const image = images[0]!
    return { version: floorplanRequestSpec.version, image: image.sent, original: image.original, hash: image.hash, response: value }
  },
})
