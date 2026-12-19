import { photoRequestSpec, type ImageSize, type PhotoRegions } from '@home-renderer/photo-analysis'
import { z } from 'zod'
import { defineAiFeature } from './features.ts'

/**
 * 사진 색 작업의 결과(M4-9). 서버는 영역(다각형)만 돌려주고 대표색은 앱이 가진 픽셀로 계산한다(계획 2.7).
 * 응답 좌표는 보낸(줄인) 이미지 기준이라 image(보낸 크기)를 함께 준다. 앱이 computeSurfaceColors의 regionsImage로 넘겨
 * 원래 사진 크기로 옮긴다. hash는 보낸 원래 사진이라 다른 기기에서 결과를 열 때 어느 사진인지 찾는 데 쓴다.
 */
export interface PhotoJobResult {
  readonly version: number
  readonly image: ImageSize
  readonly original: ImageSize
  readonly hash: string
  readonly response: PhotoRegions
}

/**
 * 공간 사진의 바닥·벽·천장 영역 찾기(PH-3, PH-5). 명세는 photo-analysis의 photoRequestSpec을 그대로 옮긴다.
 * 사진 한 장에 작업 하나다. 같은 사진이면 재사용 열쇠(이미지 해시)가 같아 사진을 더 붙여도 이미 분석한 사진은 다시 부르지 않는다.
 * 옵션은 없다(어느 방인지는 앱이 안다. 옵션에 넣으면 같은 사진도 방마다 다시 부르게 된다).
 */
export const photoFeature = defineAiFeature({
  name: 'PHOTO',
  promptVersion: 1,
  schemaVersion: photoRequestSpec.version,
  minImages: 1,
  maxImages: 1,
  options: z.strictObject({}),
  schema: photoRequestSpec.schema,
  maxOutputTokens: photoRequestSpec.maxOutputTokens,
  // 면 5개와 뺄 영역 몇 개, 꼭짓점 4~8개 정도의 응답 어림. M4-1 실측으로 다시 정한다.
  typicalOutputTokens: 1200,
  prompt: (_options, { images }) => ({
    system: photoRequestSpec.system,
    text: photoRequestSpec.buildUser({ image: images[0] ?? { width: 0, height: 0 } }),
  }),
  check: (value, { images }) => photoRequestSpec.check(value, { images }),
  finish: (value, { images }): PhotoJobResult => {
    const image = images[0]!
    return { version: photoRequestSpec.version, image: image.sent, original: image.original, hash: image.hash, response: value }
  },
})
