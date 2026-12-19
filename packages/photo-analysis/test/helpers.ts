import { deltaE2000, fillPolygon, hexToRgb, srgbToLab, type Lab, type PixelImage, type Point, type Surface } from '../src/index.ts'

/**
 * 정답색 허용 색차(CIEDE2000). M4-1 실측에서 정할 기준의 임시값이다.
 * 사람이 나란히 놓고 겨우 알아보는 차이가 2 안팎이다.
 */
export const TARGET_DELTA_E = 2

export const deltaToHex = (lab: Lab, hex: string) => deltaE2000(lab, srgbToLab(...hexToRgb(hex)))

/** 비교용: 다각형 안 픽셀 RGB의 단순 평균(뺄 영역도 자르기도 없음). 대표색 방식이 의미 있는지 보는 기준선이다 */
export function naiveMean(pixels: PixelImage, polygon: readonly Point[]): Lab {
  const sum = [0, 0, 0]
  const n = fillPolygon(polygon, pixels.width, pixels.height, (i) => {
    for (let c = 0; c < 3; c++) sum[c]! += pixels.data[i * 4 + c]!
  })
  return srgbToLab(...(sum.map((s) => Math.round(s / n)) as [number, number, number]))
}

/** 단색 이미지 */
export function solid(width: number, height: number, rgb: readonly [number, number, number], alpha = 255): PixelImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) data.set([...rgb, alpha], i * 4)
  return { data, width, height }
}

export const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
]

export const surface = (s: Surface, polygon: { x: number; y: number }[], confidence = 1) => ({ surface: s, polygon, confidence })
