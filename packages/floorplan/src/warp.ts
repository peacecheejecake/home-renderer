import type { Matrix } from './matrix.ts'

export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/**
 * 결과의 firstRow번째 줄부터 output의 높이만큼 채운다. toSource는 결과의 좌표를 원본의 좌표로 바꾼다.
 * 캔버스의 2D 변환은 원근을 표현하지 못해 직접 계산한다. 원본은 불투명해야 하고, 원본 밖은 흰색이다.
 * toUnit은 결과의 좌표를 펼친 직사각형 안의 비율(0~1)로 바꾼다. 주면 그 밖도 흰색으로 칠한다.
 */
export function warpRows(source: Pixels, output: Pixels, toSource: Matrix, firstRow: number, toUnit?: Matrix): void {
  const { data: from, width, height } = source
  const to = output.data
  const [a, b, c, d, e, f, g, h, i] = toSource
  const [ua, ub, uc, va, vb, vc] = toUnit ?? [0, 0, 0, 0, 0, 0]
  let at = 0
  for (let row = 0; row < output.height; row++) {
    const y = firstRow + row + 0.5
    for (let column = 0; column < output.width; column++, at += 4) {
      const x = column + 0.5
      const w = g * x + h * y + i
      const sx = (a * x + b * y + c) / w
      const sy = (d * x + e * y + f) / w
      to[at + 3] = 255
      const u = ua * x + ub * y + uc
      const v = va * x + vb * y + vc
      if (!(w > 0 && u >= 0 && v >= 0 && u <= 1 && v <= 1 && sx >= 0 && sy >= 0 && sx <= width && sy <= height)) {
        to[at] = to[at + 1] = to[at + 2] = 255
        continue
      }
      // 픽셀의 중심은 0.5에 있다. 가장자리 반 픽셀은 바깥 줄을 그대로 쓴다.
      const px = Math.min(width - 1, Math.max(0, sx - 0.5))
      const py = Math.min(height - 1, Math.max(0, sy - 0.5))
      const x0 = Math.floor(px)
      const y0 = Math.floor(py)
      const fx = px - x0
      const fy = py - y0
      const p00 = (y0 * width + x0) * 4
      const p10 = x0 + 1 < width ? p00 + 4 : p00
      const below = y0 + 1 < height ? width * 4 : 0
      for (let channel = 0; channel < 3; channel++) {
        const top = from[p00 + channel]! * (1 - fx) + from[p10 + channel]! * fx
        const bottom = from[p00 + below + channel]! * (1 - fx) + from[p10 + below + channel]! * fx
        to[at + channel] = top * (1 - fy) + bottom * fy
      }
    }
  }
}
