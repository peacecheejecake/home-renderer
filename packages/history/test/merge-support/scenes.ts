import { VERSIONS } from './edits.ts'
import {
  addEntity, applyChanges, emptyScene, placeFurniture, type Change, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'

/** 예시 집(방 9개, 벽 17개)에 가구 몇 개를 놓은 장면. 무작위 시험의 공통 조상이다. */
export function baseScene(): Scene {
  let s = homeScene
  const spots = [[1300, 1500], [1700, 4700], [6275, 3400], [3900, 1700], [1000, 2500], [2200, 5500]] as const
  spots.forEach(([x, y], i) => {
    s = applyChanges(s, placeFurniture(s, VERSIONS[i % VERSIONS.length]!, {
      id: `base-p${i}`, levelId: 'level-1', position: { x, y, elevation: 0 }, rotation: 0,
    }))
  })
  // 층 두 개와 사진: 무작위 편집이 부모(층, 방)를 바꾸는 경우를 만들 수 있게 한다.
  const put = (changes: Change[]) => { s = applyChanges(s, changes) }
  put(addEntity(s, 'levels', { id: 'level-2', name: '2층', elevation: 2600, ceilingHeight: 2300 }))
  put(addEntity(s, 'walls', { id: 'l2-wall', levelId: 'level-2', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 100 }))
  put(placeFurniture(s, VERSIONS[1]!, { id: 'l2-p', levelId: 'level-2', position: { x: 1500, y: 1500, elevation: 0 }, rotation: 0 }))
  for (const [id, roomId] of [['photo-1', 'room-living'], ['photo-2', 'room-bedroom']] as const) {
    put(addEntity(s, 'photos', { id, roomId, imageId: `img-${id}`, width: 400, height: 300 }))
  }
  return s
}

/**
 * 격자 집. cols×rows칸마다 방 하나, 칸 경계마다 벽 하나(모서리를 공유), 안쪽 벽마다 문, 바깥 벽마다 창.
 * 칸마다 가구를 perRoom개 격자로 놓는다. 크기 측정용이다.
 */
export function gridHouse(cols: number, rows: number, perRoom: number, cell = 4000): Scene {
  let s = emptyScene()
  const add = (changes: Change[]) => { s = applyChanges(s, changes) }
  add(addEntity(s, 'levels', { id: 'L', name: '1층', elevation: 0, ceilingHeight: 2400 }))
  const wall = (id: string, x1: number, y1: number, x2: number, y2: number, outer: boolean) => {
    add(addEntity(s, 'walls', { id, levelId: 'L', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 100 }))
    const [x, y] = [Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2)]
    add(addEntity(s, 'openings', outer
      ? { id: `${id}-o`, position: { wallId: id, x, y }, kind: 'window', width: 1200, height: 1200, sillHeight: 900 }
      : { id: `${id}-o`, position: { wallId: id, x, y }, kind: 'door', width: 800, height: 2000, sillHeight: 0 }))
  }
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c < cols; c++) wall(`h${r}-${c}`, c * cell, r * cell, (c + 1) * cell, r * cell, r === 0 || r === rows)
  }
  for (let c = 0; c <= cols; c++) {
    for (let r = 0; r < rows; r++) wall(`v${c}-${r}`, c * cell, r * cell, c * cell, (r + 1) * cell, c === 0 || c === cols)
  }
  const side = Math.ceil(Math.sqrt(perRoom))
  const pitch = Math.floor((cell - 1200) / side)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      add(addEntity(s, 'rooms', {
        id: `room${r}-${c}`, levelId: 'L', name: `방 ${r}-${c}`, type: 'bedroom',
        anchor: { x: c * cell + 300, y: r * cell + 300 },
      }))
      for (let i = 0; i < perRoom; i++) {
        const version = VERSIONS[3]!
        add(placeFurniture(s, version, {
          id: `p${r}-${c}-${i}`, levelId: 'L', rotation: 0,
          position: { x: c * cell + 700 + (i % side) * pitch, y: r * cell + 700 + Math.floor(i / side) * pitch, elevation: 0 },
        }))
      }
    }
  }
  return s
}

/** 층을 뺀 요소 수(STORED_SCENE_LIMITS.entities와 같은 셈) */
export function entityCount(s: Scene): number {
  return [s.walls, s.openings, s.dividers, s.rooms, s.fixtures, s.placements, s.photos, s.furnitureVersions]
    .reduce((n, t) => n + Object.keys(t).length, 0)
}
