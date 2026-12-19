import { applyChanges, removeEntity, type Opening, type Placement, type Room, type Wall } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { emphasisItems, ghostItems, isEmphasisGhost } from '../src/highlight.ts'
import { buildLevelModel } from '../src/model.ts'
import { box, sceneOf, withEntity } from './scenes.ts'

const L = 'level-1'
const xs = (positions: number[]) => positions.filter((_, i) => i % 3 === 0).map((v) => Math.round(v * 1000))
const zs = (positions: number[]) => positions.filter((_, i) => i % 3 === 2).map((v) => Math.round(v * 1000))

describe('지금 장면의 강조', () => {
  const scene = withEntity(sceneOf(box), 'placements', {
    id: 'p', levelId: 'L', name: '탁자', position: { x: 1000, y: 1000, elevation: 0 }, rotation: 0,
    size: { width: 800, depth: 600, height: 700 }, item: { type: 'furniture', variantVersionId: '' },
  })
  const model = buildLevelModel(scene, 'L')

  it('요소의 그림을 그대로 골라 tone을 붙인다. 그림이 없는 종류와 없는 요소는 건너뛴다', () => {
    const found = emphasisItems(model, [
      { kind: 'placements', id: 'p', tone: 'added' },
      { kind: 'walls', id: 'w1', tone: 'changed' },
      { kind: 'levels', id: 'L', tone: 'changed' },
      { kind: 'furnitureVersions', id: 'x', tone: 'changed' },
      { kind: 'walls', id: 'no-such', tone: 'removed' },
    ])
    expect(found.map(({ item, tone }) => [item.key, tone])).toEqual([['placements:p', 'added'], ['walls:w1', 'changed']])
    // 장면의 그림 객체를 다시 쓴다(기하를 새로 만들지 않는다).
    expect(found[0]!.item).toBe(model.items.find((i) => i.key === 'placements:p'))
  })

  it('같은 요소를 두 번 주면 앞의 것만 쓴다', () => {
    const found = emphasisItems(model, [
      { kind: 'placements', id: 'p', tone: 'uncertain' },
      { kind: 'placements', id: 'p', tone: 'added' },
    ])
    expect(found.map((f) => f.tone)).toEqual(['uncertain'])
  })

  it('방은 바닥을 고르고 천장은 고르지 않는다', () => {
    const roomed = withEntity(scene, 'rooms', { id: 'r', levelId: 'L', name: '방', type: 'living', anchor: { x: 2000, y: 1500 } })
    const found = emphasisItems(buildLevelModel(roomed, 'L'), [{ kind: 'rooms', id: 'r', tone: 'changed' }])
    expect(found).toHaveLength(1)
    expect(found[0]!.item.look).toBe('surface')
  })
})

describe('유령', () => {
  const wall = homeScene.walls['wall-room3-right']!

  it('지운 배치는 장면에 없어도 그 자리에 그리고, 옮긴 배치는 옛 자리에 그린다', () => {
    const removed: Placement = {
      id: 'gone', levelId: L, name: '탁자', position: { x: 3900, y: 2200, elevation: 0 }, rotation: 0,
      size: { width: 1200, depth: 700, height: 750 }, item: { type: 'void' },
    }
    const fixture = homeScene.fixtures['fixture-toilet']!
    const found = ghostItems(homeScene, L, [
      { kind: 'placements', tone: 'removed', entity: removed },
      { kind: 'fixtures', tone: 'moved', entity: { ...fixture, position: { ...fixture.position, x: 4000 } } },
    ])
    expect(found.map((f) => f.tone)).toEqual(['removed', 'moved'])
    expect(found[0]!.item.pose).toEqual({ x: 3900, y: 2200, elevation: 0, rotation: 0 })
    // 설비는 층 바닥 기준 좌표로 그린다.
    const x = xs(found[1]!.item.opaque!.positions)
    expect((Math.min(...x) + Math.max(...x)) / 2).toBeCloseTo(4000, -1)
    expect(found.every((f) => f.item.ref === null)).toBe(true)
  })

  it('지운 벽과 그 문·창을 옛 자리에 그리고, 장면은 바꾸지 않는다', () => {
    const scene = applyChanges(homeScene, removeEntity(homeScene, 'walls', wall.id))
    const window = homeScene.openings['window-room3'] as Opening
    const before = JSON.stringify(scene)
    const found = ghostItems(scene, L, [
      { kind: 'walls', tone: 'removed', entity: wall as Wall },
      { kind: 'openings', tone: 'removed', entity: { ...window, position: { ...window.position, wallId: wall.id } } },
    ])
    expect(JSON.stringify(scene)).toBe(before)
    const ghostWall = found.find((f) => f.item.key === `ghost:walls:${wall.id}`)!
    expect(ghostWall.tone).toBe('removed')
    const x = xs(ghostWall.item.opaque!.positions)
    expect(Math.min(...x)).toBeGreaterThanOrEqual(7450 - 60)
    expect(Math.max(...x)).toBeLessThanOrEqual(7550 + 60)
    expect(found.some((f) => f.item.key.startsWith('ghost:openings:'))).toBe(true)
  })

  it('다른 층의 유령, 그림이 없는 종류는 그리지 않는다', () => {
    const found = ghostItems(homeScene, L, [
      { kind: 'placements', tone: 'removed', entity: {
        id: 'x', levelId: 'level-2', name: '', position: { x: 0, y: 0, elevation: 0 }, rotation: 0,
        size: { width: 500, depth: 500, height: 500 }, item: { type: 'void' },
      } },
      { kind: 'levels', tone: 'removed', entity: { id: 'level-2', name: '2층', elevation: 3000, ceilingHeight: 2300 } },
    ])
    expect(found).toEqual([])
  })

  it('지운 방은 그 영역의 바닥을, 영역이 없으면 기준점에 표지를 그린다', () => {
    const room = homeScene.rooms['room-3'] as Room
    const scene = applyChanges(homeScene, removeEntity(homeScene, 'rooms', room.id))
    const floor = ghostItems(scene, L, [{ kind: 'rooms', tone: 'removed', entity: room }])
    expect(floor).toHaveLength(1)
    expect(Math.min(...xs(floor[0]!.item.opaque!.positions))).toBeLessThan(5100)

    const outside: Room = { ...room, id: 'outside', anchor: { x: 20_000, y: 20_000 } }
    const marker = ghostItems(scene, L, [{ kind: 'rooms', tone: 'removed', entity: outside }])
    expect(marker.map((m) => m.item.key)).toEqual(['ghost:room-marker:outside'])
    expect(Math.min(...zs(marker[0]!.item.opaque!.positions))).toBe(19_800)
  })

  it('한 영역에 방이 여럿이면 바닥을 한 번만 그린다', () => {
    const living = homeScene.rooms['room-living'] as Room
    const scene = applyChanges(homeScene, removeEntity(homeScene, 'rooms', living.id))
    const found = ghostItems(scene, L, [
      { kind: 'rooms', tone: 'removed', entity: living },
      { kind: 'rooms', tone: 'moved', entity: { ...living, id: 'extra-room' } },
    ])
    expect(found.map((f) => [f.item.key, f.tone])).toEqual([[`ghost:floor:${living.id}`, 'removed']])
  })

  it('다른 사람이 끄는 자리(BodyGhost)와 구별한다', () => {
    expect(isEmphasisGhost({ kind: 'placements', id: 'a', position: { x: 0, y: 0 }, rotation: 0 })).toBe(false)
    expect(isEmphasisGhost({ kind: 'walls', tone: 'removed', entity: wall })).toBe(true)
  })
})
