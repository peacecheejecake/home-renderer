import type { Point } from '@home-renderer/scene-core'

/** 3x3 사영 변환. 행 우선이며 점은 열 벡터다. */
export type Matrix = readonly [number, number, number, number, number, number, number, number, number]

/** 왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래 */
export type Quad = readonly [Point, Point, Point, Point]

export const translation = (x: number, y: number): Matrix => [1, 0, x, 0, 1, y, 0, 0, 1]
export const scaling = (x: number, y = x): Matrix => [x, 0, 0, 0, y, 0, 0, 0, 1]

/** 화면에서 시계 방향으로 도는 회전 (y가 아래쪽) */
export function rotation(degrees: number): Matrix {
  const radians = (degrees * Math.PI) / 180
  const [c, s] = [Math.cos(radians), Math.sin(radians)]
  return [c, -s, 0, s, c, 0, 0, 0, 1]
}

/** 오른쪽 것부터 차례로 적용하는 변환 하나로 합친다. */
export const compose = (...matrices: Matrix[]): Matrix =>
  matrices.reduce((a, b) => {
    const at = (row: number, column: number) =>
      a[row * 3]! * b[column]! + a[row * 3 + 1]! * b[column + 3]! + a[row * 3 + 2]! * b[column + 6]!
    return [at(0, 0), at(0, 1), at(0, 2), at(1, 0), at(1, 1), at(1, 2), at(2, 0), at(2, 1), at(2, 2)]
  })

export function transform(m: Matrix, p: Point): Point {
  const w = m[6] * p.x + m[7] * p.y + m[8]
  return { x: (m[0] * p.x + m[1] * p.y + m[2]) / w, y: (m[3] * p.x + m[4] * p.y + m[5]) / w }
}

export function invert([a, b, c, d, e, f, g, h, i]: Matrix): Matrix {
  const [A, B, C] = [e * i - f * h, f * g - d * i, d * h - e * g]
  const k = 1 / (a * A + b * B + c * C)
  return [
    A * k, (c * h - b * i) * k, (b * f - c * e) * k,
    B * k, (a * i - c * g) * k, (c * d - a * f) * k,
    C * k, (b * g - a * h) * k, (a * e - b * d) * k,
  ]
}

/** 한 변이 1인 정사각형을 네 점으로 옮기는 변환 */
export function unitSquareToQuad([p0, p1, p2, p3]: Quad): Matrix {
  const [dx1, dx2, dx3] = [p1.x - p2.x, p3.x - p2.x, p0.x - p1.x + p2.x - p3.x]
  const [dy1, dy2, dy3] = [p1.y - p2.y, p3.y - p2.y, p0.y - p1.y + p2.y - p3.y]
  const det = dx1 * dy2 - dx2 * dy1
  const g = (dx3 * dy2 - dx2 * dy3) / det
  const h = (dx1 * dy3 - dx3 * dy1) / det
  return [
    p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
    p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y,
    g, h, 1,
  ]
}
