import { describe, expect, expectTypeOf, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  addEntity, applyChanges, computeTopology, containsPoint, detectRooms, distance, emptyScene,
  interiorPoint, invertChanges, levelTopology, moveCorner, moveLine, openingSpan, parseScene,
  removeEntity, roomRegions, signedArea, splitWall, updateEntity, validateScene, type Change,
  type EntityPatch, type Kind, type NewEntity, type Scene,
} from '../src/index.ts'

/** 독립 검토에서 나온 결함이 다시 생기지 않는지 확인한다. */

type XY = [number, number]
const pt = ([x, y]: XY) => ({ x, y })
const codes = (scene: Scene) => validateScene(scene).map((i) => i.code)
const run = (scene: Scene, changes: Change[]) => {
  const next = applyChanges(scene, changes)
  expect(applyChanges(next, invertChanges(scene, changes))).toEqual(scene)
  return next
}
class Builder {
  scene = emptyScene()
  constructor() {
    this.add('levels', { id: 'L', name: '', elevation: 0, ceilingHeight: 2300 })
  }
  add<K extends Kind>(kind: K, entity: NewEntity<K>) {
    this.scene = applyChanges(this.scene, addEntity(this.scene, kind, entity))
    return this
  }
  wall(id: string, a: XY, b: XY, thickness = 100) {
    return this.add('walls', { id, levelId: 'L', start: pt(a), end: pt(b), thickness })
  }
  room(id: string, at: XY) {
    return this.add('rooms', { id, levelId: 'L', name: id, type: 'other', anchor: pt(at) })
  }
  window(id: string, wallId: string, offset: number, sillHeight = 900) {
    const { start, end } = this.scene.walls[wallId]!
    const at = (offset + 250) / distance(start, end)
    const position = {
      wallId,
      x: Math.round(start.x + at * (end.x - start.x)),
      y: Math.round(start.y + at * (end.y - start.y)),
    }
    return this.add('openings', {
      id, position, kind: 'window', width: 500, height: 500, sillHeight,
    })
  }
  box(p: string, x: number, y: number, w: number, h: number) {
    return this.wall(`${p}t`, [x, y], [x + w, y]).wall(`${p}r`, [x + w, y], [x + w, y + h])
      .wall(`${p}b`, [x + w, y + h], [x, y + h]).wall(`${p}l`, [x, y + h], [x, y])
  }
}
const spanOf = (scene: Scene, id: string) => {
  const opening = scene.openings[id]!
  return openingSpan(scene.walls[opening.position.wallId]!, opening)
}
const plan = () => new Builder().box('a', 0, 0, 4000, 3000)
const ai = { source: 'ai', confidence: 0.9 } as const

describe('벽 이동', () => {
  it('방 안에 벽장을 닫아도 방 기준점이 다른 방으로 가지 않는다', () => {
    const { scene } = new Builder().box('a', 0, 0, 8000, 6000)
      .wall('m1', [5000, 0], [5000, 3000]).wall('m2', [5000, 3000], [8000, 3000])
      .wall('c1', [1000, 1000], [2000, 1000]).wall('c2', [2000, 1000], [2000, 2000])
      .wall('c3', [2000, 2000], [1000, 2000]).wall('c4', [1000, 2000], [1000, 1300])
      .room('big', [3000, 4500]).room('small', [6500, 1500])
    const next = run(scene, moveCorner(scene, 'L', pt([1000, 1300]), pt([1000, 1000])))
    expect(next.rooms).toEqual(scene.rooms)
    expect(codes(next)).toEqual([])
  })

  it('방이 둘로 나뉘면 기준점은 원래 자리에 남는다', () => {
    const { scene } = plan().wall('m', [1000, 0], [1000, 2500]).room('r', [500, 1500])
    const next = run(scene, moveCorner(scene, 'L', pt([1000, 2500]), pt([1000, 3000])))
    expect(levelTopology(next, 'L').faces).toHaveLength(2)
    expect(next.rooms).toEqual(scene.rooms)
  })

  it('실제 평면도의 어느 벽을 조금 옮겨도 구조가 유지된다', () => {
    const before = roomRegions(homeScene, 'level-1').regions
    for (const wall of Object.values(homeScene.walls)) {
      for (const d of [-20, 20]) {
        const horizontal = wall.start.y === wall.end.y
        const next = run(homeScene, moveLine(homeScene, 'walls', wall.id, horizontal ? { x: 0, y: d } : { x: d, y: 0 }))
        expect(codes(next), `${wall.id} ${d}`).toEqual([])
        for (const [id, face] of roomRegions(next, 'level-1').regions) {
          expect(new Set(face!.boundaryIds), `${wall.id} ${id}`).toEqual(new Set(before.get(id)!.boundaryIds))
        }
      }
    }
  })

  it('벽 중간에 닿은 벽과 경계선이 따라오고, 길이 방향으로는 미끄러지지 않는다', () => {
    const { scene } = plan().wall('m', [2000, 0], [2000, 3000])
      .add('dividers', { id: 'd', levelId: 'L', start: pt([1000, 0]), end: pt([1000, 3000]) })
    const up = run(scene, moveLine(scene, 'walls', 'at', { x: 0, y: -200 }))
    expect(up.walls.m!.start).toEqual(pt([2000, -200]))
    expect(up.dividers.d!.start).toEqual(pt([1000, -200]))
    const along = run(scene, moveLine(scene, 'walls', 'm', { x: 100, y: 70 }))
    expect(along.walls.m).toMatchObject({ start: pt([2100, 0]), end: pt([2100, 3000]) })
    const longer = run(scene, moveCorner(scene, 'L', pt([4000, 0]), pt([5000, 0])))
    expect(longer.walls.m).toEqual(scene.walls.m)
  })

  it('비스듬해진 벽에도 닿아 있던 벽이 붙어 있다', () => {
    const { scene } = plan().wall('m', [2000, 0], [2000, 3000])
    const next = run(scene, moveCorner(scene, 'L', pt([4000, 0]), pt([4000, -777])))
    expect(next.walls.m!.start.x).toBe(2000)
    expect(codes(next)).toEqual([])
    expect(levelTopology(next, 'L').faces).toHaveLength(2)
  })

  it('1mm 어긋난 모서리도 함께 움직인다', () => {
    const { scene } = new Builder().wall('t', [0, 0], [4000, 0]).wall('r', [4001, 0], [4001, 3000])
      .wall('b', [4001, 3000], [0, 3000]).wall('l', [0, 3000], [0, 0])
    expect(codes(scene)).toEqual([])
    expect(codes(run(scene, moveCorner(scene, 'L', pt([4000, 0]), pt([4500, 0]))))).toEqual([])
  })

  it('다른 층의 벽은 움직이지 않고 영역에도 섞이지 않는다', () => {
    const { scene } = plan().add('levels', { id: 'L2', name: '', elevation: 2500, ceilingHeight: 2300 })
      .add('walls', { id: 'up', levelId: 'L2', start: pt([0, 0]), end: pt([0, 3000]), thickness: 100 })
    const next = run(scene, moveCorner(scene, 'L', pt([0, 0]), pt([-100, 0])))
    expect(next.walls.up).toEqual(scene.walls.up)
    expect(levelTopology(scene, 'L').overlaps).toEqual([])
  })

  it('벽의 어느 쪽 끝을 옮겨도 창은 제자리에 있다', () => {
    const { scene } = plan().window('w', 'at', 2000)
    const worldX = (s: Scene) => spanOf(s, 'w').start.x
    expect(worldX(run(scene, moveCorner(scene, 'L', pt([0, 0]), pt([-500, 0]))))).toBe(2000)
    expect(worldX(run(scene, moveCorner(scene, 'L', pt([4000, 0]), pt([4500, 0]))))).toBe(2000)
    const cut = run(scene, moveCorner(scene, 'L', pt([0, 0]), pt([2300, 0])))
    expect(worldX(cut)).toBe(2000)
    expect(codes(cut)).toContain('OPENING_OUTSIDE_WALL')
  })

  it('넘겨준 좌표 객체를 나중에 바꿔도 장면은 그대로다', () => {
    const { scene } = plan()
    const to = pt([4500, 0])
    const next = applyChanges(scene, moveCorner(scene, 'L', pt([4000, 0]), to))
    to.x = 9
    expect(next.walls.at!.end.x).toBe(4500)
  })
})

describe('동시 편집', () => {
  /** 같은 장면에서 따로 만든 두 변경을 양쪽 순서로 합친다. */
  const merge = (a: Change[], b: Change[]) =>
    [[a, b], [b, a]].map((list) => list.reduce((s, c) => applyChanges(s, c), homeScene))

  it('서로 다른 필드를 고치면 값과 출처가 모두 남는다', () => {
    const a = updateEntity(homeScene, 'openings', 'door-bath', { width: 800 })
    const b = updateEntity(homeScene, 'openings', 'door-bath', { height: 2000 })
    const [ab, ba] = merge(a, b)
    expect(ab).toEqual(ba)
    expect(ab!.openings['door-bath']).toMatchObject({ width: 800, height: 2000 })
    expect(updateEntity(ab!, 'openings', 'door-bath', { width: 600, height: 1900 }, ai)).toEqual([])
    const undone = applyChanges(ab!, invertChanges(homeScene, a))
    expect(undone.openings['door-bath']!.width).toBe(665)
    expect(updateEntity(undone, 'openings', 'door-bath', { height: 1900 }, ai)).toEqual([])
  })

  it('벽 나누기와 창 이동이 겹쳐도 벽과 위치가 섞이지 않는다', () => {
    const split = splitWall(homeScene, 'wall-bottom', 3000, 'new')
    const drag = updateEntity(homeScene, 'openings', 'window-utility', {
      position: { wallId: 'wall-bottom', x: 1925, y: 6300 },
    })
    for (const s of merge(split, drag)) {
      const { wallId } = s.openings['window-utility']!.position
      expect([['new', 3630], ['wall-bottom', 1500]]).toContainEqual([wallId, spanOf(s, 'window-utility').start.x])
    }
  })
})

describe('출처', () => {
  it('사용자가 비운 값은 AI가 채우지 않는다', () => {
    const cleared = run(homeScene, updateEntity(homeScene, 'openings', 'door-bath', { swing: undefined }))
    expect(cleared.openings['door-bath']).not.toHaveProperty('swing')
    expect(updateEntity(cleared, 'openings', 'door-bath', { swing: { hinge: 'end', side: 'left' } }, ai)).toEqual([])
    const set = run(cleared, updateEntity(cleared, 'openings', 'door-bath', { swing: { hinge: 'end', side: 'left' } }))
    expect(set.openings['door-bath']!.provenance).not.toHaveProperty('swing')
  })

  it('사용자가 정한 적 없는 빈 값은 AI가 채울 수 있다', () => {
    const next = run(homeScene, updateEntity(homeScene, 'rooms', 'room-3', { floorColor: '#ffffff', name: '서재' }, ai))
    expect(next.rooms['room-3']).toMatchObject({ floorColor: '#ffffff', name: '방 3' })
  })

  it('벽을 나눈 위치는 사용자가 정한 값이 된다', () => {
    const next = run(homeScene, splitWall(homeScene, 'wall-left', 3000, 'new'))
    expect(next.walls['wall-left']!.provenance).not.toHaveProperty('end')
    expect(next.walls.new!.provenance).not.toHaveProperty('start')
    expect(next.walls.new!.provenance).toHaveProperty('end')
  })
})

describe('벽 나누기', () => {
  it('길이가 0인 벽을 만들지 않는다', () => {
    const { scene } = plan()
    for (const offset of [0, 0.4, 3999.7, 4000, Number.NaN]) {
      expect(() => splitWall(scene, 'at', offset)).toThrow('벽 끝')
    }
  })

  it('기울어진 벽을 나눠도 닿아 있던 벽이 떨어지지 않는다', () => {
    // 나눈 점을 반올림하면 닿는 점이 허용 오차를 넘는 실제 사례들
    const cases: { a: XY; b: XY; t: XY; offset: number }[] = [
      { a: [0, 312], b: [4768, 2542], t: [1729, 1120], offset: 740 },
      { a: [0, 850], b: [2956, 3283], t: [1601, 2167], offset: 2026 },
      { a: [0, 915], b: [4828, 2774], t: [2674, 1944], offset: 3469 },
    ]
    for (const { a, b, t, offset } of cases) {
      const { scene } = new Builder().wall('s', a, b).wall('t', t, [8000, 0]).wall('u', [8000, 0], a)
      expect(levelTopology(scene, 'L').faces).toHaveLength(1)
      const next = run(scene, splitWall(scene, 's', offset, 'n'))
      expect(levelTopology(next, 'L').faces).toHaveLength(1)
    }
  })
})

describe('안쪽 면적', () => {
  const seg = (id: string, a: XY, b: XY, thickness: number) => ({ id, start: pt(a), end: pt(b), thickness })

  it('두께가 다른 벽이 몇 mm 어긋나도 면적과 외곽이 튀지 않는다', () => {
    for (const j of [0, 1, 2, 3, 10, 50, -1, -2, -3, -10, -50]) {
      const [face] = computeTopology([
        seg('t1', [0, 0], [2000, j], 100), seg('t2', [2000, j], [4000, 0], 300),
        seg('r', [4000, 0], [4000, 3000], 100), seg('b', [4000, 3000], [0, 3000], 100),
        seg('l', [0, 3000], [0, 0], 100),
      ]).faces
      expect(Math.abs(face!.area - (11_115_000 - 2000 * j)), `${j}`).toBeLessThan(10_000)
      expect(face!.inner).toHaveLength(1)
      for (const p of face!.inner[0]!.outline) {
        expect(p.x).toBeGreaterThanOrEqual(0)
        expect(p.y).toBeGreaterThanOrEqual(-1)
        expect(p.x).toBeLessThanOrEqual(4000)
      }
    }
  })

  it('뾰족한 독립 벽 묶음의 외곽이 멀리 튀지 않는다', () => {
    const { scene } = plan().wall('n1', [1000, 1500], [2000, 1500]).wall('n2', [2000, 1500], [1000, 1540])
      .wall('n3', [1000, 1540], [1000, 1500])
    const outer = levelTopology(scene, 'L').faces.find((f) => f.holes.length === 1)!
    const [piece] = outer.inner
    expect(Math.max(...piece!.holes[0]!.map((p) => p.x))).toBeLessThan(2250)
    expect(Math.min(...piece!.holes[0]!.map((p) => p.x))).toBeGreaterThan(850)
  })

  it('벽 두께보다 좁은 공간은 0이다', () => {
    for (const size of [60, 99]) {
      const [face] = levelTopology(new Builder().box('a', 0, 0, size, size).scene, 'L').faces
      expect(face).toMatchObject({ area: 0, inner: [] })
    }
  })

  it('겹친 벽은 두꺼운 쪽을 기준으로 한다', () => {
    for (const ids of [['x', 'at'], ['at', 'x']]) {
      const { scene } = plan().wall('x', [0, 0], [4000, 0], 300)
      const walls = Object.fromEntries([...ids, 'ar', 'ab', 'al'].map((id) => [id, scene.walls[id]!]))
      expect(levelTopology({ ...scene, walls }, 'L').faces[0]!.area).toBeCloseTo(3900 * 2800)
    }
  })
})

describe('유효성 검사와 방 찾기', () => {
  it('겹친 창, 겹친 벽, 길이가 0인 벽을 알려준다', () => {
    expect(codes(plan().window('a', 'at', 500).window('b', 'at', 900).scene)).toEqual(['OPENINGS_OVERLAP'])
    expect(codes(plan().window('a', 'at', 500).window('b', 'at', 900, 1500).scene)).toEqual([])
    expect(codes(plan().wall('x', [1000, 0], [2000, 0]).scene)).toEqual(['OVERLAPPING_LINES'])
    const { scene } = plan()
    const zero = applyChanges(scene, [{ type: 'patch', kind: 'walls', id: 'at', set: { end: pt([0, 0]) }, unset: [] }])
    expect(codes(zero)).toContain('ZERO_LENGTH')
  })

  it('새 방 이름이 기존 이름과 겹치지 않는다', () => {
    const { scene } = plan().wall('m', [2000, 0], [2000, 3000])
    const two = applyChanges(scene, detectRooms(scene, 'L'))
    const first = Object.values(two.rooms).find((r) => r.name === '방 1')!
    const one = applyChanges(two, removeEntity(two, 'rooms', first.id))
    const again = applyChanges(one, detectRooms(one, 'L'))
    expect(Object.values(again.rooms).map((r) => r.name).sort()).toEqual(['방 1', '방 2'])
  })

  it('종류가 달라도 같은 id를 두 번 쓸 수 없다', () => {
    expect(() => plan().room('at', [1, 1])).toThrow('이미')
    const { scene } = plan()
    const dup = { ...scene, dividers: { at: { id: 'at', levelId: 'L', start: pt([0, 0]), end: pt([1, 1]) } } }
    expect(() => parseScene(dup)).toThrow('여러 요소')
  })
})

describe('AI 변경의 적용', () => {
  const byUser = updateEntity(homeScene, 'openings', 'door-bath', { width: 800 })
  const byAi = updateEntity(homeScene, 'openings', 'door-bath', { width: 700, height: 2050 }, ai)

  it('같은 장면에서 만든 AI 변경이 나중에 적용돼도 사용자 값은 남고 나머지만 바뀐다', () => {
    for (const source of ['ai', 'document'] as const) {
      const late = updateEntity(homeScene, 'openings', 'door-bath', { width: 700, height: 2050 }, { source })
      const sent = JSON.parse(JSON.stringify(late)) as Change[]
      const next = run(applyChanges(homeScene, byUser), sent)
      const door = next.openings['door-bath']!
      expect(door).toMatchObject({ width: 800, height: 2050, provenance: { height: { source } } })
      expect(door.provenance).not.toHaveProperty('width')
    }
  })

  it('사용자가 비운 값은 나중에 적용된 AI 변경이 채우지 않는다', () => {
    const clear = updateEntity(homeScene, 'rooms', 'room-3', { floorColor: undefined })
    const cleared = applyChanges(homeScene, clear)
    const fill = updateEntity(homeScene, 'rooms', 'room-3', { floorColor: '#ffffff' }, ai)
    expect(run(cleared, fill)).toEqual(cleared)
    expect(invertChanges(cleared, fill)).toEqual([])
    const erase = updateEntity(homeScene, 'openings', 'door-bath', { width: 700, swing: undefined }, ai)
    const swung = applyChanges(homeScene, updateEntity(homeScene, 'openings', 'door-bath', {
      swing: { hinge: 'end', side: 'left' },
    }))
    expect(applyChanges(swung, erase).openings['door-bath']).toMatchObject({ width: 700, swing: { hinge: 'end' } })
  })

  it('AI가 채운 값을 비우는 변경도 그 사이 사용자가 정한 값은 지우지 않는다', () => {
    const filled = applyChanges(homeScene, updateEntity(homeScene, 'rooms', 'room-3', { floorColor: '#ffffff' }, ai))
    const erase = updateEntity(filled, 'rooms', 'room-3', { floorColor: undefined }, ai)
    const choose = updateEntity(filled, 'rooms', 'room-3', { floorColor: '#123456' })
    expect(applyChanges(filled, erase).rooms['room-3']).not.toHaveProperty('floorColor')
    for (const list of [[choose, erase], [erase, choose]]) {
      const room = list.reduce(applyChanges, filled).rooms['room-3']!
      expect(room.floorColor).toBe('#123456')
      expect(room).not.toHaveProperty('provenance')
    }
  })

  it('되돌리면 이전 AI 값과 출처가 돌아온다', () => {
    const users = applyChanges(homeScene, byUser)
    expect(applyChanges(users, invertChanges(homeScene, byUser))).toEqual(homeScene)
    const twice = [...byAi, ...updateEntity(applyChanges(homeScene, byAi), 'openings', 'door-bath', { width: 710 }, ai)]
    run(homeScene, twice)
  })
})

describe('문·창의 위치', () => {
  it('벽 늘이기와 벽 이동이 겹쳐도 창은 제자리에 있다', () => {
    const { scene } = plan().window('w', 'at', 2000)
    const stretch = moveCorner(scene, 'L', pt([0, 0]), pt([-500, 0]))
    const up = moveLine(scene, 'walls', 'at', { x: 0, y: -200 })
    expect(spanOf([stretch, up].reduce(applyChanges, scene), 'w').start.x).toBe(2000)
    // 반대 순서에서는 한쪽 끝만 올라가 벽이 조금 기울므로 그만큼만 달라진다.
    expect(Math.abs(spanOf([up, stretch].reduce(applyChanges, scene), 'w').start.x - 2000)).toBeLessThan(10)
    expect([...stretch, ...up].filter((c) => c.kind === 'openings')).toEqual([])
  })

  it('벽 전체가 길이 방향으로 움직이면 창도 함께 움직인다', () => {
    const free = new Builder().wall('f', [0, 0], [3000, 0]).window('w', 'f', 1000).scene
    const next = run(free, moveLine(free, 'walls', 'f', { x: 300, y: 40 }))
    expect(spanOf(next, 'w')).toMatchObject({ offset: 1000, start: pt([1300, 40]) })
    expect(next.openings.w!.position).toEqual({ wallId: 'f', x: 1550, y: 40 })
    const back = run(next, moveLine(next, 'walls', 'f', { x: -700, y: 0 }))
    expect(spanOf(back, 'w').offset).toBe(1000)
  })

  it('양 끝이 서로 다르게 미끄러지면 덜 움직인 쪽만큼 따라간다', () => {
    // 양옆 벽이 같은 쪽으로 다르게 기울어 있다.
    const { scene } = new Builder().wall('l', [0, 0], [1000, 4000]).wall('r', [4000, 0], [6000, 4000])
      .wall('m', [250, 1000], [4500, 1000]).window('w', 'm', 1000)
    const next = run(scene, moveLine(scene, 'walls', 'm', { x: 0, y: 1000 }))
    expect(next.walls.m).toMatchObject({ start: pt([500, 2000]), end: pt([5000, 2000]) })
    expect(spanOf(next, 'w').offset).toBe(1000)
  })

  it('양 끝이 반대로 미끄러지면 창을 고치지 않는다', () => {
    const { scene } = new Builder().wall('l', [0, 0], [1000, 4000]).wall('r', [6000, 0], [5000, 4000])
      .wall('m', [250, 1000], [5750, 1000]).window('w', 'm', 1000)
    const next = run(scene, moveLine(scene, 'walls', 'm', { x: 0, y: 1000 }))
    expect(next.walls.m).toMatchObject({ start: pt([500, 2000]), end: pt([5500, 2000]) })
    expect(next.openings).toEqual(scene.openings)
  })

  it('옆으로 멀리 옮긴 벽을 기울여도 창이 튀지 않는다', () => {
    const { scene } = plan().window('w', 'at', 1000)
    const far = run(scene, moveLine(scene, 'walls', 'at', { x: 0, y: -3000 }))
    expect(moveCorner(far, 'L', pt([4000, -3000]), pt([4500, -3000])).some((c) => c.kind === 'openings')).toBe(false)
    const tilt = (s: Scene, y: number) => run(s, moveCorner(s, 'L', pt([4000, y]), pt([4000, y - 1000])))
    expect(spanOf(tilt(far, -3000), 'w').offset).toBeCloseTo(spanOf(tilt(scene, 0), 'w').offset)
  })

  it('폭이 홀수여도 원래 구간을 정확히 나타낸다', () => {
    const offsets = Object.fromEntries(Object.keys(homeScene.openings).map((id) => [id, spanOf(homeScene, id).offset]))
    expect(offsets).toEqual({
      'window-living': 590, 'window-bedroom': 820, 'window-utility': 3630, 'window-room3': 470,
      'door-entrance': 1105, 'door-bedroom': 2705, 'door-bath': 3560, 'door-room3': 90, 'door-hall': 975,
    })
    expect(spanOf(homeScene, 'door-bath')).toMatchObject({
      width: 665, start: pt([3560, 3100]), end: pt([4225, 3100]),
    })
  })

  it('기울어진 벽을 창 끝에서 나눠도 오류가 없다', () => {
    const { scene } = new Builder().wall('s', [0, 0], [3000, 4000]).window('a', 's', 1000).window('b', 's', 1500)
    expect(codes(scene)).not.toContain('OPENINGS_OVERLAP')
    const next = run(scene, splitWall(scene, 's', 1500, 'n'))
    expect([next.openings.a!.position.wallId, next.openings.b!.position.wallId]).toEqual(['s', 'n'])
    expect(codes(next)).not.toContain('OPENING_OUTSIDE_WALL')

    // 좌표를 반올림해 창 끝이 나눌 위치를 0.35mm 넘는 경우
    const rounded = new Builder().wall('s', [0, 0], [3971, 2553]).add('openings', {
      id: 'w', position: { wallId: 's', x: 631, y: 406 }, kind: 'window', width: 500, height: 500, sillHeight: 0,
    }).scene
    expect(run(rounded, splitWall(rounded, 's', 1000, 'n')).openings).toEqual(rounded.openings)
  })
})

describe('선의 기하 수정', () => {
  it('updateEntity로는 벽과 경계선의 끝점을 바꿀 수 없다', () => {
    expectTypeOf<keyof EntityPatch<'walls'>>().toEqualTypeOf<'levelId' | 'thickness' | 'height'>()
    expectTypeOf<keyof EntityPatch<'dividers'>>().toEqualTypeOf<'levelId'>()
    for (const [kind, id] of [['walls', 'wall-top'], ['dividers', 'divider-living-kitchen']] as const) {
      for (const field of ['start', 'end', 'id', 'provenance', 'provenance.start']) {
        const patch = { [field]: pt([1, 1]) } as EntityPatch<typeof kind>
        expect(() => updateEntity(homeScene, kind, id, patch), field).toThrow('바꿀 수 없는')
        expect(() => updateEntity(homeScene, kind, id, patch, ai), field).toThrow('바꿀 수 없는')
      }
    }
  })

  it('경계선을 옮기면 벽을 따라 미끄러지고 방도 유지된다', () => {
    const next = run(homeScene, moveLine(homeScene, 'dividers', 'divider-living-kitchen', { x: 300, y: 50 }))
    expect(next.dividers['divider-living-kitchen']).toMatchObject({ start: pt([2920, 0]), end: pt([2920, 3100]) })
    expect(next.walls).toEqual(homeScene.walls)
    expect(codes(next)).toEqual([])
  })

  it('벽 모서리에 닿은 경계선을 옮겨도 벽은 그대로다', () => {
    const { scene } = new Builder().box('a', 0, 0, 4000, 3000).box('c', 4000, 1000, 2000, 2000)
      .wall('t1', [0, 5000], [2000, 5000]).wall('t2', [2000, 5000], [4000, 5000])
      .add('dividers', { id: 'd', levelId: 'L', start: pt([2000, 3000]), end: pt([2000, 5000]) })
    const next = run(scene, moveLine(scene, 'dividers', 'd', { x: 500, y: 0 }))
    expect(next.walls).toEqual(scene.walls)
    expect(next.dividers.d).toMatchObject({ start: pt([2500, 3000]), end: pt([2500, 5000]) })
  })

  it('기울어진 벽의 모서리에 닿은 경계선도 벽을 따라 미끄러진다', () => {
    const { scene } = new Builder().wall('t1', [0, 0], [2000, 0]).wall('t2', [2000, 0], [4000, 1000])
      .wall('b', [0, 3000], [4000, 3000])
      .add('dividers', { id: 'd', levelId: 'L', start: pt([2000, 0]), end: pt([2000, 3000]) })
    const next = run(scene, moveLine(scene, 'dividers', 'd', { x: 500, y: 0 }))
    expect(next.walls).toEqual(scene.walls)
    expect(next.dividers.d).toMatchObject({ start: pt([2500, 250]), end: pt([2500, 3000]) })
  })

  it('이동 뒤 영역 둘이 똑같이 닮았으면 원래 자리의 영역을 따라간다', () => {
    const base = new Builder().box('a', 0, 0, 4000, 4000).wall('w4', [0, 3500], [0, 500])
      .wall('w5', [500, 2500], [3500, 2500]).wall('w6', [3000, 1000], [4000, 1000])
      .wall('w7', [3000, 3500], [3000, 1000]).wall('w8', [0, 2500], [1500, 2500]).scene
    const scene = applyChanges(base, detectRooms(base, 'L'))
    const next = run(scene, moveLine(scene, 'walls', 'w4', { x: 500, y: 500 }))
    expect(next.rooms).toEqual(scene.rooms)
  })

  it('닿아 있던 벽이 짧아져 닿을 곳이 없으면 가장 가까운 끝에 붙는다', () => {
    // 가로 벽이 x=1000까지 줄어들면 x=2000에 있던 세로 벽은 만날 점이 없다.
    const { scene } = new Builder().wall('h', [0, 0], [4000, 0]).wall('v', [2000, 0], [2000, 3000])
    const next = run(scene, moveCorner(scene, 'L', pt([4000, 0]), pt([1000, 0])))
    expect(next.walls.v).toMatchObject({ start: pt([1000, 0]), end: pt([2000, 3000]) })
  })

  it('닿은 벽의 끝을 지나치면 떨어지고 알려준다', () => {
    const { scene } = plan().wall('m', [2000, 0], [2000, 3000])
    const next = run(scene, moveLine(scene, 'walls', 'm', { x: 5000, y: 0 }))
    expect(next.walls.m).toMatchObject({ start: pt([7000, 0]), end: pt([7000, 3000]) })
    expect(codes(next)).toEqual(['OPEN_END', 'OPEN_END'])
  })

  it('영역을 계산할 수 없을 만큼 큰 값은 거부한다', () => {
    const { scene } = plan()
    expect(() => moveCorner(scene, 'L', pt([4000, 0]), pt([9e14, 0]))).toThrow('walls')
    expect(() => updateEntity(scene, 'walls', 'at', { thickness: 9e15 - 1 })).toThrow('walls')
    expect(validateScene(new Builder().box('a', -1e7, -1e7, 2e7, 2e7).scene)).toEqual([])
  })

  it('-0을 저장하지 않는다', () => {
    const { scene } = plan().room('r', [100, 100])
    const next = run(scene, moveCorner(scene, 'L', pt([0, 0]), pt([-0, 100])))
    expect(next.walls.at!.start).toStrictEqual({ x: 0, y: 100 })
    const negative = applyChanges(scene, updateEntity(scene, 'rooms', 'r', { anchor: pt([-0, -0]) }))
    expect(negative.rooms.r!.anchor).toStrictEqual({ x: 0, y: 0 })
    const centered = new Builder().box('a', -2001, -1501, 4001, 3001).scene
    expect(interiorPoint(levelTopology(centered, 'L').faces[0]!)).toStrictEqual({ x: 0, y: 0 })
    expect(parseScene({ ...scene, rooms: { r: { ...scene.rooms.r!, anchor: pt([-0, 1]) } } }).rooms.r!.anchor)
      .toStrictEqual({ x: 0, y: 1 })
  })
})

describe('벽을 뺀 안쪽 영역', () => {
  const seg = (id: string, a: XY, b: XY, thickness: number) => ({ id, start: pt(a), end: pt(b), thickness })
  const inner = (scene: Scene) => levelTopology(scene, 'L').faces[0]!
  const loop = (...points: XY[]) => points.reduce(
    (b, p, i) => b.wall(`w${i}`, p, points[(i + 1) % points.length]!), new Builder(),
  )

  it('벽 두께보다 좁은 공간은 비어 있다', () => {
    expect(inner(new Builder().box('a', 0, 0, 60, 3000).scene)).toMatchObject({ area: 0, inner: [] })
  })

  it('좁은 틈이 붙어 있어도 나머지 면적은 그대로다', () => {
    const face = inner(loop([0, 0], [1970, 0], [1970, -2000], [2030, -2000], [2030, 0], [4000, 0], [4000, 3000], [0, 3000]).scene)
    expect(face.area).toBeCloseTo(11_310_000)
    expect(face.inner).toHaveLength(1)
  })

  it('좁은 목으로 이어진 두 공간은 조각 두 개가 된다', () => {
    const face = inner(loop(
      [0, 0], [2000, 0], [2000, 970], [3000, 970], [3000, 0], [5000, 0],
      [5000, 2000], [3000, 2000], [3000, 1030], [2000, 1030], [2000, 2000], [0, 2000],
    ).scene)
    expect(face.inner).toHaveLength(2)
    expect(face.area).toBeCloseTo(2 * 1900 * 1900)
  })

  it('영역을 닫지 않는 벽의 자리도 뺀다', () => {
    const face = inner(plan().wall('stub', [2000, 0], [2000, 1000]).wall('free', [500, 2000], [1500, 2000]).scene)
    expect(face.area).toBeCloseTo(3900 * 2900 - 100 * 950 - 1000 * 100)
    const [piece] = face.inner
    expect(piece!.holes).toHaveLength(1)
    expect(signedArea(piece!.outline)).toBeGreaterThan(0)
    expect(signedArea(piece!.holes[0]!)).toBeLessThan(0)
  })

  it('둔각 모서리에서 두께가 달라도 두 벽의 면이 만나는 곳까지 뺀다', () => {
    // 두께 300인 아래쪽 벽과 두께 100인 빗변이 135도로 만난다.
    const points: XY[] = [[0, 0], [3000, 0], [5000, 2000], [0, 2000]]
    const mirrored = points.map(([x, y]): XY => [-x, y])
    for (const list of [points, mirrored]) {
      const faces = computeTopology(list.map((a, i) => {
        const b = list[(i + 1) % 4]!
        return seg(`${i}`, a, b, a[1] === 0 && b[1] === 0 ? 300 : 100)
      })).faces
      const edge = (y: number) => 3000 + y - 50 * Math.SQRT2 // 높이 y에서 빗변 안쪽 면의 x
      expect(faces[0]!.area).toBeCloseTo(((edge(150) + edge(1950)) / 2 - 50) * 1800, -2)
    }
  })

  it('짧은 벽이 이어져도 벽 끝 너머까지 빼지 않는다', () => {
    const { scene } = plan().wall('thick', [1000, 1000], [2000, 1000], 300).wall('short', [2000, 1000], [2035, 1035])
    const [piece] = inner(scene).inner
    expect(Math.max(...piece!.holes[0]!.map((p) => p.x))).toBeLessThan(2072)
  })

  it('두께가 다른 벽이 완만하게 꺾여도 벽 속에 바닥이 생기지 않는다', () => {
    const cases: [number, XY, number][] = [
      [300, [4768, -1768], 19_412_419], [300, [5349, -855], 21_184_610],
      [300, [5462, -434], 21_179_560], [200, [5349, -855], 21_304_661],
    ]
    for (const [thickness, c, area] of cases) {
      const points: XY[] = [[0, 0], [3000, 0], c, [c[0], 4000], [0, 4000]]
      for (const mirror of [1, -1]) {
        const at = ([x, y]: XY): XY => [x * mirror, y]
        const [face] = computeTopology(points.map((a, i) =>
          seg(`${i}`, at(a), at(points[(i + 1) % 5]!), i === 1 ? thickness : 100))).faces
        expect(face!.inner).toHaveLength(1)
        expect(Math.abs(face!.area - area)).toBeLessThan(20)
      }
    }
  })

  it('뾰족해서 깎아 이은 모서리 끝도 벽이다', () => {
    const { scene } = plan().wall('v1', [1000, 1500], [2000, 1500]).wall('v2', [2000, 1500], [1000, 1800])
    const hole = inner(scene).inner[0]!.holes[0]!
    expect(containsPoint(hole, pt([2004, 1499]))).toBe(true)
    expect(Math.max(...hole.map((p) => p.x))).toBeLessThan(2015)
  })

  it('벽이 여러 겹 겹쳐도 바깥 모서리가 빠지지 않는다', () => {
    // 꺾인 벽의 바깥 모서리를 다른 벽이 가까이 지나간다.
    const { scene } = plan().wall('v', [2000, 2000], [2000, 1000]).wall('h', [2000, 1000], [1000, 1000])
      .wall('near', [1000, 940], [3000, 940])
    expect(inner(scene).area).toBeCloseTo(
      3900 * 2900 - 2000 * 100 - 1000 * 60 - 50 * 60 - 100 * 950,
    )
  })

  it('벽으로 막힌 주머니 공간도 조각으로 남는다', () => {
    // 고리의 한쪽 끝이 60만큼 떨어져 있어 중심선은 닫히지 않지만 벽 몸체는 닿는다.
    const { scene } = plan().wall('c1', [1000, 1000], [2000, 1000]).wall('c2', [2000, 1000], [2000, 2000])
      .wall('c3', [2000, 2000], [1000, 2000]).wall('c4', [1000, 2000], [1000, 1040])
    const face = inner(scene)
    expect(face.inner.map((p) => p.holes.length).sort()).toEqual([0, 1])
    expect(face.area).toBeCloseTo(3900 * 2900 - 1100 ** 2 + 900 ** 2 + 50 * 90)
  })

  it('두께만큼 떨어진 기울어진 벽 사이에 반올림 틈이 남지 않는다', () => {
    const points: XY[] = [[0, 0], [300, 720], [155, 632], [-145, -88]]
    const [face] = computeTopology(points.map((a, i) => seg(`${i}`, a, points[(i + 1) % 4]!, i % 2 ? 20 : 100))).faces
    expect(face).toMatchObject({ area: 0, inner: [] })
  })

  it('경계선은 자리를 차지하지 않고, 벽 모서리에서 나가도 모서리를 메운다', () => {
    const { scene } = loop([0, 0], [4000, 0], [4000, 2000], [2000, 2000], [2000, 4000], [0, 4000])
      .add('dividers', { id: 'd', levelId: 'L', start: pt([2000, 2000]), end: pt([0, 2000]) })
    const areas = levelTopology(scene, 'L').faces.map((f) => Math.round(f.area)).sort((a, b) => a - b)
    // 위쪽은 아래 벽이 있는 오른쪽 절반에서만 50만큼 얕고, 꺾인 모서리의 50×50도 빠진다.
    expect(areas).toEqual([1900 * 1950, 3900 * 1950 - 2000 * 50])
  })
})

describe('검토에서 살아남은 변형', () => {
  it('섬 안의 섬은 가장 작은 바깥 영역의 구멍이 된다', () => {
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
      const builder = new Builder()
      for (const i of order) builder.box(`b${i}`, i * 1000, i * 1000, 8000 - i * 2000, 8000 - i * 2000)
      const faces = levelTopology(builder.scene, 'L').faces
      expect(faces.map((f) => f.holes.length).sort()).toEqual([0, 1, 1])
      const largest = faces.reduce((a, b) => (Math.abs(signedArea(a.outline)) > Math.abs(signedArea(b.outline)) ? a : b))
      expect(largest.boundaryIds.filter((id) => id.startsWith('b2'))).toEqual([])
      expect(largest.area).toBeCloseTo(7900 ** 2 - 6100 ** 2)
    }
  })

  it('없는 벽이나 층을 가리키게 고칠 수 없다', () => {
    const position = { wallId: 'nope', x: 0, y: 0 }
    expect(() => updateEntity(homeScene, 'openings', 'door-bath', { position })).toThrow('없습니다')
    expect(() => updateEntity(homeScene, 'rooms', 'room-3', { levelId: 'nope' })).toThrow('없습니다')
  })

  it('벽 높이가 따로 있으면 천장고 대신 그것과 비교한다', () => {
    const { scene } = plan().window('w', 'at', 1000)
    const low = applyChanges(scene, updateEntity(scene, 'walls', 'at', { height: 1300 }))
    expect(codes(low)).toEqual(['OPENING_TOO_TALL'])
    const high = applyChanges(scene, updateEntity(scene, 'walls', 'at', { height: 3000 }))
    const tall = applyChanges(high, updateEntity(high, 'openings', 'w', { height: 2000 }))
    expect(codes(tall)).toEqual([])
  })

  it('떨어져 있는 창은 저장 순서와 상관없이 겹치지 않는다', () => {
    for (const [a, b] of [[500, 1500], [1500, 500], [500, 1000], [1000, 500]] as const) {
      expect(codes(plan().window('a', 'at', a).window('b', 'at', b).scene)).toEqual([])
    }
    for (const [a, b] of [[500, 998], [998, 500]] as const) {
      expect(codes(plan().window('a', 'at', a).window('b', 'at', b).scene)).toEqual(['OPENINGS_OVERLAP'])
    }
    for (const [a, b] of [[0, 1000], [1000, 0]] as const) {
      expect(codes(plan().window('a', 'at', 500, a).window('b', 'at', 500, b).scene)).toEqual([])
    }
  })

  it('같은 필드를 여러 번 고친 변경도 순서대로 되돌린다', () => {
    const first = updateEntity(homeScene, 'rooms', 'room-3', { name: '가' })
    const second = updateEntity(applyChanges(homeScene, first), 'rooms', 'room-3', { name: '나' })
    expect(run(homeScene, [...first, ...second]).rooms['room-3']!.name).toBe('나')
  })
})

describe('객체의 기본 속성과 이름이 같은 id', () => {
  it('없는 요소로 다룬다', () => {
    for (const id of ['constructor', 'toString', '__proto__']) {
      const broken = applyChanges(homeScene, [
        { type: 'patch', kind: 'openings', id: 'door-bath', set: { position: { wallId: id, x: 0, y: 0 } }, unset: [] },
        { type: 'patch', kind: 'rooms', id: 'room-3', set: { levelId: id }, unset: [] },
      ])
      expect(validateScene(broken).map((i) => [i.code, i.targets[0]!.id])).toEqual([
        ['MISSING_REFERENCE', 'room-3'], ['MISSING_REFERENCE', 'door-bath'],
      ])
      const ghost: Change[] = [{ type: 'patch', kind: 'walls', id, set: { thickness: 1 }, unset: [] }]
      expect(run(homeScene, ghost)).toEqual(homeScene)
      expect(Object.hasOwn(applyChanges(homeScene, ghost).walls, id)).toBe(false)
    }
  })

  it('실제 id로 쓸 수 있고, 저장할 수 없는 __proto__는 거부한다', () => {
    const { scene } = plan().add('dividers', { id: 'constructor', levelId: 'L', start: pt([1000, 0]), end: pt([1000, 500]) })
    expect(validateScene(scene)).toEqual([
      { code: 'OPEN_END', severity: 'warning', targets: [{ kind: 'dividers', id: 'constructor' }] },
    ])
    expect(parseScene(JSON.parse(JSON.stringify(scene)))).toEqual(scene)
    expect(() => plan().wall('__proto__', [0, 0], [1, 1])).toThrow('쓸 수 없는 id')
    const json = JSON.stringify(plan().scene).replace('"walls":{', `"walls":{"__proto__":${JSON.stringify({ ...plan().scene.walls.at, id: '__proto__' })},`)
    expect(() => parseScene(JSON.parse(json))).toThrow('쓸 수 없는 id')
  })
})
