import type { Point } from './response.ts'

/**
 * 다각형을 픽셀 격자에 채운다. 픽셀 (x, y)는 가운데 (x + 0.5, y + 0.5)가 다각형 안이면 들어간다(짝홀 규칙).
 * 이미지 밖 부분은 잘린다. 사칙연산만 써서 브라우저와 Node가 같은 픽셀을 고른다.
 * 고른 픽셀마다 visit(index)를 부르고, 고른 픽셀 수를 돌려준다.
 */
export function fillPolygon(
  polygon: readonly Point[], width: number, height: number, visit: (index: number) => void,
): number {
  if (polygon.length < 3) return 0
  let minY = Infinity
  let maxY = -Infinity
  for (const p of polygon) {
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  const firstRow = Math.max(0, Math.ceil(minY - 0.5))
  const lastRow = Math.min(height - 1, Math.floor(maxY - 0.5))
  const xs: number[] = []
  let count = 0
  for (let row = firstRow; row <= lastRow; row++) {
    const cy = row + 0.5
    xs.length = 0
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!
      const b = polygon[(i + 1) % polygon.length]!
      // 위쪽 끝은 넣고 아래쪽 끝은 빼서 꼭짓점이 두 번 세지지 않게 한다
      if ((a.y <= cy && cy < b.y) || (b.y <= cy && cy < a.y)) {
        xs.push(a.x + ((cy - a.y) * (b.x - a.x)) / (b.y - a.y))
      }
    }
    xs.sort((p, q) => p - q)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k]! - 0.5))
      const to = Math.min(width, Math.ceil(xs[k + 1]! - 0.5))
      const base = row * width
      for (let col = from; col < to; col++) visit(base + col)
      if (to > from) count += to - from
    }
  }
  return count
}

/** 다각형의 넓이(픽셀², 신발끈 공식). 이미지 밖 부분도 센다 */
export function polygonArea(polygon: readonly Point[]): number {
  let sum = 0
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!
    const b = polygon[(i + 1) % polygon.length]!
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) / 2
}
