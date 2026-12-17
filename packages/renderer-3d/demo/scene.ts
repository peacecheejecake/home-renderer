import { addEntity, applyChanges, updateEntity, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'

const colors: Record<string, { floorColor: string; wallColor: string; ceilingColor?: string }> = {
  'room-living': { floorColor: '#c9a26d', wallColor: '#e9e2d0' },
  'room-kitchen': { floorColor: '#d8c7a3', wallColor: '#b9cbb0' },
  'room-bedroom': { floorColor: '#a9825a', wallColor: '#b7c7dd', ceilingColor: '#eef3fa' },
  'room-bath': { floorColor: '#7f949c', wallColor: '#9fd0d0' },
  'room-utility': { floorColor: '#a3a7a8', wallColor: '#d9d9d2' },
  'room-3': { floorColor: '#b98f68', wallColor: '#e3b9ae' },
  'room-entrance': { floorColor: '#8d8f94', wallColor: '#d8cbe3' },
}

/** 색을 지정한 예시 집에 가구, 빈 공간, 낮은 벽을 하나씩 더한 장면 */
export const demoScene: Scene = (() => {
  let scene = homeScene
  for (const [id, patch] of Object.entries(colors)) {
    scene = applyChanges(scene, updateEntity(scene, 'rooms', id, patch))
  }
  const common = { levelId: 'level-1' }
  scene = applyChanges(scene, addEntity(scene, 'placements', {
    ...common, id: 'sofa', name: '소파', position: { x: 600, y: 2400, elevation: 0 }, rotation: 270,
    size: { width: 1000, depth: 850, height: 800 }, item: { type: 'furniture', variantVersionId: 'sofa-v1' },
  }))
  scene = applyChanges(scene, addEntity(scene, 'placements', {
    ...common, id: 'bed', name: '침대', position: { x: 900, y: 5100, elevation: 0 }, rotation: 0,
    size: { width: 1500, depth: 2000, height: 450 }, item: { type: 'furniture', variantVersionId: 'bed-v1' },
  }))
  scene = applyChanges(scene, addEntity(scene, 'placements', {
    ...common, id: 'void', name: '빈 공간', position: { x: 6700, y: 4200, elevation: 0 }, rotation: 20,
    size: { width: 900, depth: 600, height: 1200 }, item: { type: 'void' },
  }))
  scene = applyChanges(scene, addEntity(scene, 'walls', {
    ...common, id: 'wall-low', start: { x: 2620, y: 3100 }, end: { x: 2620, y: 2300 }, thickness: 100, height: 1000,
  }))
  return scene
})()
