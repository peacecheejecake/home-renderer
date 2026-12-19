import {
  SceneError, addEntity, applyChanges, boxVersion, moveCorner, moveLine, placeFurniture, pruneFurnitureVersions,
  removeEntity, replaceItem, splitWall, updateEntity, type Change, type EditOrigin, type FurnitureVersion, type Scene,
} from '../src/index.ts'

/** 재현할 수 있는 난수(mulberry32). 실패한 시드를 다시 돌리면 같은 순서로 같은 일이 일어난다. */
export function makeRng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T | undefined => (items.length === 0 ? undefined : items[Math.floor(next() * items.length)]),
  }
}
export type Rng = ReturnType<typeof makeRng>

/** 같은 크기면 같은 id가 나오므로, 두 장면이 같은 가구를 따로 놓아도 사본이 겹친다. */
export const VERSIONS: FurnitureVersion[] = [
  boxVersion({ width: 2000, depth: 900, height: 800 }, '소파'),
  boxVersion({ width: 1400, depth: 800, height: 750 }, '식탁'),
  boxVersion({ width: 600, depth: 400, height: 1800 }, '책장'),
]
const COLORS = ['#ffffff', '#ddeeff', '#ffeedd']
const NAMES = ['거실', '안방', '서재']

const ids = (scene: Scene, kind: 'walls' | 'rooms' | 'placements' | 'openings' | 'fixtures' | 'photos' | 'levels') =>
  Object.keys(scene[kind]).sort()

/**
 * 실제 편집 명령으로 무작위 편집 하나를 만든다(M5-1a 시제품의 편집과 같은 종류). 명령이 거절하면 null.
 * 벽 이동·나누기·삭제, 모서리 이동, 문 추가·삭제, 가구 놓기·이동·교체·삭제와 사본 정리, 방 이름·색·삭제,
 * 설비 이동, 부모 바꾸기, AI 출처의 값 고치기와 사용자의 확인(출처만 바뀜).
 */
export function randomEdit(scene: Scene, rng: Rng): Change[] | null {
  const levelId = ids(scene, 'levels')[0]
  if (!levelId) return null
  const walls = ids(scene, 'walls')
  const roll = rng.int(0, 99)
  const origin: EditOrigin = rng.chance(0.2) ? { source: 'ai', confidence: rng.pick([0.3, 0.9])! } : { source: 'user' }
  try {
    if (roll < 10) {
      const id = rng.pick(ids(scene, 'rooms'))
      if (!id) return null
      const patch = rng.chance(0.5) ? { name: rng.pick(NAMES)! }
        : rng.chance(0.5) ? { floorColor: rng.pick(COLORS)! } : { wallColor: rng.chance(0.3) ? undefined : rng.pick(COLORS)! }
      return updateEntity(scene, 'rooms', id, patch, origin)
    }
    if (roll < 22) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      const p = scene.placements[id]!
      const r = rng.int(0, 2)
      const patch = r === 0 ? { name: rng.pick(['소파', '큰 식탁'])! }
        : r === 1 ? { rotation: rng.pick([0, 90, 180])! }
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
    if (roll < 29) {
      // 부모 바꾸기: 문·창을 다른 벽으로, 사진을 다른 방으로
      if (rng.chance(0.6)) {
        const id = rng.pick(ids(scene, 'openings'))
        const w = scene.walls[rng.pick(walls)!]
        if (!id || !w) return null
        const position = { wallId: w.id, x: Math.round((w.start.x + w.end.x) / 2), y: Math.round((w.start.y + w.end.y) / 2) }
        return updateEntity(scene, 'openings', id, { position })
      }
      const id = rng.pick(ids(scene, 'photos'))
      const room = rng.pick(ids(scene, 'rooms'))
      return id && room ? updateEntity(scene, 'photos', id, { roomId: room }) : null
    }
    if (roll < 32) {
      // 사용자가 AI 값을 확인하는 편집: 값은 그대로 두고 출처만 사용자로 바뀐다.
      const id = rng.pick(ids(scene, 'openings'))
      if (!id) return null
      return updateEntity(scene, 'openings', id, { width: scene.openings[id]!.width + (rng.chance(0.5) ? 0 : 100) })
    }
    if (roll < 40) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const from = rng.chance(0.5) ? w.start : w.end
      return moveCorner(scene, w.levelId, from, { x: from.x + rng.int(-200, 200), y: from.y + rng.int(-200, 200) })
    }
    if (roll < 48) {
      const id = rng.pick(walls)
      return id ? moveLine(scene, 'walls', id, { x: rng.int(-150, 150), y: rng.int(-150, 150) }) : null
    }
    if (roll < 54) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const length = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)
      return length < 400 ? null : splitWall(scene, w.id, Math.round(length * rng.int(30, 70) / 100))
    }
    if (roll < 58) {
      const id = rng.pick(walls)
      return id ? removeEntity(scene, 'walls', id) : null
    }
    if (roll < 65) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const length = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)
      if (length < 1000) return null
      const t = rng.int(30, 70) / 100
      const position = {
        wallId: w.id, x: Math.round(w.start.x + (w.end.x - w.start.x) * t), y: Math.round(w.start.y + (w.end.y - w.start.y) * t),
      }
      return addEntity(scene, 'openings', { position, kind: 'door', width: 700, height: 2000, sillHeight: 0 }, origin)
    }
    if (roll < 69) {
      const id = rng.pick(ids(scene, 'openings'))
      return id ? removeEntity(scene, 'openings', id) : null
    }
    if (roll < 78) {
      const version = rng.pick(VERSIONS)!
      return placeFurniture(scene, scene.furnitureVersions[version.id] && rng.chance(0.3) ? version.id : version, {
        levelId, position: { x: rng.int(500, 6000), y: rng.int(500, 6000), elevation: 0 }, rotation: 0,
      })
    }
    if (roll < 85) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      return replaceItem(scene, id, rng.chance(0.85) ? { version: rng.pick(VERSIONS)! } : { void: { width: 500, depth: 500, height: 500 } })
    }
    if (roll < 93) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      const removed = removeEntity(scene, 'placements', id)
      return rng.chance(0.5) ? [...removed, ...pruneFurnitureVersions(applyChanges(scene, removed))] : removed
    }
    if (roll < 96) {
      const room = rng.pick(ids(scene, 'rooms'))
      return room ? addEntity(scene, 'photos', { roomId: room, imageId: `img-${rng.int(0, 1e6)}`, width: 400, height: 300 }) : null
    }
    const id = rng.pick(ids(scene, 'rooms'))
    return id ? removeEntity(scene, 'rooms', id) : null
  } catch (error) {
    if (error instanceof SceneError) return null
    throw error
  }
}

/** steps번 편집을 시도해 적용한 장면 */
export function editScene(scene: Scene, rng: Rng, steps: number): Scene {
  let s = scene
  for (let i = 0; i < steps; i++) {
    const changes = randomEdit(s, rng)
    if (changes && changes.length > 0) s = applyChanges(s, changes)
  }
  return s
}
