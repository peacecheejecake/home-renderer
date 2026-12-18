import {
  applyChanges, furnitureVersionId, placeFurniture, type FurnitureVersion, type Part, type Scene,
} from '@home-renderer/scene-core'

const edge = (ratio: number, mm = 0) => ({ ratio, mm })
type Span = [ReturnType<typeof edge>, ReturnType<typeof edge>]
const span = (a: number, am: number, b: number, bm: number): Span => [edge(a, am), edge(b, bm)]
const ALL = span(0, 0, 1, 0)

function version(
  name: string, category: FurnitureVersion['category'], size: FurnitureVersion['size'], color: string, parts: Part[],
): FurnitureVersion {
  const content = {
    furnitureId: `demo-${name}`, name, category, options: [], size, color, parts,
    estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false,
  }
  return { id: furnitureVersionId(content), ...content }
}

/** 네 모서리에서 30mm 안쪽에 두께 50mm로 선 다리 */
const legs = (type: 'box' | 'cylinder', top: number): Part[] => [false, true].flatMap((right) => [false, true].map((front) => ({
  type,
  x: right ? span(1, -80, 1, -30) : span(0, 30, 0, 80),
  y: front ? span(1, -80, 1, -30) : span(0, 30, 0, 80),
  z: span(0, 0, 1, -top),
})))

/** 성능 측정과 화면 확인에 쓰는 부품 가구 몇 가지 */
export const demoVersions = [
  version('식탁', 'table', { width: 1400, depth: 800, height: 750 }, '#8a6a4a', [
    { type: 'box', x: ALL, y: ALL, z: span(1, -30, 1, 0), color: '#b08960', name: '상판' }, ...legs('cylinder', 30),
  ]),
  version('의자', 'chair', { width: 450, depth: 500, height: 850 }, '#5a6b7a', [
    { type: 'box', x: ALL, y: ALL, z: span(0, 420, 0, 450), name: '좌판' },
    { type: 'box', x: ALL, y: span(0, 0, 0, 40), z: span(0, 450, 1, 0), name: '등받이' },
    ...legs('box', 0).map((p) => ({ ...p, z: span(0, 0, 0, 420) })),
  ]),
  version('책장', 'bookshelf', { width: 1200, depth: 300, height: 1800 }, '#d9cdb8', [
    { type: 'box', x: span(0, 0, 0, 20), y: ALL, z: ALL },
    { type: 'box', x: span(1, -20, 1, 0), y: ALL, z: ALL },
    { type: 'box', x: ALL, y: span(0, 0, 0, 10), z: ALL, color: '#c4b69c' },
    {
      type: 'repeat', axis: 'x', count: 3,
      parts: [{ type: 'box', x: span(0, 20, 1, -20), y: ALL, z: span(0, 0, 0, 20) }, { type: 'box', x: span(0, 20, 1, -20), y: ALL, z: span(0.5, 0, 0.5, 20) }],
    },
  ]),
  version('소파', 'sofa', { width: 2000, depth: 900, height: 800 }, '#6f7f6a', [
    { type: 'box', x: ALL, y: span(0, 0, 0, 200), z: ALL, name: '등받이' },
    { type: 'box', x: span(0, 0, 0, 180), y: ALL, z: span(0, 0, 0, 600), name: '팔걸이' },
    { type: 'box', x: span(1, -180, 1, 0), y: ALL, z: span(0, 0, 0, 600), name: '팔걸이' },
    { type: 'repeat', axis: 'x', count: 3, parts: [{ type: 'box', x: span(0, 5, 1, -5), y: span(0, 200, 1, 0), z: span(0, 80, 0, 430) }] },
  ]),
]

/** 예시 집에 부품 가구 count개를 격자로 놓은 장면. 성능 측정용이다. */
export function furnish(scene: Scene, count: number): Scene {
  for (let i = 0; i < count; i++) {
    const v = demoVersions[i % demoVersions.length]!
    scene = applyChanges(scene, placeFurniture(scene, v, {
      levelId: 'level-1', id: `many-${i}`, name: v.name,
      position: { x: 700 + (i % 10) * 700, y: 900 + Math.floor(i / 10) * 1100, elevation: 0 }, rotation: (i * 37) % 360,
    }))
  }
  return scene
}
