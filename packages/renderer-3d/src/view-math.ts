import { viewDirection, type Point, type Viewpoint } from '@home-renderer/scene-core'
import type { Bounds } from './model.ts'

export type ViewMode = 'orbit' | 'first-person'

const RADIANS = Math.PI / 180

/** 화면의 크기와 세로 시야각(도) */
export interface Lens {
  width: number
  height: number
  fov: number
}

/** 세로로 긴 휴대폰에서는 가로 시야가 너무 좁아지므로 가로 시야각을 먼저 확보한다. */
export function fieldOfView(mode: ViewMode, width: number, height: number): number {
  const [vertical, horizontal, limit] = mode === 'orbit' ? [45, 28, 60] : [65, 50, 90]
  const needed = (2 * Math.atan(Math.tan((horizontal * RADIANS) / 2) / (width / height || 1))) / RADIANS
  return Math.min(limit, Math.max(vertical, needed))
}

export const normalizeHeading = (degrees: number) => (((degrees % 360) + 360) % 360) + 0

/** 시선을 따라 distance(mm)만큼 움직인 시점 */
export function advance(view: Viewpoint, distance: number): Viewpoint {
  const d = viewDirection(view)
  return {
    ...view,
    position: { x: view.position.x + d.x * distance, y: view.position.y + d.y * distance },
    eyeHeight: view.eyeHeight + d.elevation * distance,
  }
}

/** 시선 위로 distance만큼 떨어진 점을 중심으로 돈다. 범위를 벗어난 채 받은 각도는 더 벗어나지만 않게 한다. */
export function orbitBy(view: Viewpoint, distance: number, turn: number, tilt: number): Viewpoint {
  const center = advance(view, distance)
  return advance({
    ...center,
    heading: normalizeHeading(view.heading + turn),
    pitch: tiltWithin(view.pitch, tilt, -90, -5),
  }, -distance)
}

export function tiltWithin(pitch: number, tilt: number, min: number, max: number): number {
  return Math.max(Math.min(min, pitch), Math.min(Math.max(max, pitch), pitch + tilt)) + 0
}

/** 바닥과 나란히 움직인다. right와 forward는 화면 기준의 거리(mm)다. */
export function slide(heading: number, right: number, forward: number): Point {
  const h = heading * RADIANS
  return {
    x: Math.cos(h) * right + Math.sin(h) * forward,
    y: Math.sin(h) * right - Math.cos(h) * forward,
  }
}

/** 화면에서 끈 만큼 장면이 손가락을 따라오도록 할 때 카메라가 움직일 거리 */
export function panBy(view: Viewpoint, distance: number, lens: Lens, dx: number, dy: number): Viewpoint {
  const perPixel = (2 * distance * Math.tan((lens.fov * RADIANS) / 2)) / lens.height
  // 비스듬히 볼수록 화면의 1px이 바닥에서는 길다. 거의 수평이면 한없이 길어지므로 제한한다.
  const slope = Math.max(0.3, Math.abs(Math.sin(view.pitch * RADIANS)))
  const move = slide(view.heading, -dx * perPixel, (dy * perPixel) / slope)
  return { ...view, position: { x: view.position.x + move.x, y: view.position.y + move.y } }
}

/** 범위가 화면에 다 들어오는 궤도 시점과, 시점에서 회전 중심까지의 거리 */
export function fitBounds(
  levelId: string, bounds: Bounds, lens: Lens, heading = 0, pitch = -55,
): { view: Viewpoint; distance: number } {
  const { min, max, height } = bounds
  const center: Viewpoint = {
    levelId, heading, pitch, eyeHeight: height / 2, position: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 },
  }
  const forward = viewDirection(center)
  const up = viewDirection({ heading, pitch: pitch + 90 })
  const right = viewDirection({ heading: heading + 90, pitch: 0 })
  const tanV = Math.tan((lens.fov * RADIANS) / 2) * 0.92
  const tanH = tanV * (lens.width / lens.height)
  let distance = 1000
  for (const x of [min.x, max.x]) {
    for (const y of [min.y, max.y]) {
      for (const h of [0, height]) {
        const v = { x: x - center.position.x, y: y - center.position.y, elevation: h - center.eyeHeight }
        const along = (d: typeof v) => v.x * d.x + v.y * d.y + v.elevation * d.elevation
        distance = Math.max(distance, Math.abs(along(right)) / tanH - along(forward), Math.abs(along(up)) / tanV - along(forward))
      }
    }
  }
  return { view: advance(center, -distance), distance }
}

/** 밖에서 받은 시점의 회전 중심까지의 거리. 시선이 바닥에 닿는 곳을 중심으로 삼는다. */
export function pivotDistance(view: Viewpoint, fallback: number): number {
  const down = -viewDirection(view).elevation
  return down > 0.05 ? Math.min(60_000, Math.max(1000, view.eyeHeight / down)) : fallback
}
