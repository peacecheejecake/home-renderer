import {
  addEntity, applyChanges, emptyScene, type Kind, type NewEntity, type Opening, type Point,
  type Provenance,
} from '../src/index.ts'

/**
 * samples/IMG_3543의 평면도를 손으로 옮긴 장면.
 * 주요 벽 위치는 도면 치수, 나머지는 도면 비율(약 5.73mm/px)로 추정했다.
 * 손그림 배치안과 외벽 밖의 설비 공간은 넣지 않았다.
 */
const L = 'level-1'
const estimated = (confidence: number, ...fields: string[]): Provenance =>
  Object.fromEntries(fields.map((f) => [f, { source: 'ai', confidence }]))
const documented = (...fields: string[]): Provenance =>
  Object.fromEntries(fields.map((f) => [f, { source: 'document' }]))

let scene = emptyScene()
const put = <K extends Kind>(kind: K, entity: NewEntity<K>) => {
  scene = applyChanges(scene, addEntity(scene, kind, entity))
}

put('levels', {
  id: L, name: '1층', elevation: 0, ceilingHeight: 2300,
  provenance: estimated(0.3, 'ceilingHeight'),
})

const wall = (id: string, start: [number, number], end: [number, number], position: Provenance) => {
  const p = ([x, y]: [number, number]): Point => ({ x, y })
  put('walls', {
    id, levelId: L, start: p(start), end: p(end), thickness: 100,
    provenance: { ...position, ...estimated(0.3, 'thickness') },
  })
}
const exact = documented('start', 'end')
const scaled = estimated(0.7, 'start', 'end')
const hidden = estimated(0.1, 'start', 'end') // 편집 도구 모음에 가려진 부분

wall('wall-top', [0, 0], [6300, 0], exact)
wall('wall-left', [0, 0], [0, 6300], exact)
wall('wall-bottom', [0, 6300], [5050, 6300], exact)
wall('wall-middle', [0, 3100], [5050, 3100], exact)
wall('wall-bedroom-bath', [3400, 3100], [3400, 6300], exact)
wall('wall-room3-left', [5050, 2030], [5050, 6300], scaled)
wall('wall-room3-top', [5050, 2030], [7500, 2030], scaled)
wall('wall-room3-right', [7500, 2030], [7500, 4790], scaled)
wall('wall-room3-bottom', [5050, 4790], [7500, 4790], scaled)
wall('wall-entrance-left', [5270, 0], [5270, 2030], scaled)
wall('wall-entrance-right', [6300, 0], [6300, 2030], scaled)
wall('wall-entrance-shaft', [5270, 500], [6300, 500], scaled)
wall('wall-shaft-top', [4770, 4455], [5050, 4455], scaled)
wall('wall-shaft-upper', [4770, 4455], [4770, 5130], hidden)
wall('wall-shaft-step', [4605, 5130], [4770, 5130], hidden)
wall('wall-shaft-lower', [4605, 5130], [4605, 6300], hidden)
wall('wall-bath-utility', [3400, 5130], [4605, 5130], hidden)

/** 벽의 start에서 offset만큼 떨어진 곳에서 시작하는 문·창의 위치 */
const onWall = (wallId: string, offset: number, width: number): Opening['position'] => {
  const { start, end } = scene.walls[wallId]!
  const middle = offset + Math.ceil(width / 2)
  return {
    wallId,
    x: start.x + Math.sign(end.x - start.x) * middle,
    y: start.y + Math.sign(end.y - start.y) * middle,
  }
}

const size = { ...estimated(0.5, 'position', 'width'), ...estimated(0.3, 'height', 'sillHeight') }
const window = (id: string, wallId: string, offset: number, width: number) =>
  put('openings', {
    id, position: onWall(wallId, offset, width), kind: 'window', width, height: 1200, sillHeight: 900, provenance: size,
  })
window('window-living', 'wall-left', 590, 2000)
window('window-bedroom', 'wall-bottom', 820, 2000)
window('window-utility', 'wall-bottom', 3630, 850)
window('window-room3', 'wall-room3-bottom', 470, 1500)

const door = (
  id: string, wallId: string, offset: number, width: number,
  hinge: 'start' | 'end', side: 'left' | 'right',
) =>
  put('openings', {
    id, position: onWall(wallId, offset, width), kind: 'door', width, height: 2100, sillHeight: 0,
    swing: { hinge, side }, provenance: size,
  })
door('door-entrance', 'wall-entrance-right', 1105, 680, 'end', 'left')
door('door-bedroom', 'wall-middle', 2705, 645, 'end', 'right')
door('door-bath', 'wall-middle', 3560, 665, 'start', 'right')
door('door-room3', 'wall-room3-left', 90, 660, 'start', 'left')
put('openings', {
  id: 'door-hall', position: onWall('wall-entrance-left', 975, 970), kind: 'sliding-door',
  width: 970, height: 2100, sillHeight: 0, provenance: size,
})

put('dividers', {
  id: 'divider-living-kitchen', levelId: L, start: { x: 2620, y: 0 }, end: { x: 2620, y: 3100 },
  provenance: estimated(0.3, 'start', 'end'),
})

const room = (id: string, name: string, type: NewEntity<'rooms'>['type'], x: number, y: number) =>
  put('rooms', { id, levelId: L, name, type, anchor: { x, y } })
room('room-living', '거실', 'living', 1300, 1550)
room('room-kitchen', '주방/식당', 'kitchen', 3900, 1550)
room('room-bedroom', '침실', 'bedroom', 1700, 4700)
room('room-bath', '욕실', 'bathroom', 4000, 3900)
room('room-utility', '다용도실', 'utility', 4000, 5700)
room('room-3', '방 3', 'bedroom', 6275, 3400)
room('room-entrance', '현관', 'entrance', 5785, 1400)
room('room-entrance-shaft', '설비 공간 1', 'shaft', 5785, 250)
room('room-bath-shaft', '설비 공간 2', 'shaft', 4900, 5700)

const fixture = (
  id: string, name: string, kind: NewEntity<'fixtures'>['kind'],
  x: number, y: number, rotation: number, width: number, depth: number, height: number,
) =>
  put('fixtures', {
    id, levelId: L, name, kind, position: { x, y, elevation: 0 }, rotation,
    size: { width, depth, height }, provenance: estimated(0.5, 'position', 'size'),
  })
fixture('fixture-tall', '키큰장/냉장고', 'tall-cabinet', 3195, 375, 0, 1150, 650, 2100)
fixture('fixture-counter', '싱크·쿡탑', 'kitchen-counter', 4495, 375, 0, 1450, 650, 850)
fixture('fixture-toilet', '변기', 'toilet', 4675, 3425, 90, 450, 650, 750)
fixture('fixture-washbasin', '세면대', 'washbasin', 4760, 4037, 90, 600, 480, 850)
fixture('fixture-shower', '샤워 칸막이', 'shower-partition', 4110, 4455, 0, 1320, 10, 2000)
fixture('fixture-shoes', '신발장', 'built-in-storage', 5785, 732, 0, 930, 365, 2100)

export const homeScene = scene
