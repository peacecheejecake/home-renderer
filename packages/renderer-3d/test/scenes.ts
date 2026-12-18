import {
  addEntity, applyChanges, boxVersion, emptyScene, furnitureVersionId, type FurnitureVersion, type NewEntity, type Scene,
} from '@home-renderer/scene-core'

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

/** 가구 배치는 장면에 있는 사본을 가리켜야 하므로, 크기가 같은 상자 사본을 먼저 넣고 그것을 가리키게 한다. */
export function withEntity<K extends Parameters<typeof addEntity>[1]>(scene: Scene, kind: K, entity: NewEntity<K>): Scene {
  if (kind === 'placements') {
    const placement = entity as NewEntity<'placements'>
    if (placement.item.type === 'furniture') {
      const version = boxVersion(placement.size)
      scene = applyChanges(scene, addEntity(scene, 'furnitureVersions', version))
      entity = { ...placement, item: { type: 'furniture', variantVersionId: version.id } } as unknown as NewEntity<K>
    }
  }
  return applyChanges(scene, addEntity(scene, kind, entity))
}

/** 시드가 고정된 무작위 정수 */
export function randomizer(seed: number) {
  return (min: number, max: number) => {
    seed = (seed * 48271) % 2147483647
    return min + (seed % (max - min + 1))
  }
}

const edge = (ratio: number, mm = 0) => ({ ratio, mm })

/**
 * 상판 하나(빨강)와 다리 넷으로 된 식탁 사본. 다리는 왼쪽 앞만 원기둥이고 나머지는 상자이며, 색이 없어 사본의 색(초록)이다.
 * 다리는 모서리에서 30mm 안쪽에 50mm 두께라 크기가 바뀌어도 두께가 그대로다.
 */
export function tableVersion(size = { width: 1600, depth: 800, height: 750 }): FurnitureVersion {
  const leg = (type: 'box' | 'cylinder', right: boolean, front: boolean) => ({
    type,
    x: right ? [edge(1, -80), edge(1, -30)] : [edge(0, 30), edge(0, 80)],
    y: front ? [edge(1, -80), edge(1, -30)] : [edge(0, 30), edge(0, 80)],
    z: [edge(0), edge(1, -40)],
  }) as const
  const content = {
    furnitureId: 'table', name: '식탁', category: 'table' as const, options: [], size, color: '#00ff00',
    estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false,
    parts: [
      { type: 'box' as const, x: [edge(0), edge(1)], y: [edge(0), edge(1)], z: [edge(1, -40), edge(1)], color: '#ff0000', name: '상판' },
      leg('cylinder', false, true), leg('box', true, true), leg('box', false, false), leg('box', true, false),
    ] as FurnitureVersion['parts'],
  }
  return { id: furnitureVersionId(content), ...content }
}
