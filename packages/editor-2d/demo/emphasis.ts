import {
  addEntity, applyChanges, diffScenes, findEntity, moveLine, removeEntity, updateEntity, type Change, type Emphasis, type EmphasisGhost,
  type Kind, type Scene,
} from '@home-renderer/scene-core'
import { add, scenes } from './scenes.ts'

/** 2D에 그리지 않는 종류. 비교 화면(M5-4)도 가구 사본은 기본으로 숨긴다. */
const hidden = new Set<Kind>(['levels', 'photos', 'furnitureVersions'])

/**
 * 두 장면의 차이를 강조와 유령으로 바꾼다. 비교 화면(M5-7)이 할 일을 데모에서 흉내 낸 것이다.
 * 출처만 바뀐 것은 숨긴다.
 */
export function compare(before: Scene, after: Scene): { emphasis: Emphasis[]; ghosts: EmphasisGhost[] } {
  const emphasis: Emphasis[] = []
  const ghosts: EmphasisGhost[] = []
  for (const { kind, id, type, fields } of diffScenes(before, after)) {
    if (hidden.has(kind) || (type === 'changed' && fields.length === 0)) continue
    if (type !== 'removed') emphasis.push({ kind, id, tone: type })
    if (type === 'removed' || type === 'moved') {
      ghosts.push({ kind, entity: findEntity(before, kind, id)!, tone: type } as EmphasisGhost)
    }
  }
  return { emphasis, ghosts }
}

const step = (scene: Scene, make: (scene: Scene) => Change[]) => applyChanges(scene, make(scene))

/** furnished를 고친 배치안. 가구 이동·삭제·추가, 벽·창 삭제, 문과 경계선 이동, 방 색 변경이 다 들어 있다. */
export function rearranged(): Scene {
  let scene = scenes.furnished!()
  scene = step(scene, (s) => updateEntity(s, 'placements', 'sofa', { position: { x: 1500, y: 2500, elevation: 0 }, rotation: 0 }))
  scene = step(scene, (s) => updateEntity(s, 'placements', 'table', { rotation: 0 }))
  scene = step(scene, (s) => removeEntity(s, 'placements', 'bed'))
  scene = step(scene, (s) => removeEntity(s, 'openings', 'window-bedroom'))
  scene = step(scene, (s) => removeEntity(s, 'walls', 'wall-entrance-shaft'))
  scene = step(scene, (s) => removeEntity(s, 'rooms', 'room-entrance-shaft'))
  scene = step(scene, (s) => updateEntity(s, 'openings', 'door-bedroom', {
    position: { ...findEntity(s, 'openings', 'door-bedroom')!.position, x: 1500 },
  }))
  scene = step(scene, (s) => moveLine(s, 'dividers', 'divider-living-kitchen', { x: 300, y: 0 }))
  scene = step(scene, (s) => updateEntity(s, 'rooms', 'room-bedroom', { floorColor: '#a7c4a0' }))
  scene = step(scene, (s) => updateEntity(s, 'rooms', 'room-kitchen', { anchor: { x: 4200, y: 2000 } }))
  return add(scene, 'placements', {
    id: 'desk', levelId: 'level-1', name: '책상', rotation: 0, position: { x: 1400, y: 5300, elevation: 0 },
    size: { width: 1200, depth: 600, height: 740 }, item: { type: 'furniture', variantVersionId: 'demo' },
  })
}

/** 평면도 인식(M4-7)이 신뢰도 낮음으로 낼 요소를 흉내 낸 것. 같은 속성(tone 'uncertain')으로 그린다. */
export const uncertain: Emphasis[] = [
  { kind: 'walls', id: 'wall-shaft-upper', tone: 'uncertain' },
  { kind: 'walls', id: 'wall-shaft-step', tone: 'uncertain' },
  { kind: 'walls', id: 'wall-shaft-lower', tone: 'uncertain' },
  { kind: 'walls', id: 'wall-bath-utility', tone: 'uncertain' },
  { kind: 'openings', id: 'window-utility', tone: 'uncertain' },
  { kind: 'rooms', id: 'room-bath-shaft', tone: 'uncertain' },
]

/**
 * 가구 100개를 강조하는 두 장면. 반은 옮기고 반은 크기를 바꾸며(변경 무늬), 따로 50개를 지운다(삭제 무늬).
 * 강조 100개와 유령 100개로 무늬가 가장 많을 때도 화면 조작이 끊기지 않는지 본다.
 */
export function crowded(): { before: Scene; after: Scene } {
  let before = scenes.furnished!()
  let after = before
  for (let i = 0; i < 150; i++) {
    const position = { x: 300 + (i % 10) * 600, y: 300 + Math.floor(i / 10) * 400, elevation: 0 }
    const entity = {
      id: `many-${i}`, levelId: 'level-1', name: `가구 ${i + 1}`, rotation: (i * 15) % 360, position,
      size: { width: 400, depth: 300, height: 500 }, item: { type: 'void' as const },
    }
    before = applyChanges(before, addEntity(before, 'placements', entity))
    if (i >= 100) continue
    const changed = i < 50
      ? { ...entity, position: { ...position, x: position.x + 150, y: position.y + 120 } }
      : { ...entity, size: { ...entity.size, width: 500 } }
    after = applyChanges(after, addEntity(after, 'placements', changed))
  }
  return { before, after }
}
