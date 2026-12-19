import { LAB_SCALE, labToHex, srgbToLabInt, type Lab } from './lab.ts'
import { fillPolygon, polygonArea } from './mask.ts'
import { SURFACES, type ImageSize, type PhotoRegions, type Point, type Surface } from './response.ts'

/**
 * 사진 한 장의 면별 대표색(계획 M4 2.7). 다각형 안에서 뺄 영역을 제외한 픽셀을 Lab으로 바꾸고,
 * 밝기 상·하위를 잘라 그림자·반사를 뺀 뒤 L, a, b 각각의 중앙값을 낸다.
 *
 * 입력은 RGBA 픽셀 배열(브라우저의 ImageData와 같은 모양)이라 브라우저와 Node에서 같은 결과다.
 */

/** RGBA 8비트 픽셀. 길이는 width × height × 4 */
export interface PixelImage {
  readonly data: Uint8Array | Uint8ClampedArray
  readonly width: number
  readonly height: number
}

export interface ColorOptions {
  /** 어두운 쪽에서 버릴 비율(그림자). 기본 0.15 */
  readonly trimDark?: number
  /** 밝은 쪽에서 버릴 비율(반사, 창 밖 하늘, 조명). 기본 0.15 */
  readonly trimBright?: number
  /** 남은 픽셀이 이보다 적으면 건너뛴다. 기본 256 */
  readonly minPixels?: number
  /** 남은 픽셀이 이미지 넓이의 이 비율보다 적으면 건너뛴다. 기본 0.002 */
  readonly minAreaRatio?: number
  /** 면 하나에서 색을 재는 최대 픽셀 수. 넘으면 고른 간격으로 뽑는다. 기본 250000 */
  readonly maxSamples?: number
}

export const DEFAULT_COLOR_OPTIONS: Required<ColorOptions> = {
  trimDark: 0.15,
  trimBright: 0.15,
  minPixels: 256,
  minAreaRatio: 0.002,
  maxSamples: 250_000,
}

/**
 * 면을 건너뛴 이유
 * - outside: 다각형의 대부분이 이미지 밖이다
 * - excluded: 다각형은 충분히 크지만 뺄 영역이나 다른 면과 겹친 곳을 빼니 남은 픽셀이 적다
 * - too-small: 다각형 자체가 너무 작다
 */
export type SkipReason = 'outside' | 'excluded' | 'too-small'

export interface SurfaceColor {
  readonly surface: Surface
  readonly lab: Lab
  /** #rrggbb */
  readonly hex: string
  /** 0~1. 그 면 다각형들의 confidence를 넓이로 가중한 평균 */
  readonly confidence: number
  /** 색 계산에 쓴 픽셀 수(입력 픽셀 배열 기준) */
  readonly pixels: number
  /** pixels가 이미지 넓이에서 차지하는 비율. 해상도와 상관없는 넓이라 여러 장 합칠 때 가중치로 쓴다 */
  readonly areaRatio: number
  /** 그 면의 다각형들(원래 사진의 픽셀 좌표) */
  readonly regions: readonly (readonly Point[])[]
  /** 근거로 보일 가장 넓은 다각형(원래 사진의 픽셀 좌표) */
  readonly region: readonly Point[]
}

export interface SkippedSurface {
  readonly surface: Surface
  readonly reason: SkipReason
  /** 남은 픽셀 수 */
  readonly pixels: number
  /** 그 면의 다각형들(원래 사진의 픽셀 좌표). 화면에서 어디가 문제인지 보일 때 쓴다 */
  readonly regions: readonly (readonly Point[])[]
}

export interface PhotoColors {
  readonly imageId: string
  /** 원래 사진 크기. 결과의 모든 좌표가 이 크기의 픽셀 좌표다 */
  readonly image: ImageSize
  /** 계산한 면. floor, wall, ceiling 차례이고 응답에 없던 면은 없다 */
  readonly surfaces: readonly SurfaceColor[]
  readonly skipped: readonly SkippedSurface[]
}

export interface PhotoColorInput {
  readonly imageId: string
  /** 원래 사진이나 그것을 줄인 사본의 픽셀. 색은 여기서 잰다 */
  readonly pixels: PixelImage
  readonly regions: PhotoRegions
  /**
   * 영역 좌표가 가리키는 이미지 크기(PhotoAnalyzer 결과의 image). 서버가 줄여 보냈으면 줄인 크기다.
   * 주지 않으면 photo와 같다.
   */
  readonly regionsImage?: ImageSize
  /**
   * 원래 사진 크기(scene-core Photo의 width, height). 결과 좌표는 이 크기로 옮긴다. scene-core 제안의 근거 영역이
   * 원래 이미지의 픽셀 좌표이기 때문이다(M4-6 floorplan이 줄인 좌표를 배경 크기로 늘리는 것과 같다).
   * 주지 않으면 픽셀 배열의 크기다.
   */
  readonly photo?: ImageSize
}

const EXCLUDED = 8
const bitOf = (s: Surface) => 1 << SURFACES.indexOf(s)

export function computeSurfaceColors(input: PhotoColorInput, options: ColorOptions = {}): PhotoColors {
  const o = { ...DEFAULT_COLOR_OPTIONS, ...options }
  const { width, height, data } = input.pixels
  if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0) || data.length !== width * height * 4) {
    throw new Error(`픽셀 배열의 길이(${data.length})가 ${width}×${height} RGBA와 맞지 않는다`)
  }
  const photo = input.photo ?? { width, height }
  const from = input.regionsImage ?? photo
  const scaler = (to: ImageSize) => {
    const fx = to.width / from.width
    const fy = to.height / from.height
    return (polygon: readonly Point[]) => polygon.map((p) => ({ x: p.x * fx, y: p.y * fy }))
  }
  const toPixels = scaler({ width, height })
  const toPhoto = scaler(photo)

  // 픽셀마다 어느 면(비트 0~2)과 뺄 영역(비트 3)에 들었는지
  const labels = new Uint8Array(width * height)
  const present = SURFACES.filter((s) => input.regions.surfaces.some((r) => r.surface === s))
  const confidenceSum = new Map<Surface, number>()
  const confidenceWeight = new Map<Surface, number>()
  const area = new Map<Surface, number>()
  for (const region of input.regions.surfaces) {
    const bit = bitOf(region.surface)
    const polygon = toPixels(region.polygon)
    const filled = fillPolygon(polygon, width, height, (i) => { labels[i]! |= bit })
    // 이미지 밖으로만 나간 다각형은 confidence 평균에 넣지 않는다
    confidenceSum.set(region.surface, (confidenceSum.get(region.surface) ?? 0) + region.confidence * filled)
    confidenceWeight.set(region.surface, (confidenceWeight.get(region.surface) ?? 0) + filled)
    area.set(region.surface, (area.get(region.surface) ?? 0) + polygonArea(polygon))
  }
  for (const region of input.regions.excludes) {
    fillPolygon(toPixels(region.polygon), width, height, (i) => { labels[i]! |= EXCLUDED })
  }

  // 한 면에만 들고 뺄 영역이 아닌 불투명한 픽셀만 쓴다. 두 면이 겹친 곳은 어느 쪽 색인지 알 수 없어 뺀다.
  const inside = new Float64Array(3)
  const usable = new Float64Array(3)
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!
    if (label === 0) continue
    for (let s = 0; s < 3; s++) if (label & (1 << s)) inside[s]! += 1
    if ((label === 1 || label === 2 || label === 4) && data[i * 4 + 3]! >= 128) usable[label >> 1]! += 1
  }

  const minPixels = Math.max(o.minPixels, Math.ceil(o.minAreaRatio * width * height))
  const surfaces: SurfaceColor[] = []
  const skipped: SkippedSurface[] = []
  for (const surface of present) {
    const s = SURFACES.indexOf(surface)
    const regions = input.regions.surfaces.filter((r) => r.surface === surface).map((r) => toPhoto(r.polygon))
    const count = usable[s]!
    if (count < minPixels) {
      const reason: SkipReason = inside[s]! * 2 < area.get(surface)! ? 'outside'
        : inside[s]! >= minPixels ? 'excluded' : 'too-small'
      skipped.push({ surface, reason, pixels: count, regions })
      continue
    }
    const lab = robustLab(collect(labels, data, 1 << s, count, o.maxSamples), o.trimDark, o.trimBright)
    const weight = confidenceWeight.get(surface)!
    surfaces.push({
      surface,
      lab,
      hex: labToHex(lab),
      confidence: round2(confidenceSum.get(surface)! / weight),
      pixels: count,
      areaRatio: count / (width * height),
      regions,
      region: largest(regions),
    })
  }
  return { imageId: input.imageId, image: { width: photo.width, height: photo.height }, surfaces, skipped }
}

/** 면 하나의 픽셀을 0.01 단위 정수 Lab으로 모은다. 많으면 scan 순서로 고른 간격마다 하나씩 뽑는다 */
function collect(labels: Uint8Array, data: PixelImage['data'], label: number, count: number, maxSamples: number): Int32Array {
  const step = Math.max(1, Math.ceil(count / maxSamples))
  const out = new Int32Array(Math.ceil(count / step) * 3)
  let seen = 0
  let n = 0
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== label || data[i * 4 + 3]! < 128) continue
    if (seen++ % step !== 0) continue
    srgbToLabInt(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!, out, n * 3)
    n++
  }
  return n * 3 === out.length ? out : out.subarray(0, n * 3)
}

/**
 * 밝기 상·하위를 잘라낸 뒤 L, a, b 각각의 중앙값. 정수만 다루므로 엔진마다 같다.
 * 같은 밝기가 많으면 경계 값은 모두 남긴다.
 */
export function robustLab(samples: Int32Array, trimDark: number, trimBright: number): Lab {
  const n = samples.length / 3
  const ls = new Int32Array(n)
  for (let i = 0; i < n; i++) ls[i] = samples[i * 3]!
  ls.sort()
  const lo = ls[Math.min(n - 1, Math.floor(n * trimDark))]!
  const hi = ls[Math.max(0, Math.ceil(n * (1 - trimBright)) - 1)]!
  const kept: [number[], number[], number[]] = [[], [], []]
  for (let i = 0; i < n; i++) {
    const l = samples[i * 3]!
    if (l < lo || l > hi) continue
    kept[0].push(l)
    kept[1].push(samples[i * 3 + 1]!)
    kept[2].push(samples[i * 3 + 2]!)
  }
  const [l, a, b] = kept.map(median) as [number, number, number]
  return { l: l / LAB_SCALE, a: a / LAB_SCALE, b: b / LAB_SCALE }
}

/** 중앙값. 짝수 개면 가운데 두 값 중 작은 쪽이다. 값이 0.01 단위 정수로 남아야 여러 장 합칠 때 그대로 정수로 되돌릴 수 있다 */
function median(values: number[]): number {
  values.sort((p, q) => p - q)
  return values[(values.length - 1) >> 1]!
}

function largest(regions: readonly (readonly Point[])[]): readonly Point[] {
  let best = regions[0]!
  let bestArea = -1
  for (const r of regions) {
    const a = polygonArea(r)
    if (a > bestArea) { best = r; bestArea = a }
  }
  return best
}

export const round2 = (n: number) => Math.round(n * 100) / 100

/** 건너뛴 이유의 안내 문장 */
export function skipReasonText(reason: SkipReason): string {
  switch (reason) {
    case 'outside': return '영역이 사진 밖에 있습니다'
    case 'excluded': return '가구나 창 등을 빼고 나니 남은 부분이 너무 작습니다'
    case 'too-small': return '영역이 너무 작습니다'
  }
}
