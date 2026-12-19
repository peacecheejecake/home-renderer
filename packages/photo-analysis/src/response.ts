import { z } from 'zod'

/**
 * 공간 사진 영역 응답 형식(계획 M4 2.7). Claude는 사진 한 장에서 바닥·벽·천장의 다각형과
 * 색 계산에서 뺄 영역(가구, 창, 조명, 강한 반사 등)의 다각형만 짚는다. 대표색은 코드가 픽셀에서 계산한다.
 *
 * 구조화 출력 제한 때문에 선택 필드(optional)를 쓰지 않는다. min·max 같은 제약은 보낼 때 빠지지만
 * 받은 뒤 이 스키마로 다시 검사하므로 지켜진다. 판 번호는 형식이 바뀔 때 올린다.
 * M4-1 실측 전에 정한 형식이라 실측 결과에 따라 바뀔 수 있다.
 */
export const PHOTO_RESPONSE_VERSION = 1

/** 응답 항목 수의 한도. 넘으면 응답 전체를 받지 않는다. */
export const REGION_LIMITS = {
  surfaces: 32,
  excludes: 64,
  /** 다각형 하나의 꼭짓점 수. 장면 제안의 근거 영역 한도(256)보다 작아야 한다 */
  points: 64,
} as const

export const SURFACES = ['floor', 'wall', 'ceiling'] as const
export type Surface = (typeof SURFACES)[number]

export const EXCLUDE_KINDS = ['furniture', 'window', 'door', 'light', 'reflection', 'other'] as const
export type ExcludeKind = (typeof EXCLUDE_KINDS)[number]

const confidence = z.number().min(0).max(1).describe('0~1. 경계가 잘 보이고 확실하면 1에 가깝다')
const pixel = z.number().describe('보낸 이미지의 픽셀 좌표. 왼쪽 위가 (0, 0)')
const point = z.strictObject({ x: pixel, y: pixel })
const polygon = z.array(point).min(3).max(REGION_LIMITS.points)
  .describe(`꼭짓점을 둘레를 따라 차례로 적은 다각형. 3~${REGION_LIMITS.points}개`)

const surfaceSchema = z.strictObject({
  surface: z.enum(SURFACES).describe('바닥, 벽, 천장 중 하나'),
  polygon,
  confidence,
})

const excludeSchema = z.strictObject({
  kind: z.enum(EXCLUDE_KINDS).describe('뺄 영역의 종류'),
  polygon,
})

export const photoRegionsSchema = z.strictObject({
  surfaces: z.array(surfaceSchema).max(REGION_LIMITS.surfaces),
  excludes: z.array(excludeSchema).max(REGION_LIMITS.excludes),
})

export type PhotoRegions = z.infer<typeof photoRegionsSchema>
export type SurfaceRegion = PhotoRegions['surfaces'][number]
export type ExcludeRegion = PhotoRegions['excludes'][number]
export interface Point { readonly x: number; readonly y: number }

export interface ImageSize {
  readonly width: number
  readonly height: number
}

/**
 * 스키마로 알 수 없는 값의 범위를 검사한다(계획 2.2, 5.1). 문제 목록을 돌려주고, 비면 통과다.
 *
 * 사진 가장자리 너머로 이어지는 면은 다각형이 이미지 밖으로 조금 나갈 수 있다. 그런 면은 색 계산에서
 * 이미지 안 부분만 쓰거나 이유를 붙여 건너뛰므로(computeSurfaceColors) 여기서 응답 전체를 거절하지 않는다.
 * 이미지 크기만큼 넘게 벗어난 좌표, 수가 아닌 좌표는 잘못 짚은 것이라 거절한다.
 */
export function checkPhotoRegions(value: PhotoRegions, image: ImageSize): string[] {
  const problems: string[] = []
  const check = (points: readonly Point[], where: string) => {
    for (const p of points) {
      const ok = Number.isFinite(p.x) && Number.isFinite(p.y)
        && p.x >= -image.width && p.x <= 2 * image.width && p.y >= -image.height && p.y <= 2 * image.height
      if (!ok) {
        problems.push(`${where}: 좌표 (${p.x}, ${p.y})가 이미지(${image.width}×${image.height})에서 너무 멀다`)
        return
      }
    }
  }
  value.surfaces.forEach((s, i) => check(s.polygon, `surfaces[${i}]`))
  value.excludes.forEach((e, i) => check(e.polygon, `excludes[${i}]`))
  return problems
}
