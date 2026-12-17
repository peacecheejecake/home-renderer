import { describe, expect, test } from 'vitest'
import {
  DEFAULT_SNAP, addEntity, applyChanges, attachToWall, bodyOutline, bodySnapLines, detectRooms, distance, drawLine,
  emptyScene, fitOpening, invertChanges, joinPoint, levelTopology, lineSnapTargets, moveCorner, moveLine, openingPosition,
  openingSpan, parseScene, removeEntity, resizeOpening, roomRegions, sceneSnapLines, settleRooms, snapLines,
  snapPoint, validateScene, type LineKind, type Point, type Scene,
} from '../src/index.ts'

const levelId = 'L'
const base = () => applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', {
  id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400,
}))
const p = (x: number, y: number): Point => ({ x, y })
const draw = (scene: Scene, a: Point, b: Point, kind: LineKind = 'walls', id?: string) => {
  const line = { levelId, start: a, end: b, ...(id ? { id } : {}) }
  return applyChanges(scene, settleRooms(scene, levelId, kind === 'walls'
    ? drawLine(scene, 'walls', { ...line, thickness: 100 })
    : drawLine(scene, 'dividers', line)))
}
const chain = (scene: Scene, ...points: Point[]) =>
  points.slice(1).reduce((s, q, i) => draw(s, points[i]!, q), scene)
const box = () => chain(base(), p(0, 0), p(4000, 0), p(4000, 3000), p(0, 3000), p(0, 0))
const codes = (scene: Scene) => validateScene(scene).map((i) => i.code)
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}

describe('선 그리기', () => {
  test('닫히면 방이 하나 생기고 한 번에 되돌아간다', () => {
    const open = chain(base(), p(0, 0), p(4000, 0), p(4000, 3000), p(0, 3000))
    expect(Object.keys(open.rooms)).toHaveLength(0)
    const changes = settleRooms(open, levelId, drawLine(open, 'walls', { levelId, start: p(0, 3000), end: p(0, 0), thickness: 100 }))
    const closed = applyChanges(open, changes)
    expect(Object.values(closed.rooms).map((r) => r.name)).toEqual(['방 1'])
    expect(codes(closed)).toEqual([])
    expect(applyChanges(closed, invertChanges(open, changes))).toEqual(open)
  })

  test('벽 중간에 닿는 벽과 교차하는 벽이 방을 나눈다', () => {
    const halves = draw(box(), p(1000, 0), p(1000, 3000))
    expect(levelTopology(halves, levelId).faces).toHaveLength(2)
    expect(Object.keys(halves.rooms)).toHaveLength(2)
    const crossed = draw(halves, p(0, 1000), p(4000, 1000))
    expect(Object.keys(crossed.rooms)).toHaveLength(4)
    expect(codes(crossed)).toEqual([])
    expect(Object.keys(crossed.walls)).toHaveLength(6)
  })

  test('방의 기준점 위로 선이 지나가도 방은 넓은 쪽에 남고 나머지에 새 방이 생긴다', () => {
    const scene = box()
    const [room] = Object.values(scene.rooms)
    expect(room!.anchor).toEqual(p(2000, 1500))
    for (const [a, b] of [[p(2000, 0), p(2000, 3000)], [p(0, 1500), p(4000, 1500)], [p(0, 500), p(4000, 2500)]] as const) {
      const split = draw(scene, a, b)
      expect(codes(split)).toEqual([])
      expect(Object.keys(split.rooms)).toHaveLength(2)
      const { regions } = roomRegions(split, levelId)
      expect([...regions.values()].every(Boolean)).toBe(true)
    }
  })

  test('사용자가 방을 지운 영역에는 다른 곳을 고쳐도 방을 되살리지 않는다', () => {
    let scene = box()
    scene = applyChanges(scene, removeEntity(scene, 'rooms', Object.keys(scene.rooms)[0]!))
    scene = chain(scene, p(4000, 0), p(7000, 0), p(7000, 3000), p(4000, 3000))
    expect(Object.values(scene.rooms).map((r) => r.anchor.x > 4000)).toEqual([true])
  })

  test('방이 없는 영역은 벽을 옮겨 넓히거나 줄여도 비어 있다', () => {
    let scene = chain(base(), p(0, 0), p(1000, 0), p(1000, 3000), p(0, 3000), p(0, 0))
    scene = applyChanges(scene, removeEntity(scene, 'rooms', Object.keys(scene.rooms)[0]!))
    const right = Object.values(scene.walls).find((w) => w.start.x === 1000 && w.end.x === 1000)!
    // 마지막은 왼쪽 벽을 지나 옛 자리와 전혀 겹치지 않는다.
    for (const x of [2000, 9000, -700, -1700]) {
      const changes = settleRooms(scene, levelId, moveLine(scene, 'walls', right.id, p(x, 0)))
      expect(changes.filter((c) => c.kind === 'rooms'), String(x)).toEqual([])
    }
  })

  test('비워 둔 두 영역 사이의 벽을 지우거나 비워 둔 영역을 나눠도 비어 있다', () => {
    let scene = draw(box(), p(1000, 0), p(1000, 3000), 'walls', 'x')
    for (const id of Object.keys(scene.rooms)) scene = applyChanges(scene, removeEntity(scene, 'rooms', id))
    const merged = applyChanges(scene, settleRooms(scene, levelId, removeEntity(scene, 'walls', 'x')))
    expect(merged.rooms).toEqual({})
    expect(draw(merged, p(0, 1000), p(4000, 1000)).rooms).toEqual({})
  })

  test('기준점에 선이 걸리지 않은 방은 건드리지 않는다', () => {
    const scene = box()
    const [room] = Object.values(scene.rooms)
    // 기준점(2000, 1500)이 좁은 쪽에 남는다.
    const split = draw(scene, p(2100, 0), p(2100, 3000))
    const small = draw(split, p(1900, 0), p(1900, 3000))
    expect(small.rooms[room!.id]).toEqual(room)
    expect(Object.keys(small.rooms)).toHaveLength(3)
  })

  test('겹친 자리에는 만들지 않고, 일부만 겹치면 나머지만 만든다', () => {
    const scene = draw(base(), p(0, 0), p(3000, 0), 'walls', 'a')
    const at = (a: Point, b: Point) => drawLine(scene, 'walls', { levelId, start: a, end: b, thickness: 100 })
      .flatMap((c) => c.type === 'put' && 'start' in c.entity ? [[c.entity.start.x, c.entity.end.x]] : [])
    expect(at(p(0, 0), p(3000, 0))).toEqual([])
    expect(at(p(2500, 0), p(500, 0))).toEqual([])
    expect(at(p(1000, 0), p(5000, 0))).toEqual([[3000, 5000]])
    expect(at(p(5000, 0), p(-2000, 0))).toEqual([[5000, 3000], [0, -2000]])
    expect(at(p(3000, 0), p(5000, 0))).toEqual([[3000, 5000]])
    expect(() => at(p(10, 10), p(10, 10))).toThrow('길이가 0')
    // 아주 작은 각도로 엇갈리는 벽은 겹친 것이 아니다.
    expect(drawLine(scene, 'walls', { levelId, start: p(0, -20), end: p(3000, 20), thickness: 100 })).toHaveLength(1)
  })

  test('경계선 위에 벽을 그리면 벽이 대신하고, 벽 위에는 경계선을 만들지 않는다', () => {
    const divided = draw(box(), p(2000, 0), p(2000, 3000), 'dividers')
    expect(Object.keys(divided.rooms)).toHaveLength(2)
    const walled = draw(divided, p(2000, 0), p(2000, 1000))
    expect(Object.values(walled.dividers).map((d) => [d.start.y, d.end.y])).toEqual([[1000, 3000]])
    expect(Object.keys(draw(walled, p(2000, 1000), p(2000, 3000)).dividers)).toEqual([])
    expect(codes(walled)).toEqual([])
    expect(drawLine(walled, 'dividers', { levelId, start: p(0, 0), end: p(4000, 0) })).toEqual([])
  })

  test('무작위로 그려도 겹친 벽이나 잘못된 방이 생기지 않는다', () => {
    const next = random(7)
    const pick = () => p(Math.round(next() * 8) * 500, Math.round(next() * 6) * 500)
    for (let round = 0; round < 30; round++) {
      let scene = base()
      for (let i = 0; i < 14; i++) {
        const [a, b] = [pick(), pick()]
        if (distance(a, b) === 0) continue
        scene = draw(scene, a, b, i % 5 === 4 ? 'dividers' : 'walls')
        const bad = codes(scene).filter((c) => c !== 'OPEN_END')
        expect(bad).toEqual([])
        expect(Object.keys(scene.rooms)).toHaveLength(levelTopology(scene, levelId).faces.length)
      }
      parseScene(JSON.parse(JSON.stringify(scene)))
    }
  })

  test('벽의 두께 안에서 끝난 선은 방향을 지키며 중심선까지 이어진다', () => {
    const scene = box()
    expect(joinPoint(scene, levelId, p(3960, 1200), p(1000, 1200))).toEqual(p(4000, 1200))
    expect(joinPoint(scene, levelId, p(4045, 1200), p(1000, 1200))).toEqual(p(4000, 1200))
    expect(joinPoint(scene, levelId, p(3900, 1200), p(1000, 1200))).toEqual(p(3900, 1200))
    expect(joinPoint(scene, levelId, p(2000, 30))).toEqual(p(2000, 0))
    // 벽에서 나온 짧은 벽이 시작점으로 되돌아가 길이가 0이 되지 않는다.
    expect(joinPoint(scene, levelId, p(2000, 40), p(2000, 0))).toEqual(p(2000, 40))
  })

  test('경계선의 끝은 벽 모서리를 끌고 가지 않는다', () => {
    const scene = draw(box(), p(0, 0), p(4000, 3000), 'dividers', 'd')
    const moved = applyChanges(scene, moveCorner(scene, levelId, p(0, 0), p(1000, 0), 'dividers'))
    expect(moved.dividers.d!.start).toEqual(p(1000, 0))
    expect(moved.walls).toEqual(scene.walls)
  })
})

describe('점 맞춤', () => {
  const walls = { points: [p(0, 0), p(3000, 0)], segments: [{ start: p(0, 0), end: p(3000, 0), thickness: 100 }] }
  const snap = (raw: Point, extra: object = {}, settings: object = {}) =>
    snapPoint(raw, { ...walls, ...extra }, { ...DEFAULT_SNAP, ...settings }, 100)

  test('끝점, 교차점, 벽, 기준선, 격자 순으로 맞는다', () => {
    // 벽에 더 가까워도 끝점이 먼저다.
    expect(snap(p(2930, 5))).toMatchObject({ point: p(3000, 0), type: 'endpoint' })
    expect(snap(p(1540, 60), { origins: [p(1500, 2000)] })).toMatchObject({ point: p(1500, 0), type: 'intersection' })
    expect(snap(p(1234, 60))).toMatchObject({ point: p(1250, 0), type: 'line' })
    expect(snap(p(1540, 900), { origins: [p(1500, 2000)] })).toMatchObject({ point: p(1500, 900), type: 'axis' })
    expect(snap(p(1540, 927))).toMatchObject({ point: p(1550, 950), type: 'grid', guides: [] })
    const corner = snap(p(2960, 2040), { origins: [p(1500, 2000)] })
    expect(corner).toMatchObject({ point: p(3000, 2000), type: 'intersection' })
    expect(corner.guides).toHaveLength(2)
  })

  test('벽의 두께 안이면 맞춤 거리 밖이어도 중심선에 맞는다', () => {
    const thick = { points: [], segments: [{ start: p(0, 0), end: p(3000, 0), thickness: 400 }] }
    expect(snapPoint(p(1500, 180), thick, DEFAULT_SNAP, 10).point).toEqual(p(1500, 0))
    expect(snapPoint(p(1500, 220), thick, DEFAULT_SNAP, 10).point.y).toBe(220)
  })

  test('기울어진 벽에서 직각 방향으로 맞고, 기울어진 벽 위의 점은 이어진 것으로 계산된다', () => {
    const slanted = { start: p(0, 0), end: p(3000, 1700) }
    const perpendicular = snapPoint(p(-540, 1010), {
      points: [], segments: [], origins: [p(0, 0)], directions: [p(-1700 / 3448.2, 3000 / 3448.2)],
    }, { ...DEFAULT_SNAP, grid: false }, 60)
    expect(perpendicular.type).toBe('axis')
    expect(Math.abs(perpendicular.point.x * 3000 + perpendicular.point.y * 1700) / 3448).toBeLessThan(1)
    const next = random(3)
    for (let i = 0; i < 100; i++) {
      const raw = p(next() * 3000, next() * 1700)
      const result = snapPoint(raw, { points: [], segments: [slanted] }, DEFAULT_SNAP, 3000)
      expect(Math.abs(result.point.x * 1700 - result.point.y * 3000) / 3448).toBeLessThan(1)
    }
  })

  test('끄면 반올림만 하고, 종류마다 따로 끌 수 있다', () => {
    expect(snap(p(2990.4, 5.6), {}, { enabled: false })).toEqual({ point: p(2990, 6), type: null, guides: [] })
    expect(snap(p(2990, 5), {}, { endpoint: false, axis: false }).type).toBe('line')
    expect(snap(p(2990, 5), {}, { endpoint: false, axis: false, line: false }).type).toBe('grid')
    expect(snap(p(2991, 5), {}, { endpoint: false, axis: false, line: false, grid: false })).toMatchObject({ point: p(2991, 5), type: null })
  })
})

describe('물체 맞춤', () => {
  const size = { width: 600, depth: 400, height: 800 }
  const body = (x: number, y: number, rotation = 0) => ({ position: { x, y, elevation: 0 }, rotation, size })

  test('두 벽면에 끝선을 맞추고, 중심선은 다른 물체에 맞춘다', () => {
    const scene = box()
    const corner = snapLines(bodySnapLines(body(380, 290)), sceneSnapLines(scene, levelId), 60)
    expect(p(380 + corner.delta.x, 290 + corner.delta.y)).toEqual(p(350, 250))
    expect(corner.guides).toHaveLength(2)
    const other = applyChanges(scene, addEntity(scene, 'fixtures', { levelId, name: '', kind: 'other', ...body(2000, 1000) }))
    const aligned = snapLines(bodySnapLines(body(2030, 2000)), sceneSnapLines(other, levelId), 60)
    expect(aligned.delta).toEqual(p(-30, 0))
  })

  test('벽의 양쪽 면에 뒷면을 붙이고 앞면이 벽에서 멀어진다', () => {
    const scene = box()
    for (const [at, rotation, x, y] of [
      [p(2000, 90), 0, 2000, 250], [p(2000, -90), 180, 2000, -250], [p(90, 1500), 270, 250, 1500], [p(3910, 1500), 90, 3750, 1500],
    ] as const) {
      const placed = attachToWall(scene, levelId, at, size, 100)!
      expect(placed).toMatchObject({ position: p(x, y), rotation })
      const [, , c, d] = bodyOutline({ ...body(x, y, placed.rotation) }) as [Point, Point, Point, Point]
      const front = p((c.x + d.x) / 2 - x, (c.y + d.y) / 2 - y)
      expect(front.x * (at.x - x) + front.y * (at.y - y)).toBeLessThan(0)
    }
    expect(attachToWall(scene, levelId, p(2000, 1500), size, 100)).toBeNull()
  })
})

describe('문·창 자리', () => {
  test('무작위 벽에서 놓고 폭을 바꿔도 벽을 벗어나거나 겹치지 않고, 반대쪽 끝은 제자리다', () => {
    const next = random(11)
    for (let round = 0; round < 60; round++) {
      const straight = round % 2 === 0
      const end = p(Math.round(next() * 6000) - 3000, straight ? 0 : Math.round(next() * 6000) - 3000)
      if (distance(p(0, 0), end) < 1500) continue
      let scene = draw(base(), p(0, 0), end, 'walls', 'w')
      const wall = scene.walls.w!
      for (let i = 0; i < 5; i++) {
        const shape = { width: 301 + Math.round(next() * 500), height: 2000, sillHeight: 0 }
        const offset = fitOpening(scene, wall, shape, next() * 8000 - 1000)
        if (offset === null) continue
        scene = applyChanges(scene, addEntity(scene, 'openings', {
          ...shape, kind: 'window', position: openingPosition(wall, offset, shape.width),
        }))
        expect(codes(scene)).toEqual(['OPEN_END', 'OPEN_END'])
      }
      for (const opening of Object.values(scene.openings)) {
        const side = next() < 0.5 ? 'start' : 'end'
        const before = openingSpan(wall, opening)
        const { offset, width } = resizeOpening(scene, opening, side, next() * 8000 - 1000)!
        const position = openingPosition(wall, offset, width)
        const after = openingSpan(wall, { position, width })
        const fixed = side === 'start' ? (s: typeof after) => s.offset + s.width : (s: typeof after) => s.offset
        expect(Math.abs(fixed(after) - fixed(before))).toBeLessThan(straight ? 1e-6 : 1.5)
        const resized = applyChanges(scene, [{ type: 'patch', kind: 'openings', id: opening.id, set: { position, width }, unset: [] }])
        expect(codes(resized)).toEqual(['OPEN_END', 'OPEN_END'])
      }
    }
  })
})

test('맞춤 대상에서 함께 움직이는 선을 뺄 수 있다', () => {
  const scene = draw(box(), p(1000, 0), p(1000, 3000), 'walls', 'x')
  expect(lineSnapTargets(scene, levelId).segments).toHaveLength(5)
  expect(lineSnapTargets(scene, levelId, ['x']).points).toHaveLength(8)
  expect(detectRooms(scene, levelId)).toEqual([])
})
