import type { MemoPlace, MemoResolution, MemoTarget } from '../src/index.ts'
import { faceContains, findEntity, roomOutlines, type FaceOutline, type Point, type Scene } from '@home-renderer/scene-core'

/**
 * 장면에서 메모 대상의 위치를 찾는 예. 메모 모듈은 장면을 읽지 않으므로 앱(M3-15)이 이것을 옮겨 쓴다.
 * 방을 정하는 규칙은 `MemoResolver`의 설명과 같다.
 */
export function resolveInScene(scene: Scene, target: MemoTarget): MemoResolution {
  switch (target.kind) {
    case 'home':
      return { status: 'found', place: null }
    case 'placement': {
      const placement = findEntity(scene, 'placements', target.id)
      if (!placement) return { status: 'missing' }
      const point = { x: placement.position.x, y: placement.position.y }
      return found(placement.levelId, point, roomsAt(scene, placement.levelId, point), placement.name, placement.item.type === 'void')
    }
    case 'room': {
      const room = findEntity(scene, 'rooms', target.id)
      if (!room) return { status: 'missing' }
      return found(room.levelId, room.anchor, [{ id: room.id, name: room.name }], room.name)
    }
    case 'wall': {
      const wall = findEntity(scene, 'walls', target.id)
      if (!wall) return { status: 'missing' }
      const middle = { x: Math.round((wall.start.x + wall.end.x) / 2), y: Math.round((wall.start.y + wall.end.y) / 2) }
      const length = Math.round(Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y))
      return found(wall.levelId, middle, roomsBorderedBy(scene, wall.levelId, wall.id), `벽 ${length}mm`)
    }
    case 'point':
      if (!findEntity(scene, 'levels', target.levelId)) return { status: 'missing' }
      return found(target.levelId, target.point, roomsAt(scene, target.levelId, target.point), `${target.point.x}, ${target.point.y}`)
  }
}

function found(levelId: string, point: Point, rooms: MemoPlace['rooms'], label: string, isVoid?: boolean): MemoResolution {
  return { status: 'found', place: { levelId, point, rooms, label, ...(isVoid && { void: true }) } }
}

const outlines = new WeakMap<Scene, Map<string, ReturnType<typeof roomOutlines>>>()

function regionsOf(scene: Scene, levelId: string) {
  let levels = outlines.get(scene)
  if (!levels) outlines.set(scene, (levels = new Map()))
  let regions = levels.get(levelId)
  if (!regions) levels.set(levelId, (regions = roomOutlines(scene, levelId)))
  return regions.regions
}

function roomsWhere(scene: Scene, levelId: string, test: (face: FaceOutline) => boolean): MemoPlace['rooms'] {
  const rooms: MemoPlace['rooms'] = []
  for (const [id, face] of regionsOf(scene, levelId)) {
    const room = scene.rooms[id]
    if (face && room && test(face)) rooms.push({ id, name: room.name })
  }
  return rooms.sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}

const roomsAt = (scene: Scene, levelId: string, point: Point) => roomsWhere(scene, levelId, (face) => faceContains(face, point))
/** 벽의 일부라도 영역의 경계를 이루는 방. 긴 벽은 한쪽에 여러 방이 닿을 수 있다. */
const roomsBorderedBy = (scene: Scene, levelId: string, wallId: string) =>
  roomsWhere(scene, levelId, (face) => face.boundaryIds.includes(wallId))
