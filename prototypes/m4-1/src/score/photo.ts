import { readFileSync } from 'node:fs'
import { decodePixels } from '../images.ts'
import { samplePath, type PhotoCase, type Workspace } from '../manifest.ts'
import { computeSurfaceColors, deltaE2000, hexToRgb, mergeSurfaceColors, srgbToLab, z, type PhotoColors, type PhotoRegions } from '../product.ts'
import type { Replayed } from '../replay.ts'

/**
 * 사진 색 채점(계획 M4-1 4번). 응답 영역으로 제품 색 계산(computeSurfaceColors, 여러 장이면 mergeSurfaceColors)을 돌려
 * 사용자가 점 찍기(PH-2)로 고른 색과 ΔE2000을 잰다.
 */
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/)
export const photoTruthSchema = z.strictObject({
  floor: hex.nullable().default(null),
  wall: hex.nullable().default(null),
  ceiling: hex.nullable().default(null),
})
export type PhotoTruth = z.infer<typeof photoTruthSchema>

const lab = (h: string) => { const [r, g, b] = hexToRgb(h); return srgbToLab(r, g, b) }

export interface PhotoScore {
  /** 면별 ΔE2000. 정답이 없거나 색을 내지 못한 면은 null, 건너뛴 이유는 skipped */
  readonly deltaE: Record<'floor' | 'wall' | 'ceiling', number | null>
  readonly skipped: readonly string[]
}

export function readPhotoTruth(ws: Workspace, c: PhotoCase): PhotoTruth | null {
  return c.truth ? photoTruthSchema.parse(JSON.parse(readFileSync(samplePath(ws, c.truth), 'utf8'))) : null
}

function scoreColors(colors: Pick<PhotoColors, 'surfaces'>, truth: PhotoTruth): PhotoScore['deltaE'] {
  const out = { floor: null, wall: null, ceiling: null } as Record<'floor' | 'wall' | 'ceiling', number | null>
  for (const s of ['floor', 'wall', 'ceiling'] as const) {
    const want = truth[s]
    const got = colors.surfaces.find((x) => x.surface === s)
    if (want && got) out[s] = Math.round(deltaE2000(lab(want), got.lab) * 100) / 100
  }
  return out
}

/** 사진 한 장의 색 계산. 원래(다시 인코딩한) 사진 픽셀에서 잰다 */
export async function photoColors(replayed: Replayed, bytes: Uint8Array, imageId: string): Promise<PhotoColors> {
  const result = replayed.finished as { image: { width: number; height: number }; response: PhotoRegions }
  const pixels = await decodePixels(bytes)
  return computeSurfaceColors({ imageId, pixels, regions: result.response, regionsImage: result.image })
}

export function scorePhoto(colors: PhotoColors, truth: PhotoTruth): PhotoScore {
  return { deltaE: scoreColors(colors, truth), skipped: colors.skipped.map((s) => `${s.surface}:${s.reason}`) }
}

/** 같은 방 사진 여러 장을 합친 색(PH-5)의 ΔE. 정답은 첫 사진의 정답을 쓴다(방의 정답은 하나다) */
export function scoreRoom(photos: readonly PhotoColors[], truth: PhotoTruth): PhotoScore['deltaE'] {
  const merged = mergeSurfaceColors(photos)
  const surfaces = Object.values(merged.surfaces).filter((s) => s !== undefined)
  return scoreColors({ surfaces: surfaces as never }, truth)
}
