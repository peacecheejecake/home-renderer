import type { DimensionReading } from './response.ts'

/** 픽셀로 이보다 짧은 치수는 짚은 위치의 오차가 커서 축척 계산에 쓰지 않는다. */
const MIN_PIXELS = 10

export interface ScaleOptions {
  /** 서로 맞는다고 볼 축척의 상대 차이. 기본 3% */
  readonly tolerance?: number
}

export interface DimensionMismatch {
  readonly id: string
  /** 그 치수만으로 낸 축척 */
  readonly mmPerPixel: number
  /** 제안한 축척으로 잰 길이(mm) */
  readonly expectedMm: number
}

export type ScaleEstimate =
  | {
    readonly ok: true
    readonly mmPerPixel: number
    /** 축척을 낸 치수의 id */
    readonly used: readonly string[]
    /** 다른 치수와 맞지 않는 치수 */
    readonly mismatches: readonly DimensionMismatch[]
  }
  | {
    readonly ok: false
    /** few: 쓸 수 있는 치수가 2개 미만, disagree: 서로 맞는 치수가 과반이 아니다 */
    readonly reason: 'few' | 'disagree'
    readonly mismatches: readonly DimensionMismatch[]
  }

const pixelLength = (d: Pick<DimensionReading, 'start' | 'end'>) => Math.hypot(d.end.x - d.start.x, d.end.y - d.start.y)

/**
 * 치수 표기로 축척(mm/픽셀)을 낸다(FP-5). 치수마다 축척 후보를 내고, 서로 맞는 치수가 가장 많은 무리를 고른다.
 * 그 무리가 2개 이상이고 전체의 과반일 때만 제안한다. 축척은 무리의 (값 합 / 픽셀 합)이라 긴 치수에 무게가 실린다.
 * 값이 없는(가려진) 치수와 너무 짧은 치수는 세지 않는다.
 */
export function estimateScale(dimensions: readonly DimensionReading[], options: ScaleOptions = {}): ScaleEstimate {
  const tolerance = options.tolerance ?? 0.03
  const candidates = dimensions
    .filter((d): d is DimensionReading & { valueMm: number } => d.valueMm !== null && pixelLength(d) >= MIN_PIXELS)
    .map((d) => ({ id: d.id, mm: d.valueMm, px: pixelLength(d), ratio: d.valueMm / pixelLength(d) }))
  const agree = (a: number, b: number) => Math.abs(a - b) <= tolerance * Math.min(a, b)
  const mismatchesFor = (scale: number, used: ReadonlySet<string>) => candidates
    .filter((c) => !used.has(c.id))
    .map((c) => ({ id: c.id, mmPerPixel: c.ratio, expectedMm: Math.round(c.px * scale) }))
  if (candidates.length < 2) return { ok: false, reason: 'few', mismatches: [] }

  // 후보마다 그것과 맞는 무리를 만들고 가장 큰 것을 고른다. 크기가 같은데 구성이 다르면 정할 수 없다.
  const groups = candidates.map((c) => candidates.filter((o) => agree(c.ratio, o.ratio)))
  const size = Math.max(...groups.map((g) => g.length))
  const best = groups.filter((g) => g.length === size)
  const sameMembers = best.every((g) => g.map((c) => c.id).join() === best[0]!.map((c) => c.id).join())
  const group = best[0]!
  const scale = group.reduce((s, c) => s + c.mm, 0) / group.reduce((s, c) => s + c.px, 0)
  // 고른 축척으로 다시 보아 맞는 치수만 쓴다(무리의 가장자리 후보가 평균에서 벗어날 수 있다).
  const used = candidates.filter((c) => agree(c.ratio, scale))
  const usedIds = new Set(used.map((c) => c.id))
  if (!sameMembers || used.length < 2 || used.length * 2 <= candidates.length) {
    return { ok: false, reason: 'disagree', mismatches: [] }
  }
  const final = used.reduce((s, c) => s + c.mm, 0) / used.reduce((s, c) => s + c.px, 0)
  return { ok: true, mmPerPixel: final, used: used.map((c) => c.id), mismatches: mismatchesFor(final, usedIds) }
}
