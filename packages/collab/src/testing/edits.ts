import type { Rng } from './rng.ts'
import {
  SceneError, addEntity, boxVersion, moveCorner, moveLine, placeFurniture, removeEntity, replaceItem, splitLine,
  updateEntity, type Change, type EditOrigin, type FurnitureVersion, type Scene,
} from '@home-renderer/scene-core'

/** 여러 사람이 같은 가구를 놓도록 사본 후보를 몇 개로 둔다. 같은 크기면 같은 id가 나온다. */
export const VERSIONS: FurnitureVersion[] = [
  boxVersion({ width: 2000, depth: 900, height: 800 }, '소파'),
  boxVersion({ width: 1400, depth: 800, height: 750 }, '식탁'),
  boxVersion({ width: 1500, depth: 2000, height: 450 }, '침대'),
  boxVersion({ width: 600, depth: 400, height: 1800 }, '책장'),
]

const COLORS = ['#ffffff', '#ddeeff', '#ffeedd', '#e0e0e0']
const NAMES = ['거실', '안방', '서재', '작업실', '손님방']

export interface GeneratedEdit { label: string; changes: Change[]; ai: boolean }

const ids = (scene: Scene, kind: keyof Scene & string) => Object.keys(scene[kind as 'walls'])

/**
 * 지금 보이는 장면에서 실제 편집 명령으로 무작위 편집을 만든다. 명령이 거절하면 null.
 * ai가 true면 AI 출처로 만든다(사용자 값을 지켜야 한다).
 */
export function randomEdit(scene: Scene, rng: Rng, newId: () => string): GeneratedEdit | null {
  const ai = rng.chance(0.25)
  const origin: EditOrigin = ai ? { source: 'ai', confidence: 0.5 } : { source: 'user' }
  const levelId = Object.keys(scene.levels)[0]
  if (!levelId) return null
  const walls = ids(scene, 'walls')
  const roll = rng.int(0, 99)
  try {
    if (roll < 14) {
      const id = rng.pick(ids(scene, 'rooms'))
      if (!id) return null
      const patch = rng.chance(0.5) ? { name: rng.pick(NAMES)! } : { wallColor: rng.chance(0.2) ? undefined : rng.pick(COLORS)! }
      return { label: '방 고치기', changes: updateEntity(scene, 'rooms', id, patch, origin), ai }
    }
    if (roll < 26) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      const p = scene.placements[id]!
      const patch = rng.chance(0.5)
        ? { name: rng.pick(['소파', '내 소파', '큰 식탁', '침대'])! }
        : { position: { ...p.position, x: p.position.x + rng.int(-300, 300), y: p.position.y + rng.int(-300, 300) } }
      return { label: '가구 고치기', changes: updateEntity(scene, 'placements', id, patch, origin), ai }
    }
    if (ai) return null // 아래 편집은 사람만 한다(벽 이동은 AI에 허용 목록이 필요하다)
    if (roll < 38) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const from = rng.chance(0.5) ? w.start : w.end
      const to = { x: from.x + rng.int(-200, 200), y: from.y + rng.int(-200, 200) }
      return { label: '모서리 옮기기', changes: moveCorner(scene, levelId, from, to), ai }
    }
    if (roll < 46) {
      const id = rng.pick(walls)
      if (!id) return null
      return { label: '벽 옮기기', changes: moveLine(scene, 'walls', id, { x: rng.int(-150, 150), y: rng.int(-150, 150) }), ai }
    }
    if (roll < 54) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const length = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)
      if (length < 400) return null
      return { label: '벽 나누기', changes: splitLine(scene, 'walls', w.id, Math.round(length / 2), newId()), ai }
    }
    if (roll < 60) {
      const id = rng.pick(walls)
      if (!id) return null
      return { label: '벽 지우기', changes: removeEntity(scene, 'walls', id), ai }
    }
    if (roll < 68) {
      const w = scene.walls[rng.pick(walls)!]
      if (!w) return null
      const length = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)
      if (length < 1000) return null
      const t = rng.int(30, 70) / 100
      const x = Math.round(w.start.x + (w.end.x - w.start.x) * t)
      const y = Math.round(w.start.y + (w.end.y - w.start.y) * t)
      const door = { id: newId(), position: { wallId: w.id, x, y }, kind: 'door' as const, width: 700, height: 2000, sillHeight: 0 }
      return { label: '문 달기', changes: addEntity(scene, 'openings', door), ai }
    }
    if (roll < 74) {
      const id = rng.pick(ids(scene, 'openings'))
      if (!id) return null
      return { label: '문 지우기', changes: removeEntity(scene, 'openings', id), ai }
    }
    if (roll < 84) {
      const version = rng.pick(VERSIONS)!
      const existing = scene.furnitureVersions[version.id] ? version.id : version
      return {
        label: '가구 놓기',
        changes: placeFurniture(scene, rng.chance(0.3) && typeof existing === 'string' ? existing : version, {
          id: newId(), levelId, position: { x: rng.int(500, 6000), y: rng.int(500, 6000), elevation: 0 }, rotation: 0,
        }),
        ai,
      }
    }
    if (roll < 90) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      const replacement = rng.chance(0.85) ? { version: rng.pick(VERSIONS)! } : { void: { width: 500, depth: 500, height: 500 } }
      return { label: '가구 바꾸기', changes: replaceItem(scene, id, replacement), ai }
    }
    if (roll < 96) {
      const id = rng.pick(ids(scene, 'placements'))
      if (!id) return null
      return { label: '가구 지우기', changes: removeEntity(scene, 'placements', id), ai }
    }
    const id = rng.pick(ids(scene, 'rooms'))
    if (!id) return null
    return { label: '방 지우기', changes: removeEntity(scene, 'rooms', id), ai }
  } catch (error) {
    if (error instanceof SceneError) return null
    throw error
  }
}
