import { addEntity, applyChanges, emptyScene, type NewEntity, type Scene } from '@home-renderer/scene-core'

export type Line = [x1: number, y1: number, x2: number, y2: number]

export const box: Line[] = [[0, 0, 4000, 0], [4000, 0, 4000, 3000], [4000, 3000, 0, 3000], [0, 3000, 0, 0]]

/** 벽 w0, w1…이 있는 한 층짜리 장면 */
export function sceneOf(walls: Line[], extra: Partial<NewEntity<'walls'>> = {}): Scene {
  let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', {
    id: 'L', name: '', elevation: 0, ceilingHeight: 2300,
  }))
  walls.forEach(([x1, y1, x2, y2], i) => {
    scene = applyChanges(scene, addEntity(scene, 'walls', {
      id: `w${i}`, levelId: 'L', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 100, ...extra,
    }))
  })
  return scene
}

export const withEntity = <K extends Parameters<typeof addEntity>[1]>(scene: Scene, kind: K, entity: NewEntity<K>) =>
  applyChanges(scene, addEntity(scene, kind, entity))

/** 시드가 고정된 무작위 정수 */
export function randomizer(seed: number) {
  return (min: number, max: number) => {
    seed = (seed * 48271) % 2147483647
    return min + (seed % (max - min + 1))
  }
}
