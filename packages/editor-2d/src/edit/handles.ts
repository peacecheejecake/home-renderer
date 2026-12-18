import { distance, findEntity, openingSpan, type Point, type Scene, type Selection } from '@home-renderer/scene-core'
import type { PlanViewport } from '../camera.ts'
import { sideDirection, type Target } from './edits.ts'

export interface Handle {
  target: Target
  /** 화면 좌표 */
  at: Point
  /** body는 그리지 않는다. 얇은 문·창의 몸통을 손가락으로 잡을 자리만 넓힌다. */
  shape: 'point' | 'move' | 'side' | 'rotate' | 'body'
  /** 손잡이를 벌려 놓았을 때, 마우스로는 함께 잡히는 원래 자리 */
  edge?: Point
  /** 손잡이가 요소에서 떨어져 있을 때 이어 줄 화면의 점 */
  from?: Point
}

/** 손잡이로 보는 반지름(px). 손가락은 지름 44px를 확보한다. */
export const HANDLE_REACH = { mouse: 11, touch: 22 }
/** 이웃한 손잡이를 손가락의 지름만큼 떨어뜨린다. */
const SPACING = 2 * HANDLE_REACH.touch
/** 이보다 가까운 원래 자리까지 잡으면 마우스로도 가운데를 잡기 어렵다. */
const EDGE_SPACING = 4 * HANDLE_REACH.mouse

/** 손잡이가 화면 안에 다 보이려면 가장자리에서 떨어져야 하는 거리(px) */
const EDGE = 12

const along = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/** 두 끝의 손잡이. 가까우면 바깥쪽으로 벌려, 그 사이에 몸통을 잡을 자리를 손가락 하나만큼 남긴다. */
function endHandles(a: Point, b: Point): Pick<Handle, 'at' | 'from' | 'edge'>[] {
  const d = distance(a, b)
  const extra = d > 0 ? Math.max(0, (2 * SPACING) / d - 1) / 2 : 0
  const edge = (p: Point) => (d >= EDGE_SPACING ? { edge: p } : {})
  return [{ at: along(a, b, -extra), from: a, ...edge(a) }, { at: along(a, b, 1 + extra), from: b, ...edge(b) }]
}

export function handlesOf(scene: Scene, levelId: string, selection: Selection, view: PlanViewport): Handle[] {
  if (!selection) return []
  const { kind, id } = selection
  if (kind === 'walls' || kind === 'dividers') {
    const line = findEntity(scene, kind, id)
    if (line?.levelId !== levelId || distance(line.start, line.end) === 0) return []
    const [a, b] = [view.toScreen(line.start), view.toScreen(line.end)]
    const [start, end] = endHandles(a, b)
    return [
      { target: { type: 'corner', kind, id, end: 'start' }, shape: 'point', ...start! },
      { target: { type: 'corner', kind, id, end: 'end' }, shape: 'point', ...end! },
      { target: { type: 'line', kind, id }, at: along(a, b, 0.5), shape: 'move' },
    ]
  }
  if (kind === 'openings') {
    const opening = findEntity(scene, 'openings', id)
    const wall = opening && findEntity(scene, 'walls', opening.position.wallId)
    if (!wall || wall.levelId !== levelId) return []
    const span = openingSpan(wall, opening)
    const [a, b] = [view.toScreen(span.start), view.toScreen(span.end)]
    const [start, end] = endHandles(a, b)
    return [
      { target: { type: 'opening-end', id, end: 'start' }, shape: 'side', ...start! },
      { target: { type: 'opening-end', id, end: 'end' }, shape: 'side', ...end! },
      { target: { type: 'opening', id }, at: along(a, b, 0.5), shape: 'body' },
    ]
  }
  if (kind === 'fixtures' || kind === 'placements') {
    const body = kind === 'fixtures' ? findEntity(scene, 'fixtures', id) : findEntity(scene, 'placements', id)
    if (body?.levelId !== levelId) return []
    // 가구의 크기는 사본이 정하므로 크기 손잡이가 없다. 빈 공간은 크기를 바꾼다.
    const sized = !('item' in body) || body.item.type === 'void'
    const center = view.toScreen(body.position)
    const out = (side: 'left' | 'right' | 'front' | 'back', extra: number) => {
      const d = sideDirection(body.rotation, side)
      const half = ((side === 'left' || side === 'right' ? body.size.width : body.size.depth) / 2) * view.scale
      // 작은 설비에서도 네 손잡이와 가운데의 끌 자리가 겹치지 않게 한다.
      const reach = Math.max(half, SPACING) + extra
      const from = { x: center.x + d.x * half, y: center.y + d.y * half }
      return {
        at: { x: center.x + d.x * reach, y: center.y + d.y * reach }, from,
        ...(extra === 0 && half * 2 >= EDGE_SPACING && { edge: from }),
      }
    }
    // 돌리기는 잡은 자리에서 움직인 각도만큼이라 어느 쪽에 두어도 같다. 앞쪽이 화면 밖이면 뒤쪽에 둔다.
    const inside = ({ at }: { at: Point }) => at.x >= EDGE && at.x <= view.width - EDGE && at.y >= EDGE && at.y <= view.height - EDGE
    const [front, back] = [out('front', SPACING), out('back', SPACING)]
    const rotate = inside(back) && !inside(front) ? back : front
    if (kind === 'fixtures') {
      return [
        ...(['left', 'right', 'front', 'back'] as const).map((side): Handle => (
          { target: { type: 'fixture-side', id, side }, shape: 'side', ...out(side, 0) })),
        { target: { type: 'fixture-rotate', id }, shape: 'rotate', ...rotate },
      ]
    }
    return [
      ...(sized ? (['left', 'right', 'front', 'back'] as const).map((side): Handle => (
        { target: { type: 'placement-side', id, side }, shape: 'side', ...out(side, 0) })) : []),
      { target: { type: 'placement-rotate', id }, shape: 'rotate', ...rotate },
    ]
  }
  return []
}

/** 누른 자리에서 가장 가까운 손잡이. edges가 참이면(마우스) 벌려 놓기 전의 자리도 함께 본다. */
export function handleAt<T extends { at: Point; edge?: Point }>(
  handles: readonly T[], p: Point, reach: number, edges = false,
): T | null {
  let best: { handle: T; d: number } | null = null
  for (const handle of handles) {
    const d = Math.min(distance(handle.at, p), edges && handle.edge ? distance(handle.edge, p) : Infinity)
    if (d <= reach && (!best || d < best.d)) best = { handle, d }
  }
  return best && best.handle
}
