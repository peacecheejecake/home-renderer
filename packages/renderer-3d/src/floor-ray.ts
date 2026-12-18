import type { Point } from '@home-renderer/scene-core'
import type { Bounds } from './model.ts'

/** 3D 좌표(m)의 반직선. 방향은 단위 벡터다. */
export interface Ray3 {
  origin: { x: number; y: number; z: number }
  direction: { x: number; y: number; z: number }
}

/**
 * 시선이 수평 면과 이루는 각이 이보다 작으면(sin 값) 맞힌 점을 믿지 않는다.
 * 수평에 가까울수록 화면의 1px이 바닥에서 한없이 길어져 가구가 멀리 튄다.
 */
export const MIN_SLOPE = Math.sin((1.5 * Math.PI) / 180)
/** 층의 범위에서 이만큼(mm) 넘게 벗어난 점도 믿지 않는다. 지평선 가까이 끌어도 집 밖으로 날아가지 않는다. */
export const BOUNDS_MARGIN = 1000

export interface FloorHit {
  /** 평면 좌표(mm) */
  point: Point
  /** 반직선의 시작에서 맞힌 점까지의 거리(m) */
  distance: number
}

/**
 * 반직선이 높이 planeY(m, 3D의 Y)인 수평 면과 만나는 점. 면에서 멀어지거나 거의 나란하거나,
 * 층의 범위(bounds)에서 크게 벗어나면 null이다. 이때 끄는 쪽은 마지막 자리에 머문다.
 */
export function floorHit(ray: Ray3, planeY: number, bounds: Bounds | null): FloorHit | null {
  const { origin, direction } = ray
  const rise = planeY - origin.y
  // 면을 향해 가고, 기울기가 충분해야 한다.
  if (Math.abs(direction.y) < MIN_SLOPE || Math.sign(direction.y) !== Math.sign(rise) || rise === 0) return null
  const distance = rise / direction.y
  const point = { x: (origin.x + direction.x * distance) * 1000, y: (origin.z + direction.z * distance) * 1000 }
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  if (bounds) {
    const { min, max } = bounds
    if (point.x < min.x - BOUNDS_MARGIN || point.x > max.x + BOUNDS_MARGIN
      || point.y < min.y - BOUNDS_MARGIN || point.y > max.y + BOUNDS_MARGIN) return null
  }
  return { point, distance }
}

/**
 * 시선 방향의 깊이(m)에서 화면 1px이 몇 mm인지의 역수(px/mm). 세로 시야각(도)과 화면 높이(px)로 구한다.
 * 맞춤 거리(화면 px)를 장면의 mm로 바꿀 때 쓴다.
 */
export function pixelsPerMm(depth: number, fov: number, height: number): number {
  const visible = 2 * Math.max(0.01, depth) * Math.tan((fov * Math.PI) / 360) * 1000
  return height / visible
}
