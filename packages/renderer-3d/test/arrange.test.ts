import {
  DEFAULT_SNAP, applyChanges, attachToWall, bodyOutline, snapBody, stackedOn, unitVector, visibleWallFaces, type Scene,
} from '@home-renderer/scene-core'
import { describe, expect, it } from 'vitest'
import {
  dragLock, duplicateChanges, moveBody, moveChanges, placeAt, placeChanges, removeChanges, snapSettings, turnChanges,
  type ArrangeContext,
} from '../src/arrange.ts'
import { box, randomizer, sceneOf, tableVersion, withEntity } from './scenes.ts'

const ctx = (scene: Scene, snap = DEFAULT_SNAP, reach = 100): ArrangeContext => ({ scene, levelId: 'L', snap, reach })
const OFF = { ...DEFAULT_SNAP, enabled: false }

function withBox(scene: Scene, id: string, x: number, y: number, extra: { rotation?: number; elevation?: number; size?: { width: number; depth: number; height: number } } = {}) {
  return withEntity(scene, 'placements', {
    id, levelId: 'L', name: id, position: { x, y, elevation: extra.elevation ?? 0 }, rotation: extra.rotation ?? 0,
    size: extra.size ?? { width: 800, depth: 400, height: 700 }, item: { type: 'furniture', variantVersionId: 'x' },
  })
}

describe('옮기기', () => {
  // 아래 두 시험은 editor-2d의 edits.ts(moveBodyEdit, placeAt)가 가구에 snapBody를 부르는 인자를 그대로 옮긴 것이다.
  // 기능 모듈끼리 참조하지 않으므로 editor-2d를 직접 부르지 않는다. 고정하지 않은 축은 원래 값, 고정한 축은 끈 만큼,
  // wallCenters는 켜고 faces는 visibleWallFaces, 무시할 것은 자신과 위에 얹힌 것이다.
  it('평면도와 같은 계산이다: 끈 만큼 옮긴 자리를 scene-core snapBody로 맞춘 결과와 같다', () => {
    const random = randomizer(7)
    for (let i = 0; i < 200; i++) {
      const scene = withBox(withBox(sceneOf(box), 'a', random(600, 3400), random(400, 2600), { rotation: random(0, 3) * 37 }), 'b', 2000, 1500)
      const body = scene.placements.a!
      const from = { x: random(0, 4000), y: random(0, 3000) }
      const to = { x: from.x + random(-1500, 1500), y: from.y + random(-1500, 1500) }
      const lock = (['x', 'y', null] as const)[random(0, 2)]!
      const reach = random(20, 200)
      const result = moveBody(ctx(scene, DEFAULT_SNAP, reach), 'a', from, to, lock)!
      const wanted = {
        ...body.position,
        x: lock === 'y' ? body.position.x : body.position.x + to.x - from.x,
        y: lock === 'x' ? body.position.y : body.position.y + to.y - from.y,
      }
      const expected = snapBody(scene, 'L', { ...body, position: wanted }, {
        snap: DEFAULT_SNAP, reach, ignore: ['a', ...stackedOn(scene, 'a')], fixed: null, lock, wallCenters: true,
        faces: visibleWallFaces(scene, 'L'),
      })
      expect(result.position).toEqual({ ...expected.position })
      expect(result.guides).toEqual(expected.guides)
    }
  })

  it('맞춤을 끄면 끈 만큼만 옮기고, 방향을 고정하면 다른 축은 1mm도 바뀌지 않는다(37도로 놓인 가구 포함)', () => {
    const scene = withBox(sceneOf(box), 'a', 1234, 987, { rotation: 37 })
    const free = moveBody(ctx(scene, OFF), 'a', { x: 100, y: 100 }, { x: 433, y: -50 })!
    expect(free.position).toEqual({ x: 1567, y: 837, elevation: 0 })
    const random = randomizer(3)
    for (let i = 0; i < 100; i++) {
      const to = { x: random(-2000, 2000), y: random(-2000, 2000) }
      const x = moveBody(ctx(scene), 'a', { x: 0, y: 0 }, to, 'x')!
      const y = moveBody(ctx(scene), 'a', { x: 0, y: 0 }, to, 'y')!
      expect(x.position.y).toBe(987)
      expect(y.position.x).toBe(1234)
    }
  })

  it('고정한 방향 안에서 벽면에 닿는다', () => {
    const scene = withBox(sceneOf(box), 'a', 2000, 1513)
    const near = moveBody(ctx(scene, DEFAULT_SNAP, 200), 'a', { x: 0, y: 0 }, { x: 1480, y: 300 }, 'x')!
    expect(near.position.y).toBe(1513)
    // 오른쪽 벽의 안쪽 면(x = 3950)에 오른쪽 면이 닿는다.
    const right = Math.max(...bodyOutline({ ...scene.placements.a!, position: near.position }).map((p) => p.x))
    expect(right).toBeCloseTo(3950, 6)
  })

  it('포인터 좌표가 정수가 아니어도 결과와 변경은 mm 정수이고, 고정한 축의 다른 값은 그대로다', () => {
    const random = randomizer(11)
    const scene = withBox(withBox(sceneOf(box), 'a', 1700, 1300, { rotation: 37 }), 'b', 2600, 2100)
    for (const snap of [DEFAULT_SNAP, OFF]) {
      for (let i = 0; i < 300; i++) {
        const fraction = () => random(0, 1_000_000) / 997
        const from = { x: 1000 + fraction(), y: 1000 + fraction() }
        const to = { x: from.x + random(-900, 900) + fraction() / 1000, y: from.y + random(-900, 900) + fraction() / 1000 }
        const lock = (['x', 'y', null] as const)[i % 3]!
        const result = moveBody(ctx(scene, snap, random(20, 200)), 'a', from, to, lock)!
        expect(Number.isInteger(result.position.x) && Number.isInteger(result.position.y)).toBe(true)
        if (lock === 'x') expect(result.position.y).toBe(1300)
        if (lock === 'y') expect(result.position.x).toBe(1700)
        // 명령이 거절하지 않고 그대로 적용된다.
        const after = applyChanges(scene, moveChanges(scene, 'a', result.position))
        expect(after.placements.a!.position).toEqual(result.position)
      }
      const placed = placeAt(ctx(scene, snap), { type: 'void', size: { width: 500, depth: 500, height: 500 } }, { x: 2222.2222, y: 1111.1111 }, 333.3)
      expect([placed.position.x, placed.position.y, placed.position.elevation].every(Number.isInteger)).toBe(true)
    }
  })

  it('Shift는 많이 움직인 쪽으로 고정하고, 버튼으로 고른 축이 먼저다', () => {
    expect(dragLock(null, false, { x: 0, y: 0 }, { x: 10, y: 50 })).toBeNull()
    expect(dragLock(null, true, { x: 0, y: 0 }, { x: 10, y: 50 })).toBe('y')
    expect(dragLock(null, true, { x: 0, y: 0 }, { x: -60, y: 50 })).toBe('x')
    expect(dragLock('x', true, { x: 0, y: 0 }, { x: 10, y: 50 })).toBe('x')
  })

  it('벽걸이 가구는 바닥에서의 높이를 유지한다', () => {
    const scene = withBox(sceneOf(box), 'a', 2000, 230, { elevation: 1400 })
    for (const snap of [DEFAULT_SNAP, OFF]) {
      const result = moveBody(ctx(scene, snap), 'a', { x: 0, y: 0 }, { x: 517, y: 233 })!
      expect(result.position.elevation).toBe(1400)
      const after = applyChanges(scene, moveChanges(scene, 'a', result.position))
      expect(after.placements.a!.position.elevation).toBe(1400)
    }
  })

  it('위에 얹힌 것은 함께 움직이고 맞춤 대상에서 빠진다', () => {
    let scene = withBox(sceneOf(box), 'table', 2000, 1500, { size: { width: 1200, depth: 800, height: 700 } })
    scene = withBox(scene, 'vase', 2300, 1500, { elevation: 700, size: { width: 200, depth: 200, height: 300 } })
    const result = moveBody(ctx(scene, OFF), 'table', { x: 0, y: 0 }, { x: -500, y: 200 })!
    expect(result.bodies.map((b) => b.id)).toEqual(['table', 'vase'])
    expect(result.bodies[1]!.position).toEqual({ x: 1800, y: 1700, elevation: 700 })
    expect(result.bodies[1]!.size).toEqual({ width: 200, depth: 200, height: 300 })
    const after = applyChanges(scene, moveChanges(scene, 'table', result.position))
    expect(after.placements.vase!.position).toEqual({ x: 1800, y: 1700, elevation: 700 })
    // 얹힌 꽃병의 선에는 맞추지 않는다: 맞춤을 켜도 꽃병이 없을 때와 같다.
    const alone = withBox(sceneOf(box), 'table', 2000, 1500, { size: { width: 1200, depth: 800, height: 700 } })
    expect(moveBody(ctx(scene), 'table', { x: 0, y: 0 }, { x: -511, y: 207 })!.position)
      .toEqual(moveBody(ctx(alone), 'table', { x: 0, y: 0 }, { x: -511, y: 207 })!.position)
  })

  it('끄는 동안 가구가 지워졌거나 다른 층이면 null이고, 제자리면 변경이 없다', () => {
    const scene = withBox(sceneOf(box), 'a', 2000, 1500)
    expect(moveBody(ctx(scene), 'gone', { x: 0, y: 0 }, { x: 10, y: 10 })).toBeNull()
    expect(moveBody({ ...ctx(scene), levelId: 'other' }, 'a', { x: 0, y: 0 }, { x: 10, y: 10 })).toBeNull()
    const still = moveBody(ctx(scene, OFF), 'a', { x: 5, y: 5 }, { x: 5, y: 5 })!
    expect(still.moved).toBe(false)
    expect(moveChanges(scene, 'a', still.position)).toEqual([])
    expect(moveChanges(scene, 'gone', still.position)).toEqual([])
  })
})

describe('놓기', () => {
  const table = tableVersion()

  it('평면도와 같은 계산이다: 벽 가까이(맞춤 거리의 두 배)면 벽에 붙이고, 그 벽에서 떨어지지 않게 맞춘다', () => {
    const random = randomizer(9)
    const scene = withBox(sceneOf(box), 'b', 2000, 1500)
    for (let i = 0; i < 200; i++) {
      const raw = { x: random(-200, 4200) + 0.37, y: random(-200, 3200) + 0.61 }
      const reach = random(20, 300)
      const snap = i % 4 === 0 ? { ...DEFAULT_SNAP, line: false } : DEFAULT_SNAP
      const wall = snap.line ? attachToWall(scene, 'L', raw, table.size, reach * 2) : null
      const rotation = wall ? wall.rotation : 0
      const expected = snapBody(scene, 'L', { position: { ...(wall?.position ?? raw), elevation: 0 }, rotation, size: table.size }, {
        snap, reach, ignore: [], fixed: wall && unitVector(rotation + 270), lock: null, wallCenters: true,
        faces: visibleWallFaces(scene, 'L'),
      })
      const at = placeAt(ctx(scene, snap, reach), { type: 'furniture', version: table }, raw)
      expect(at.position).toEqual({ x: expected.position.x, y: expected.position.y, elevation: 0 })
      expect(at.rotation).toBeCloseTo(rotation, 3)
      expect(at.guides).toEqual(expected.guides)
    }
  })

  it('벽 가까이에서는 뒷면을 벽에 붙이고 앞면이 방을 본다', () => {
    const scene = sceneOf(box)
    // 아래쪽 벽(y = 3000) 가까이
    const at = placeAt(ctx(scene), { type: 'furniture', version: table }, { x: 2000, y: 2800 })
    expect(at.rotation).toBe(180)
    expect(at.position.y).toBe(3000 - 50 - 400)
    expect(at.position.elevation).toBe(0)
    // 왼쪽 벽(x = 0) 가까이
    const left = placeAt(ctx(scene), { type: 'furniture', version: table }, { x: 160, y: 1500 })
    const outline = bodyOutline({ position: { ...left.position }, rotation: left.rotation, size: table.size })
    const back = [outline[0]!, outline[1]!]
    for (const p of back) expect(Math.abs(p.x - 50)).toBeLessThanOrEqual(1)
  })

  it('벽에서 멀면 가리킨 점을 중심으로 놓고, 맞춤을 끄면 그대로다. 높이를 받는다', () => {
    const scene = sceneOf(box)
    const at = placeAt(ctx(scene, OFF), { type: 'void', size: { width: 500, depth: 500, height: 500 } }, { x: 1987.4, y: 1503.2 }, 1200)
    expect(at).toMatchObject({ position: { x: 1987, y: 1503, elevation: 1200 }, rotation: 0 })
  })

  it('가구는 사본과 배치를 한 변경으로, 빈 공간은 배치만 넣는다', () => {
    const scene = sceneOf(box)
    const changes = placeChanges(scene, 'L', { type: 'furniture', version: table }, 'p1', { position: { x: 2000, y: 1500, elevation: 0 }, rotation: 0 })
    const after = applyChanges(scene, changes)
    expect(after.furnitureVersions[table.id]).toEqual(table)
    expect(after.placements.p1).toMatchObject({ name: '식탁', size: table.size, item: { type: 'furniture', variantVersionId: table.id } })
    const empty = applyChanges(scene, placeChanges(scene, 'L', { type: 'void', size: { width: 900, depth: 600, height: 2000 } }, 'v1', { position: { x: 1000, y: 1000, elevation: 0 }, rotation: 90 }))
    expect(empty.placements.v1).toMatchObject({ name: '빈 공간', rotation: 90, item: { type: 'void' } })
  })
})

describe('돌리기, 복제, 삭제', () => {
  it('돌리면 0 이상 360 미만이 되고 위에 얹힌 것도 함께 돈다', () => {
    let scene = withBox(sceneOf(box), 'table', 2000, 1500, { rotation: 300, size: { width: 1200, depth: 800, height: 700 } })
    scene = withBox(scene, 'vase', 2300, 1500, { elevation: 700, rotation: 300, size: { width: 200, depth: 200, height: 300 } })
    const after = applyChanges(scene, turnChanges(scene, 'table', 390))
    expect(after.placements.table!.rotation).toBe(30)
    expect(after.placements.vase!.rotation).toBe(30)
    expect(turnChanges(scene, 'table', 300)).toEqual([])
  })

  it('복제는 같은 사본으로 벽에 걸리지 않는 옆자리에 놓는다', () => {
    const scene = withBox(sceneOf(box), 'a', 3500, 1500)
    const after = applyChanges(scene, duplicateChanges(scene, 'a', 'b'))
    const [a, b] = [after.placements.a!, after.placements.b!]
    expect(b.item).toEqual(a.item)
    expect(b.size).toEqual(a.size)
    // 오른쪽은 벽에 걸리므로 왼쪽에 놓는다.
    expect(b.position).toEqual({ x: 2700, y: 1500, elevation: 0 })
    expect(Object.keys(after.furnitureVersions)).toEqual(Object.keys(scene.furnitureVersions))
  })

  it('삭제하면 배치가 없어지고, 없는 배치는 변경이 없다', () => {
    const scene = withBox(sceneOf(box), 'a', 2000, 1500)
    expect(applyChanges(scene, removeChanges(scene, 'a')).placements.a).toBeUndefined()
    expect(removeChanges(scene, 'gone')).toEqual([])
  })
})

describe('맞춤 설정', () => {
  it('빠진 값은 기본값이다', () => {
    expect(snapSettings(undefined)).toEqual({ ...DEFAULT_SNAP, distance: 10 })
    expect(snapSettings({ grid: false, distance: 20 })).toMatchObject({ grid: false, distance: 20, enabled: true })
  })
})
