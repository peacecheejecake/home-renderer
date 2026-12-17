import { findEntity, type Opening, type Point, type Scene, type Wall } from './schema.ts'
import { TOLERANCE, distance, openingSpan, roundPoint } from './topology.ts'

/** 벽의 start에서 잰 구간(mm) */
export interface WallSpan {
  from: number
  to: number
}

type Vertical = Pick<Opening, 'sillHeight' | 'height'>
/** 손으로 줄일 수 있는 문·창의 가장 작은 폭 */
export const MIN_OPENING_WIDTH = 100

/** 벽의 start에서 offset만큼 떨어진 곳에서 시작하는 문·창의 위치. openingSpan의 반대다. */
export function openingPosition(wall: Wall, offset: number, width: number): Opening['position'] {
  const t = (offset + Math.ceil(width / 2)) / (distance(wall.start, wall.end) || 1)
  const at: Point = roundPoint({
    x: wall.start.x + (wall.end.x - wall.start.x) * t, y: wall.start.y + (wall.end.y - wall.start.y) * t,
  })
  return { wallId: wall.id, ...at }
}

/**
 * 벽에서 문·창을 놓을 수 있는 구간들. 높이가 겹치지 않는 문·창은 막지 않는다(validateScene과 같은 기준).
 * ignoreId는 옮기는 중인 문·창이다.
 */
export function freeSpans(scene: Scene, wall: Wall, shape: Vertical, ignoreId?: string): WallSpan[] {
  const taken = Object.values(scene.openings)
    .filter((o) => o.position.wallId === wall.id && o.id !== ignoreId
      && o.sillHeight < shape.sillHeight + shape.height && shape.sillHeight < o.sillHeight + o.height)
    .map((o) => openingSpan(wall, o))
    .sort((a, b) => a.offset - b.offset)
  const free: WallSpan[] = []
  let from = 0
  for (const { offset, width } of taken) {
    if (offset > from) free.push({ from, to: offset })
    from = Math.max(from, offset + width)
  }
  const length = distance(wall.start, wall.end)
  if (length > from) free.push({ from, to: length })
  return free
}

/** 중심이 middle에 가장 가까우면서 벽과 다른 문·창을 벗어나지 않는 자리. 폭이 들어갈 곳이 없으면 null. */
export function fitOpening(
  scene: Scene, wall: Wall, shape: Vertical & { width: number }, middle: number, ignoreId?: string,
): number | null {
  const { width } = shape
  const wanted = Math.round(middle) - Math.ceil(width / 2)
  const offsets = freeSpans(scene, wall, shape, ignoreId)
    // 기울어진 벽에서는 좌표 반올림만큼 구간이 줄어 보일 수 있다.
    .filter(({ from, to }) => to - from >= width - TOLERANCE / 2)
    .map(({ from, to }) => Math.max(from, Math.min(to - width, wanted)))
    .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))
  return offsets[0] ?? null
}

/** 한쪽 끝을 at(벽의 start에서 잰 거리)으로 옮긴 구간. 반대쪽 끝은 그대로 두고, 옆의 문·창이나 벽 끝에서 멈춘다. */
export function resizeOpening(
  scene: Scene, opening: Opening, end: 'start' | 'end', at: number,
): { offset: number; width: number } | null {
  const wall = findEntity(scene, 'walls', opening.position.wallId)
  if (!wall) return null
  const { offset, width } = openingSpan(wall, opening)
  const center = offset + width / 2
  const space = freeSpans(scene, wall, opening, opening.id).find((s) => s.from <= center && s.to >= center)
  if (!space) return null
  const far = offset + width
  const smallest = Math.min(MIN_OPENING_WIDTH, width)
  if (end === 'start') {
    const next = Math.round(far - Math.max(space.from, Math.min(far - smallest, at)))
    return { offset: far - next, width: next }
  }
  return { offset, width: Math.round(Math.min(space.to, Math.max(offset + smallest, at)) - offset) }
}
