import type { Point } from '@home-renderer/scene-core'

/**
 * 화면 좌표는 그림이 그려지는 영역의 왼쪽 위가 (0, 0)인 CSS 픽셀이고, 평면 좌표는 장면과 같은 mm다.
 * 두 좌표 모두 x는 오른쪽, y는 아래쪽이라 뒤집거나 돌리지 않고 배율과 이동만 쓴다.
 */

export interface ScreenSize {
  width: number
  height: number
}

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** 화면 한가운데에 놓인 평면 좌표와 배율. 가운데를 기준으로 하므로 화면 크기가 바뀌어도 보던 곳이 남는다. */
export interface Camera {
  center: Point
  /** 1mm가 차지하는 픽셀 */
  scale: number
}

/** 현재 화면과 평면 사이의 변환. 그리는 순간의 값이므로 저장해 두지 않는다. */
export interface PlanViewport extends ScreenSize {
  /** 1mm가 차지하는 픽셀 */
  scale: number
  toScreen(plan: Point): Point
  /** 결과는 반올림하지 않는다. */
  toPlan(screen: Point): Point
  /** 평면 좌표로 그린 SVG 요소를 화면에 옮기는 transform 값 */
  transform: string
}

const MIN_SCALE = 0.01
const MAX_SCALE = 2
/** 내용이 거의 없을 때 지나치게 확대하지 않도록, 전체 보기는 적어도 이만큼의 범위(mm)를 담는다. */
const MIN_EXTENT = 1000
const DEFAULT_BOUNDS: Bounds = { minX: 0, minY: 0, maxX: 10_000, maxY: 10_000 }

export function boundsOf(points: Iterable<Point>): Bounds | null {
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const { x, y } of points) {
    bounds.minX = Math.min(bounds.minX, x)
    bounds.minY = Math.min(bounds.minY, y)
    bounds.maxX = Math.max(bounds.maxX, x)
    bounds.maxY = Math.max(bounds.maxY, y)
  }
  return bounds.minX <= bounds.maxX ? bounds : null
}

/** 내용 전체가 여백을 두고 들어가는 카메라. reserved와 insetTop은 아래쪽과 위쪽에서 버튼이 차지하는 높이(px)다. */
export function fitCamera(bounds: Bounds | null, size: ScreenSize, reserved = 0, insetTop = 0): Camera {
  const { minX, minY, maxX, maxY } = bounds ?? DEFAULT_BOUNDS
  const padding = Math.min(40, Math.min(size.width, size.height) * 0.08)
  // 화면이 아주 낮으면 버튼 자리를 비우지 않는다.
  const bottom = size.height > 3 * reserved ? reserved : 0
  const top = size.height > 3 * insetTop ? insetTop : 0
  const scale = Math.min(
    MAX_SCALE,
    (size.width - 2 * padding) / Math.max(maxX - minX, MIN_EXTENT),
    (size.height - bottom - top - 2 * padding) / Math.max(maxY - minY, MIN_EXTENT),
  )
  return { center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 + (bottom - top) / 2 / scale }, scale }
}

/** 화면의 from에 있던 평면의 점이 to에 오도록 옮기면서 factor배 확대한다. */
export function moveAndZoom(
  camera: Camera, size: ScreenSize, from: Point, to: Point, factor = 1, bounds: Bounds | null = null,
): Camera {
  // 아주 큰 도면은 전체 보기의 배율이 하한보다 작을 수 있다. 이미 범위를 벗어나 있으면 튀지 않게 제자리에 둔다.
  const low = Math.min(MIN_SCALE, fitCamera(bounds, size).scale / 2, camera.scale)
  const high = Math.max(MAX_SCALE, camera.scale)
  const scale = Math.max(low, Math.min(high, camera.scale * factor))
  const fixed = createViewport(camera, size).toPlan(from)
  return {
    center: {
      x: fixed.x - (to.x - size.width / 2) / scale,
      y: fixed.y - (to.y - size.height / 2) / scale,
    },
    scale,
  }
}

export function createViewport({ center, scale }: Camera, { width, height }: ScreenSize): PlanViewport {
  const left = width / 2 - center.x * scale
  const top = height / 2 - center.y * scale
  return {
    width,
    height,
    scale,
    toScreen: ({ x, y }) => ({ x: left + x * scale, y: top + y * scale }),
    toPlan: ({ x, y }) => ({ x: (x - left) / scale, y: (y - top) / scale }),
    transform: `matrix(${scale} 0 0 ${scale} ${left} ${top})`,
  }
}
