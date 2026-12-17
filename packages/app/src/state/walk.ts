import { distance, interiorPoint, roomRegions, type Scene, type Selection, type Viewpoint } from '@home-renderer/scene-core'

/** renderer-3d의 DEFAULT_EYE_HEIGHT와 같다. 거기서 가져오면 3D 코드가 첫 화면에 딸려 온다. 같은지는 시험이 본다. */
export const EYE_HEIGHT = 1500

/**
 * 처음 걷기 시작할 곳. 고른 방이 있으면 그 방, 없으면 가장 넓은 방의 안쪽에서 가장 먼 모서리를 본다.
 * 집의 한가운데는 벽이나 문 앞일 때가 많아 첫 화면에 아무것도 보이지 않을 수 있다. 닫힌 방이 없으면 null.
 */
export function walkStart(scene: Scene, levelId: string, selection: Selection): Viewpoint | null {
  const { regions } = roomRegions(scene, levelId)
  const chosen = selection?.kind === 'rooms' ? regions.get(selection.id) : null
  const face = chosen ?? [...regions.values()].filter((f) => f !== null).sort((a, b) => b.area - a.area)[0]
  const position = face && interiorPoint(face)
  if (!position) return null
  const target = face.outline.reduce((far, p) => (distance(position, p) > distance(position, far) ? p : far))
  const heading = (Math.atan2(target.x - position.x, position.y - target.y) * 180) / Math.PI
  return { levelId, position, eyeHeight: EYE_HEIGHT, heading: (heading + 360) % 360, pitch: 0 }
}
