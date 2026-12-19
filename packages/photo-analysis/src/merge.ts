import type { SuggestionDraft } from '@home-renderer/scene-core'
import { round2, type PhotoColors, type SkipReason } from './colors.ts'
import { LAB_SCALE, deltaE2000, labToHex, type Lab } from './lab.ts'
import { SURFACES, type ImageSize, type Point, type Surface } from './response.ts'

/**
 * 한 방의 사진 여러 장을 면별로 합친다(계획 M4 2.7, PH-5). 사진을 더해도 새 공간을 만들지 않고
 * 같은 방의 색 제안이 갱신된다. 합친 값은 넓이로 가중한 중앙값이다.
 */

export interface MergeOptions {
  /** 사진 두 장 사이의 색차(CIEDE2000)가 이보다 크면 '사진마다 다름'으로 본다. 기본 10. M4-1에서 다시 정한다 */
  readonly inconsistentDeltaE?: number
}

export const DEFAULT_MERGE_OPTIONS: Required<MergeOptions> = { inconsistentDeltaE: 10 }

export interface PhotoSurfaceColor {
  readonly imageId: string
  readonly lab: Lab
  readonly hex: string
  readonly confidence: number
  /** 합칠 때 쓴 가중치(그 사진에서 면이 차지한 넓이 비율) */
  readonly weight: number
  /** 합친 값과의 색차(CIEDE2000, 소수 둘째 자리) */
  readonly deltaE: number
}

export interface MergedSurfaceColor {
  readonly surface: Surface
  readonly lab: Lab
  readonly hex: string
  /**
   * 0~1. 사진별 confidence를 가중치로 평균하고, 사진 사이 색 차이가 크면 낮춘다.
   */
  readonly confidence: number
  /** 사진 두 장 사이의 가장 큰 색차(CIEDE2000). 한 장이면 0 */
  readonly spread: number
  /** 사진마다 색이 크게 달라 사진별 값을 함께 보여야 한다 */
  readonly inconsistent: boolean
  /** 사진별 값. 가중치가 큰 차례 */
  readonly photos: readonly PhotoSurfaceColor[]
  /** 근거로 보일 사진과 영역. 가중치가 가장 큰 사진의 가장 넓은 다각형이고, 좌표는 원래 사진(image 크기)의 픽셀이다 */
  readonly evidence: { readonly imageId: string; readonly image: ImageSize; readonly region: readonly Point[] }
}

export interface RoomColors {
  /** 계산한 면. 어느 사진에서도 계산하지 못한 면은 없다 */
  readonly surfaces: Partial<Record<Surface, MergedSurfaceColor>>
  /** 사진마다 건너뛴 면과 이유 */
  readonly skipped: readonly { readonly imageId: string; readonly surface: Surface; readonly reason: SkipReason }[]
}

export function mergeSurfaceColors(photos: readonly PhotoColors[], options: MergeOptions = {}): RoomColors {
  const o = { ...DEFAULT_MERGE_OPTIONS, ...options }
  const surfaces: Partial<Record<Surface, MergedSurfaceColor>> = {}
  for (const surface of SURFACES) {
    const entries = photos.flatMap((p) => p.surfaces.filter((s) => s.surface === surface).map((s) => ({ photo: p, color: s })))
    if (entries.length === 0) continue
    const weights = entries.map((e) => e.color.areaRatio)
    // Lab은 사진마다 0.01 단위로 나온 값이라 정수로 되돌려 합치면 엔진마다 같은 결과다
    const channel = (pick: (lab: Lab) => number) => weightedMedian(entries.map((e) => Math.round(pick(e.color.lab) * LAB_SCALE)), weights) / LAB_SCALE
    const lab: Lab = { l: channel((c) => c.l), a: channel((c) => c.a), b: channel((c) => c.b) }
    const total = weights.reduce((sum, w) => sum + w, 0)
    const base = entries.reduce((sum, e, i) => sum + e.color.confidence * weights[i]!, 0) / total
    const ranked = entries.map((e, i) => ({
      entry: e,
      color: {
        imageId: e.photo.imageId,
        lab: e.color.lab,
        hex: e.color.hex,
        confidence: e.color.confidence,
        weight: weights[i]!,
        deltaE: round2(deltaE2000(e.color.lab, lab)),
      } satisfies PhotoSurfaceColor,
    })).sort((p, q) => q.color.weight - p.color.weight || compareText(p.color.imageId, q.color.imageId))
    const perPhoto = ranked.map((r) => r.color)
    let spread = 0
    for (let i = 0; i < perPhoto.length; i++) {
      for (let j = i + 1; j < perPhoto.length; j++) spread = Math.max(spread, round2(deltaE2000(perPhoto[i]!.lab, perPhoto[j]!.lab)))
    }
    const inconsistent = spread > o.inconsistentDeltaE
    // 색 차이가 기준의 두 배면 신뢰도가 절반이 되도록 낮춘다
    const factor = inconsistent ? o.inconsistentDeltaE / spread : 1
    const top = ranked[0]!.entry
    surfaces[surface] = {
      surface,
      lab,
      hex: labToHex(lab),
      confidence: round2(base * factor),
      spread,
      inconsistent,
      photos: perPhoto,
      evidence: { imageId: top.photo.imageId, image: top.photo.image, region: top.color.region },
    }
  }
  const skipped = photos.flatMap((p) => p.skipped.map((s) => ({ imageId: p.imageId, surface: s.surface, reason: s.reason })))
  return { surfaces, skipped }
}

const compareText = (p: string, q: string) => (p < q ? -1 : p > q ? 1 : 0)

/**
 * 넓이로 가중한 중앙값. 누적 가중치가 처음으로 절반 이상이 되는 값이고,
 * 정확히 절반에서 끝나면 다음 값과의 평균이다(같은 가중치 두 장이면 두 값의 가운데).
 */
export function weightedMedian(values: readonly number[], weights: readonly number[]): number {
  const order = values.map((_, i) => i).sort((p, q) => values[p]! - values[q]!)
  const total = weights.reduce((sum, w) => sum + w, 0)
  let cumulative = 0
  for (let k = 0; k < order.length; k++) {
    cumulative += weights[order[k]!]!
    if (cumulative * 2 > total) return values[order[k]!]!
    if (cumulative * 2 === total && k + 1 < order.length) return (values[order[k]!]! + values[order[k + 1]!]!) / 2
  }
  return values[order[order.length - 1]!]!
}

const FIELDS: Record<Surface, 'floorColor' | 'wallColor' | 'ceilingColor'> = {
  floor: 'floorColor', wall: 'wallColor', ceiling: 'ceilingColor',
}

/**
 * 방 색 제안 항목(scene-core createSceneSuggestions의 입력). 사용자 값 보호와 '그사이 바뀜'은 scene-core가 맡는다.
 * 근거 영역은 computeSurfaceColors가 원래 사진 크기로 옮긴 좌표라 scene-core의 '이미지 픽셀 좌표'와 맞는다.
 */
export function roomColorDrafts(roomId: string, colors: RoomColors): SuggestionDraft[] {
  return SURFACES.flatMap((surface): SuggestionDraft[] => {
    const merged = colors.surfaces[surface]
    if (!merged) return []
    return [{
      type: 'update',
      id: `${roomId}.${surface}`,
      kind: 'rooms',
      target: roomId,
      field: FIELDS[surface],
      value: merged.hex,
      source: 'ai',
      confidence: merged.confidence,
      evidence: { imageId: merged.evidence.imageId, region: merged.evidence.region.map((p) => ({ x: p.x, y: p.y })) },
    }]
  })
}
