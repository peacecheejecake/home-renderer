import {
  SceneError, addEntity, applyChanges, boxVersion, moveCorner, moveLine, placeFurniture, pruneFurnitureVersions, removeEntity,
  replaceItem, splitWall, updateEntity, type Change, type EditOrigin, type FurnitureVersion, type Kind, type Scene,
} from '@home-renderer/scene-core'
import type { Rng } from './rng.ts'

/** 같은 크기면 같은 id가 나오므로, 양쪽이 같은 가구를 따로 놓아도 사본이 겹친다. */
export const VERSIONS: FurnitureVersion[] = [
  boxVersion({ width: 2000, depth: 900, height: 800 }, '소파'),
  boxVersion({ width: 1400, depth: 800, height: 750 }, '식탁'),
  boxVersion({ width: 1500, depth: 2000, height: 450 }, '침대'),
  boxVersion({ width: 600, depth: 400, height: 1800 }, '책장'),
]
const COLORS = ['#ffffff', '#ddeeff', '#ffeedd', '#e0e0e0']
const NAMES = ['거실', '안방', '서재', '작업실', '손님방']

const ids = (scene: Scene, kind: Kind) => Object.keys(scene[kind]).sort()

export type EditMix = 'all' | 'geometry'

/**
 * 실제 편집 명령으로 무작위 편집 하나를 만든다. 명령이 거절하면 null.
 * all: 벽 이동·나누기·삭제, 모서리 이동(모든 층), 문 추가·삭제, 문 폭 확인, 부모 바꾸기, 가구 놓기·이동·교체·삭제와 사본 정리,
 *      설비 이동·추가·삭제, 경계선 추가·이동·삭제, 층 추가·삭제, 방 이름·색·삭제. 20%는 AI 출처.
 * geometry: 모서리 이동과 벽 이동만(기하 묶음 시험).
 */
export function randomEdit(scene: Scene, rng: Rng, mix: EditMix = 'all'): Change[] | null {
  const levels = ids(scene, 'levels')
  // 층이 여럿이면 1/4은 다른 층의 선을 고친다(2층 벽 옮기기·나누기).
  const levelId = rng.chance(0.75) ? levels[0] : rng.pick(levels)
  if (!levelId) return null
  const walls = Object.values(scene.walls).filter((w) => w.levelId === levelId).map((w) => w.id).sort()
  const roll = mix === 'geometry' ? rng.int(30, 45) : rng.int(0, 109)
  const ai = rng.chance(0.2)
  const origin: EditOrigin = ai ? { source: 'ai', confidence: rng.pick([0.3, 0.6, 0.9])! } : { source: 'user' }
  try {
    if (roll < 10) {
      const id = rng.pick(ids(scene, 'rooms'))
      if (!id) return null
      const patch = rng.chance(0.5)
        ? { name: rng.pick(NAMES)! }
        : rng.chance(0.5) ? { floorColor: rng.pick(COLORS)! } : { wallColor: rng.chance(0.2) ? undefined : rng.pick(COLORS)! }
      return updateEntity(scene, 'rooms', id, patch, origin)
    }
    if (roll < 22) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      const p = scene.placements[id]!
      const r = rng.int(0, 2)
      const patch = r === 0 ? { name: rng.pick(['소파', '내 소파', '큰 식탁', '침대'])! }
        : r === 1 ? { rotation: rng.pick([0, 90, 180, 270])! }
        : { position: { ...p.position, x: p.position.x + rng.int(-300, 300), y: p.position.y + rng.int(-300, 300) } }
      return updateEntity(scene, 'placements', id, patch, origin)
    }
    if (roll < 26) {
      const id = rng.pick(ids(scene, 'fixtures'))
      if (!id) return null
      const f = scene.fixtures[id]!
      return updateEntity(scene, 'fixtures', id, {
        position: { ...f.position, x: f.position.x + rng.int(-100, 100), y: f.position.y + rng.int(-100, 100) },
      }, origin)
    }
    if (roll < 28) {
      // 부모 바꾸기: 문·창을 다른 벽으로, 가구·설비를 다른 층으로, 사진을 다른 방으로(MCP move_opening 같은 편집)
      const what = rng.int(0, 2)
      if (what === 0) {
        const id = rng.pick(ids(scene, 'openings'))
        const w = scene.walls[rng.pick(walls)!]
        if (!id || !w) return null
        const x = Math.round((w.start.x + w.end.x) / 2)
        const y = Math.round((w.start.y + w.end.y) / 2)
        return updateEntity(scene, 'openings', id, { position: { wallId: w.id, x, y } })
      }
      if (what === 1) {
        const kind = rng.chance(0.7) ? 'placements' : 'fixtures'
        const id = rng.pick(ids(scene, kind))
        const level = rng.pick(levels)
        if (!id || !level) return null
        return updateEntity(scene, kind, id, { levelId: level })
      }
      const id = rng.pick(ids(scene, 'photos'))
      const room = rng.pick(ids(scene, 'rooms'))
      return id && room ? updateEntity(scene, 'photos', id, { roomId: room }) : null
    }
    if (roll < 30) {
      // 사용자가 AI 값을 확인하는 편집: 값은 그대로 두고 출처만 사용자로 바뀐다.
      const id = rng.pick(ids(scene, 'openings'))
      if (!id) return null
      return updateEntity(scene, 'openings', id, { width: scene.openings[id]!.width + (rng.chance(0.5) ? 0 : 100) })
    }
    if (roll < 38) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const from = rng.chance(0.5) ? w.start : w.end
      const to = { x: from.x + rng.int(-200, 200), y: from.y + rng.int(-200, 200) }
      return moveCorner(scene, levelId, from, to)
    }
    if (roll < 46) {
      const id = rng.pick(walls)
      if (!id) return null
      return moveLine(scene, 'walls', id, { x: rng.int(-150, 150), y: rng.int(-150, 150) })
    }
    if (roll < 52) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const length = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)
      if (length < 400) return null
      return splitWall(scene, w.id, Math.round(length * rng.int(30, 70) / 100))
    }
    if (roll < 56) {
      const id = rng.pick(walls)
      return id ? removeEntity(scene, 'walls', id) : null
    }
    if (roll < 64) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const length = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)
      if (length < 1000) return null
      const t = rng.int(30, 70) / 100
      const x = Math.round(w.start.x + (w.end.x - w.start.x) * t)
      const y = Math.round(w.start.y + (w.end.y - w.start.y) * t)
      return addEntity(scene, 'openings', { position: { wallId: w.id, x, y }, kind: 'door', width: 700, height: 2000, sillHeight: 0 })
    }
    if (roll < 68) {
      const id = rng.pick(ids(scene, 'openings'))
      return id ? removeEntity(scene, 'openings', id) : null
    }
    if (roll < 78) {
      const version = rng.pick(VERSIONS)!
      return placeFurniture(scene, scene.furnitureVersions[version.id] && rng.chance(0.3) ? version.id : version, {
        levelId, position: { x: rng.int(500, 6000), y: rng.int(500, 6000), elevation: 0 }, rotation: 0,
      })
    }
    if (roll < 86) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      const replacement = rng.chance(0.85) ? { version: rng.pick(VERSIONS)! } : { void: { width: 500, depth: 500, height: 500 } }
      return replaceItem(scene, id, replacement)
    }
    if (roll < 94) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      // 반쯤은 쓰지 않게 된 사본도 정리한다(앱의 정리 함수). 사본 합집합 규칙을 시험하기 위해서다.
      const removed = removeEntity(scene, 'placements', id)
      return rng.chance(0.5) ? [...removed, ...pruneFurnitureVersions(applyChanges(scene, removed))] : removed
    }
    if (roll < 98) {
      const id = rng.pick(ids(scene, 'rooms'))
      return id ? removeEntity(scene, 'rooms', id) : null
    }
    // M5-1a 보고서 5.3의 과제: 층·경계선·설비의 추가·삭제
    if (roll < 100) {
      return addEntity(scene, 'fixtures', {
        levelId, name: '새 설비', kind: rng.pick(['toilet', 'washbasin', 'other'] as const)!, rotation: 0,
        position: { x: rng.int(500, 6000), y: rng.int(500, 6000), elevation: 0 }, size: { width: 600, depth: 500, height: 800 },
      }, origin)
    }
    if (roll < 102) {
      const id = rng.pick(ids(scene, 'fixtures'))
      return id ? removeEntity(scene, 'fixtures', id) : null
    }
    if (roll < 104) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      // 벽 한 끝에서 방 안쪽으로 그은 경계선. 다른 선에 닿지 않은 끝은 열린 끝으로 남는다.
      const x = w.start.x + rng.int(-800, 800)
      const y = w.start.y + rng.int(-800, 800)
      if (x === w.start.x && y === w.start.y) return null
      return addEntity(scene, 'dividers', { levelId, start: { ...w.start }, end: { x, y } }, origin)
    }
    if (roll < 106) {
      const id = rng.pick(Object.values(scene.dividers).filter((d) => d.levelId === levelId).map((d) => d.id).sort())
      if (!id) return null
      return rng.chance(0.5) ? removeEntity(scene, 'dividers', id) : moveLine(scene, 'dividers', id, { x: rng.int(-150, 150), y: rng.int(-150, 150) })
    }
    if (roll < 108) {
      const level = addEntity(scene, 'levels', { name: `${levels.length + 1}층`, elevation: 2600 * levels.length, ceilingHeight: 2300 })
      const levelPut = level[0]!
      if (levelPut.type !== 'put') return level
      const added = applyChanges(scene, level)
      const wall = addEntity(added, 'walls', {
        levelId: levelPut.entity.id, start: { x: 0, y: 0 }, end: { x: rng.int(2000, 5000), y: 0 }, thickness: 100,
      })
      return [...level, ...wall]
    }
    // 층 삭제. 첫 층은 집 거의 전부라 드물게만 지운다.
    const id = levels.length > 1 && rng.chance(0.9) ? rng.pick(levels.slice(1)) : rng.pick(levels)
    return id ? removeEntity(scene, 'levels', id) : null
  } catch (error) {
    if (error instanceof SceneError) return null
    throw error
  }
}

/** steps번 편집을 시도해 적용한 장면 */
export function editScene(scene: Scene, rng: Rng, steps: number, mix: EditMix = 'all'): Scene {
  let s = scene
  for (let i = 0; i < steps; i++) {
    const changes = randomEdit(s, rng, mix)
    if (changes && changes.length > 0) s = applyChanges(s, changes)
  }
  return s
}
