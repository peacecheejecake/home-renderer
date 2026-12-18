import {
  addEntity, applyChanges, furnitureVersionId, placeFurniture, type FurnitureVersion, type NewPlacement, type Part,
  type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'

/** 시험과 데모가 함께 쓰는, 예시 집에 가구를 놓은 장면 */

const edge = (ratio: number, mm: number) => ({ ratio, mm })
const span = (a: [number, number], b: [number, number]) => [edge(...a), edge(...b)] as [ReturnType<typeof edge>, ReturnType<typeof edge>]

export function version(
  name: string, category: FurnitureVersion['category'], size: FurnitureVersion['size'],
  extra: Partial<Pick<FurnitureVersion, 'parts' | 'color' | 'mount' | 'rug'>> = {},
): FurnitureVersion {
  const content = {
    furnitureId: `lib-${name}`, name, category, options: [], size,
    estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false, ...extra,
  }
  return { id: furnitureVersionId(content), ...content }
}

const sofaParts: Part[] = [
  { type: 'box', name: '좌석', x: span([0, 0], [1, 0]), y: span([0, 0], [1, 0]), z: span([0, 0], [0, 420]) },
  { type: 'box', name: '등받이', x: span([0, 0], [1, 0]), y: span([0, 0], [0, 200]), z: span([0, 420], [1, 0]) },
  { type: 'box', name: '팔걸이', x: span([0, 0], [0, 150]), y: span([0, 200], [1, 0]), z: span([0, 420], [0, 620]) },
  { type: 'box', name: '팔걸이', x: span([1, -150], [1, 0]), y: span([0, 200], [1, 0]), z: span([0, 420], [0, 620]) },
]
const tableParts: Part[] = [
  { type: 'box', name: '상판', x: span([0, 0], [1, 0]), y: span([0, 0], [1, 0]), z: span([1, -30], [1, 0]) },
  ...[[0, 30, 0, 90], [1, -90, 1, -30]].flatMap(([xr, xa, xr2, xb]) => [[0, 30, 0, 90], [1, -90, 1, -30]].map(([yr, ya, yr2, yb]) => ({
    type: 'cylinder' as const, name: '다리',
    x: span([xr!, xa!], [xr2!, xb!]), y: span([yr!, ya!], [yr2!, yb!]), z: span([0, 0], [1, -30]),
  }))),
]

export const versions = {
  sofa: version('3인 소파', 'sofa', { width: 2000, depth: 900, height: 800 }, { parts: sofaParts, color: '#6b7280' }),
  table: version('식탁', 'table', { width: 1400, depth: 800, height: 720 }, { parts: tableParts, color: '#a16207' }),
  chair: version('의자', 'chair', { width: 450, depth: 500, height: 850 }),
  shelf: version('벽 선반', 'cabinet', { width: 800, depth: 300, height: 600 }, { mount: 'wall' }),
  armchair: version('안락의자', 'chair', { width: 800, depth: 800, height: 900 }, { color: '#2563eb' }),
  rug: version('러그', 'rug', { width: 1600, depth: 1200, height: 10 }, { rug: true }),
  bed: version('침대', 'bed', { width: 1500, depth: 2000, height: 450 }),
}

let scene: Scene = homeScene
const place = (v: FurnitureVersion, p: Omit<NewPlacement, 'levelId'>) => {
  scene = applyChanges(scene, placeFurniture(scene, v, { levelId: 'level-1', ...p }))
}
const at = (x: number, y: number, elevation = 0) => ({ x, y, elevation })

// 거실 서쪽 벽(wall-left)에 붙인 소파. 회전 270이면 앞면이 +x(방 안)를 본다.
place(versions.sofa, { id: 'sofa', position: at(500, 1550), rotation: 270 })
// 거실 북쪽 벽(wall-top)에 건 선반
place(versions.shelf, { id: 'shelf', position: at(1300, 200, 1500), rotation: 0 })
place(versions.armchair, { id: 'armchair', position: at(1700, 2400), rotation: 30 })
place(versions.rug, { id: 'rug', position: at(1400, 1550), rotation: 0 })
// 주방의 식탁과 식탁 아래로 반쯤 들어간 의자
place(versions.table, { id: 'table', position: at(3900, 1800), rotation: 0 })
place(versions.chair, { id: 'chair', position: at(3600, 2300), rotation: 180 })
// 침실 남쪽 벽에 머리를 둔 침대. 회전 180이면 앞면이 -y(방 안)를 본다.
place(versions.bed, { id: 'bed', position: at(1700, 5250), rotation: 180 })
scene = applyChanges(scene, addEntity(scene, 'placements', {
  id: 'void-desk', levelId: 'level-1', name: '책상 자리', position: at(2900, 3550, 0), rotation: 0,
  size: { width: 800, depth: 600, height: 750 }, item: { type: 'void' },
}))

export const furnishedScene = scene
