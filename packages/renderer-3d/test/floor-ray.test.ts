import { describe, expect, it } from 'vitest'
import { BOUNDS_MARGIN, floorHit, pixelsPerMm, type Ray3 } from '../src/floor-ray.ts'
import { buildLevelModel, draftItem, ghostItem } from '../src/model.ts'
import { box, sceneOf, tableVersion, withEntity } from './scenes.ts'

const bounds = { min: { x: 0, y: 0 }, max: { x: 4000, y: 3000 }, height: 2300 }
const ray = (origin: [number, number, number], direction: [number, number, number]): Ray3 => {
  const size = Math.hypot(...direction)
  return { origin: { x: origin[0], y: origin[1], z: origin[2] }, direction: { x: direction[0] / size, y: direction[1] / size, z: direction[2] / size } }
}

describe('바닥 가리키기', () => {
  it('내려다보는 시선은 수평 면과 만나는 평면 좌표(mm)를 준다', () => {
    const hit = floorHit(ray([1, 1.5, 1], [1, -1.5, 0.5]), 0, bounds)!
    expect(hit.point.x).toBeCloseTo(2000, 6)
    expect(hit.point.y).toBeCloseTo(1500, 6)
    // 높이 0.7m의 면이면 그만큼 일찍 만난다.
    const top = floorHit(ray([1, 1.5, 1], [1, -1.5, 0.5]), 0.7, bounds)!
    expect(top.point.x).toBeCloseTo(1000 + 800 / 1.5, 6)
  })

  it('수평에 가깝거나 위를 보거나 면 아래에서 내려다보면 null이라 끄는 쪽은 마지막 자리에 머문다', () => {
    expect(floorHit(ray([1, 1.5, 1], [1, 0.2, 0]), 0, null)).toBeNull()
    expect(floorHit(ray([1, 1.5, 1], [1, -0.01, 0]), 0, null)).toBeNull()
    expect(floorHit(ray([1, 1.5, 1], [1, 0, 0]), 0, null)).toBeNull()
    expect(floorHit(ray([1, -0.5, 1], [1, -1, 0]), 0, null)).toBeNull()
  })

  it('층 범위에서 멀리 벗어난 점은 믿지 않는다', () => {
    // 6도로 내려다보면 약 14m 앞이다.
    const far = ray([2, 1.5, 1.5], [1, -Math.tan((6 * Math.PI) / 180), 0])
    expect(floorHit(far, 0, null)).not.toBeNull()
    expect(floorHit(far, 0, bounds)).toBeNull()
    const edge = floorHit(ray([2, 1.5, 1.5], [(4000 + BOUNDS_MARGIN - 1 - 2000) / 1500, -1, 0]), 0, bounds)
    expect(edge).not.toBeNull()
  })

  it('배율은 깊이에 반비례한다', () => {
    const near = pixelsPerMm(2, 45, 700)
    expect(pixelsPerMm(4, 45, 700)).toBeCloseTo(near / 2, 9)
    // 2m 앞에서 세로로 보이는 길이는 2 × 2 × tan(22.5°)m이다.
    expect(near).toBeCloseTo(700 / (4000 * Math.tan(Math.PI / 8)), 9)
  })
})

describe('미리 보기 그림', () => {
  it('놓을 가구는 사본이 장면에 없어도 부품으로 그리고, 눌리지 않는다', () => {
    const scene = sceneOf(box)
    const table = tableVersion()
    const item = draftItem(scene, 'L', { type: 'furniture', version: table })
    expect(item.ref).toBeNull()
    expect(item.look).toBe('surface')
    expect(item.opaque!.positions.length).toBeGreaterThan(0)
    const empty = draftItem(scene, 'L', { type: 'void', size: { width: 500, depth: 500, height: 500 } })
    expect(empty.look).toBe('void')
  })

  it('밖에서 받은 임시 자리는 그 자리로 옮겨 그리고, 장면의 높이를 쓴다', () => {
    let scene = withEntity(sceneOf(box), 'placements', {
      id: 'p', levelId: 'L', name: '', position: { x: 1000, y: 1000, elevation: 300 }, rotation: 0,
      size: { width: 800, depth: 400, height: 700 }, item: { type: 'furniture', variantVersionId: 'x' },
    })
    const ghost = ghostItem(scene, 'L', { kind: 'placements', id: 'p', position: { x: 2500, y: 700 }, rotation: 90 })!
    expect(ghost.pose).toEqual({ x: 2500, y: 700, elevation: 300, rotation: 90 })
    expect(ghost.ref).toBeNull()
    // 원래 그림은 그대로다.
    const original = buildLevelModel(scene, 'L').items.find((i) => i.key === 'placements:p')!
    expect(original.pose).toMatchObject({ x: 1000, y: 1000 })
    expect(ghostItem(scene, 'L', { kind: 'placements', id: 'none', position: { x: 0, y: 0 }, rotation: 0 })).toBeNull()
    expect(ghostItem(scene, 'other', { kind: 'placements', id: 'p', position: { x: 0, y: 0 }, rotation: 0 })).toBeNull()
    scene = withEntity(scene, 'fixtures', {
      id: 'f', levelId: 'L', kind: 'toilet', name: '', position: { x: 500, y: 500, elevation: 0 }, rotation: 0,
      size: { width: 400, depth: 600, height: 800 },
    })
    const fixture = ghostItem(scene, 'L', { kind: 'fixtures', id: 'f', position: { x: 3000, y: 2000 }, rotation: 0, size: { width: 1000, depth: 600 } })!
    const xs = fixture.opaque!.positions.filter((_, i) => i % 3 === 0)
    expect(Math.min(...xs)).toBeCloseTo(2.5, 6)
    expect(Math.max(...xs)).toBeCloseTo(3.5, 6)
  })
})
