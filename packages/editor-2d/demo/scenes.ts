import {
  addEntity, applyChanges, boxVersion, emptyScene, updateEntity, type Kind, type NewEntity, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'

/** 가구 배치는 장면에 있는 사본을 가리켜야 하므로, 크기가 같은 상자 사본을 먼저 넣고 그것을 가리키게 한다. */
export function add<K extends Kind>(scene: Scene, kind: K, entity: NewEntity<K>): Scene {
  if (kind === 'placements') {
    const placement = entity as NewEntity<'placements'>
    if (placement.item.type === 'furniture') {
      const version = boxVersion(placement.size, placement.name || undefined)
      scene = applyChanges(scene, addEntity(scene, 'furnitureVersions', version))
      entity = { ...placement, item: { type: 'furniture', variantVersionId: version.id } } as unknown as NewEntity<K>
    }
  }
  return applyChanges(scene, addEntity(scene, kind, entity))
}

const paint = (scene: Scene, id: string, floorColor: string) =>
  applyChanges(scene, updateEntity(scene, 'rooms', id, { floorColor }))

const onFloor = (x: number, y: number) => ({ x, y, elevation: 0 })

/** fixtures/home에 바닥 색상과 가구, 빈 공간을 더한 장면 */
function furnished(): Scene {
  let scene = homeScene
  for (const [id, color] of [
    ['room-living', '#e8d3b0'], ['room-kitchen', '#e8d3b0'], ['room-bedroom', '#c9b08a'],
    ['room-bath', '#bcd3dc'], ['room-entrance', '#4b5563'],
  ] as const) scene = paint(scene, id, color)
  const levelId = 'level-1'
  const furniture = { type: 'furniture', variantVersionId: 'demo' } as const
  scene = add(scene, 'placements', {
    id: 'sofa', levelId, name: '소파', item: furniture, rotation: 270, position: onFloor(2050, 1700),
    size: { width: 1890, depth: 800, height: 690 },
  })
  scene = add(scene, 'placements', {
    id: 'bed', levelId, name: '침대', item: furniture, rotation: 90, position: onFloor(1100, 5000),
    size: { width: 1600, depth: 2000, height: 450 },
  })
  scene = add(scene, 'placements', {
    id: 'table', levelId, name: '식탁', item: furniture, rotation: 30, position: onFloor(3900, 1900),
    size: { width: 1200, depth: 750, height: 740 },
  })
  return add(scene, 'placements', {
    id: 'void', levelId, name: '책상 자리', item: { type: 'void' }, rotation: 0, position: onFloor(6700, 4300),
    size: { width: 1400, depth: 700, height: 750 },
  })
}

/** 배경 이미지. 100px마다 눈금이 있고 벽 중심선 자리에 붉은 선이 있다. 장면 좌표 -500에서 시작하고 1px이 10mm다. */
export const underlayImage = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="850" height="750" viewBox="0 0 850 750">' +
  '<rect width="850" height="750" fill="#fffbe6"/>' +
  '<path stroke="#b7b7b7" d="M100 0V750M200 0V750M300 0V750M400 0V750M500 0V750M600 0V750M700 0V750M800 0V750' +
  'M0 100H850M0 200H850M0 300H850M0 400H850M0 500H850M0 600H850M0 700H850"/>' +
  '<path fill="none" stroke="#e11d48" stroke-width="3" d="M680 50H50V680H555V253H800V529H555M50 360H555"/></svg>',
)}`

const withUnderlay = (scene: Scene) => applyChanges(scene, updateEntity(scene, 'levels', 'level-1', {
  underlay: { imageId: 'plan', width: 850, height: 750, position: { x: -500, y: -500 }, mmPerPixel: 10 },
}))

/** 기울고 두께가 다른 벽, 여러 종류의 문·창, 좁은 방, 닫히지 않은 방, 겹친 요소 */
function angled(): Scene {
  let scene = add(emptyScene(), 'levels', { id: 'level-1', name: '1층', elevation: 0, ceilingHeight: 2400 })
  const levelId = 'level-1'
  const wall = (id: string, a: [number, number], b: [number, number], thickness = 200) => {
    scene = add(scene, 'walls', {
      id, levelId, start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness,
    })
  }
  wall('a', [1000, 0], [6000, 800], 300)
  wall('b', [6000, 800], [7000, 5000])
  wall('c', [7000, 5000], [2500, 6000], 100)
  wall('d', [2500, 6000], [0, 3000])
  wall('e', [0, 3000], [1000, 0])
  wall('narrow-top', [7600, 800], [8000, 800], 100)
  wall('narrow-right', [8000, 800], [8000, 4800], 100)
  wall('narrow-bottom', [8000, 4800], [7600, 4800], 100)
  wall('narrow-left', [7600, 4800], [7600, 800], 100)
  wall('open-1', [8800, 1000], [10800, 1000])
  wall('open-2', [8800, 1000], [8800, 3000])
  const room = (id: string, name: string, x: number, y: number) => {
    scene = add(scene, 'rooms', { id, levelId, name, type: 'other', anchor: { x, y } })
  }
  room('main', '다각형 방', 3000, 3000)
  room('narrow', '아주 좁은 창고', 7800, 2800)
  room('open', '열린 방', 9800, 2000)
  const opening = (
    id: string, kind: NewEntity<'openings'>['kind'], wallId: string, x: number, y: number, width: number,
    swing?: { hinge: 'start' | 'end'; side: 'left' | 'right' },
  ) => {
    scene = add(scene, 'openings', {
      id, kind, position: { wallId, x, y }, width, height: 2100, sillHeight: kind === 'window' ? 900 : 0,
      ...(swing ? { swing } : {}),
    })
  }
  opening('window', 'window', 'a', 3500, 400, 1800)
  opening('door', 'door', 'b', 6500, 2900, 900, { hinge: 'start', side: 'right' })
  opening('door-plain', 'door', 'c', 4000, 5667, 800)
  opening('passage', 'passage', 'd', 1250, 4500, 1000)
  opening('sliding', 'sliding-door', 'e', 500, 1500, 1400)
  const body = (id: string, name: string, x: number, y: number, width: number, depth: number, rotation = 0) => {
    scene = add(scene, 'placements', {
      id, levelId, name, rotation, position: onFloor(x, y), size: { width, depth, height: 500 },
      item: { type: 'furniture', variantVersionId: 'demo' },
    })
  }
  body('lamp', '등', 3000, 4200, 300, 300)
  body('rug', '러그', 3000, 4200, 2200, 1400, 15)
  return scene
}

/** 방마다 벽을 따로 그려, 바깥벽이 한 줄로 이어진 집. 왼쪽 방의 위쪽 벽은 가로지르는 벽 없이 둘로 나뉘어 있다. */
function neighbours(): Scene {
  let scene = add(emptyScene(), 'levels', { id: 'level-1', name: '1층', elevation: 0, ceilingHeight: 2400 })
  for (const [id, x1, y1, x2, y2] of [
    ['top-1', 0, 0, 2000, 0], ['top-2', 2000, 0, 5000, 0], ['top-right', 5000, 0, 8000, 0], ['between', 5000, 0, 5000, 4000],
    ['bottom-left', 5000, 4000, 0, 4000], ['left', 0, 4000, 0, 0], ['right', 8000, 0, 8000, 4000], ['bottom-right', 8000, 4000, 5000, 4000],
  ] as const) scene = add(scene, 'walls', { id, levelId: 'level-1', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 150 })
  for (const [id, name, x] of [['living', '거실', 2500], ['bedroom', '침실', 6500]] as const) {
    scene = add(scene, 'rooms', { id, levelId: 'level-1', name, type: 'other', anchor: { x, y: 2000 } })
  }
  scene = add(scene, 'openings', {
    id: 'window', kind: 'window', position: { wallId: 'top-2', x: 3500, y: 0 }, width: 1500, height: 1200, sillHeight: 900,
  })
  return scene
}

export const scenes: Record<string, () => Scene> = {
  home: () => homeScene,
  furnished,
  underlay: () => withUnderlay(furnished()),
  angled,
  neighbours,
  empty: () => add(emptyScene(), 'levels', { id: 'level-1', name: '1층', elevation: 0, ceilingHeight: 2400 }),
}
