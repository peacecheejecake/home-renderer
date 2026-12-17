import { describe, expect, test } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  addEntity, applyChanges, blockingWalls, containsPoint, distance, drawLine, emptyScene, innerLengthEnd, joinOpenEnds,
  levelTopology, updateEntity, validateScene, wallLengths, wallOutline, type NewEntity, type Point, type Scene,
} from '../src/index.ts'

const levelId = 'L'
const p = (x: number, y: number): Point => ({ x, y })
const base = () => applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', {
  id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400,
}))
type Spec = [id: string, start: Point, end: Point, thickness?: number, height?: number]
const build = (...walls: Spec[]) => walls.reduce((scene, [id, start, end, thickness = 100, height]) =>
  applyChanges(scene, addEntity(scene, 'walls', { id, levelId, start, end, thickness, ...(height && { height }) })), base())
const opening = (scene: Scene, id: string, wallId: string, at: Point, rest: Partial<NewEntity<'openings'>> = {}) =>
  applyChanges(scene, addEntity(scene, 'openings', {
    id, kind: 'door', position: { wallId, ...at }, width: 900, height: 2100, sillHeight: 0, ...rest,
  }))
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}
const sides = (scene: Scene, id: string) => {
  const { center, left, right, open } = wallLengths(scene, scene.walls[id]!, [id])
  return { center, left: left.length, right: right.length, open }
}

describe('벽의 중심선 길이와 안목 길이', () => {
  const room = () => build(
    ['top', p(0, 0), p(4000, 0)], ['right', p(4000, 0), p(4000, 3000), 200],
    ['bottom', p(4000, 3000), p(0, 3000)], ['left', p(0, 3000), p(0, 0), 60])

  test('방 안쪽 면은 양 끝 벽 두께의 절반씩 짧고 바깥 면은 그만큼 길다', () => {
    expect(sides(room(), 'top')).toEqual({ center: 4000, left: 4130, right: 3870, open: { start: false, end: false } })
    expect(sides(room(), 'right')).toMatchObject({ left: 3100, right: 2900 })
    const { right } = wallLengths(room(), room().walls.top!, ['top'])
    expect([right.start, right.end]).toEqual([p(30, 50), p(3900, 50)])
  })

  test('벽 중간에 닿으면 양쪽이 같고, 닿은 벽이 없는 끝은 재는 벽의 두께로 계산한다', () => {
    const scene = build(['host', p(0, 0), p(0, 4000), 300], ['wall', p(0, 2000), p(3000, 2000), 120])
    expect(sides(scene, 'wall')).toEqual({ center: 3000, left: 2790, right: 2790, open: { start: false, end: true } })
  })

  test('일직선으로 이어진 벽과 다른 층의 벽은 빼지 않는다', () => {
    let scene = build(['a', p(0, 0), p(2000, 0)], ['b', p(2000, 0), p(4000, 0), 300])
    scene = applyChanges(scene, addEntity(scene, 'levels', { id: 'M', name: '2층', elevation: 3000, ceilingHeight: 2400 }))
    scene = applyChanges(scene, addEntity(scene, 'walls', { id: 'c', levelId: 'M', start: p(0, 0), end: p(0, 900), thickness: 500 }))
    expect(sides(scene, 'a')).toMatchObject({ left: 1950, right: 1950, open: { start: true, end: false } })
  })

  test('각도와 두께가 제각각이어도 면의 양 끝은 다른 벽이 실제로 가리기 시작하는 곳이다', () => {
    const next = random(11)
    let compared = 0
    for (let i = 0; i < 3000; i++) {
      const thickness = () => 40 + Math.floor(next() * 300)
      const specs: Spec[] = [['w', p(0, 0), p(6000, 0), thickness()]]
      for (let j = 0; j <= next() * 2; j++) {
        const angle = (20 + next() * 320) * (Math.PI / 180)
        specs.push([`a${j}`, p(0, 0), p(Math.round(Math.cos(angle) * 3000), Math.round(Math.sin(angle) * 3000)), thickness()])
      }
      const scene = build(...specs)
      const others = [
        ...specs.slice(1).map(([id]) => wallOutline(scene.walls[id]!)),
        ...levelTopology(scene, levelId).corners.map((c) => c.outline),
      ]
      const own = [wallOutline(scene.walls.w!), ...levelTopology(scene, levelId).corners.filter((c) => c.wallId === 'w').map((c) => c.outline)]
      const faces = wallLengths(scene, scene.walls.w!, ['w'])
      for (const side of ['left', 'right'] as const) {
        const { start } = faces[side]
        const sign = side === 'left' ? -1 : 1
        const outside = (x: number) => p(x, start.y + sign * 1e-5)
        const covered = (q: Point) => others.some((o) => containsPoint(o, q))
        // 시작점 바로 안쪽은 드러나 있고, 바로 바깥은 다른 벽이 가리거나 이 벽의 몸통이 끝난다.
        for (const d of [0.02, 50, 500]) expect(covered(outside(start.x + d)), JSON.stringify([specs, side])).toBe(false)
        const beyond = start.x - 0.02
        const still = own.some((o) => containsPoint(o, p(beyond, start.y - sign * 1e-5)))
        expect(covered(outside(beyond)) || !still, JSON.stringify([specs, side])).toBe(true)
        compared += 1
      }
    }
    expect(compared).toBe(6000)
  })

  test('원하는 안목 길이로 그린 벽을 다시 재면 1mm 안에서 같다', () => {
    const next = random(3)
    for (let i = 0; i < 1000; i++) {
      const angle = (30 + next() * 300) * (Math.PI / 180)
      const scene = build(['a', p(0, 0), p(Math.round(Math.cos(angle) * 3000), Math.round(Math.sin(angle) * 3000)), 50 + Math.floor(next() * 250)])
      const thickness = 50 + Math.floor(next() * 250)
      const want = 1500 + Math.floor(next() * 3000)
      const turn = next() < 0.5 ? 0 : (next() - 0.5) * 0.5
      for (const side of ['left', 'right'] as const) {
        const end = innerLengthEnd(scene, { levelId, start: p(0, 0), thickness }, { x: Math.cos(turn), y: Math.sin(turn) }, side, want)
        const got = wallLengths(scene, { levelId, start: p(0, 0), end, thickness })[side].length
        expect(Math.abs(got - want)).toBeLessThanOrEqual(1.5)
      }
    }
  })

  test('두께가 다른 기존 벽에서 끝나는 길이면 그 벽의 중심선에서 끝난다', () => {
    for (const thickness of [20, 100, 300]) {
      const scene = build(['a', p(0, 0), p(0, 3000)], ['b', p(4000, 0), p(4000, 3000), thickness])
      const end = innerLengthEnd(scene, { levelId, start: p(0, 1000), thickness: 100 }, p(1, 0), 'left', 3950 - thickness / 2)
      expect(end).toEqual(p(4000, 1000))
    }
  })
})

test('일직선으로 겹치는 벽 위에서 끝나도 원하는 안목 길이가 된다', () => {
  const scene = build(['a', p(3000, 2000), p(6000, 2000), 200])
  const start = { levelId, start: p(2000, 2000), thickness: 200 }
  const end = innerLengthEnd(scene, start, p(1, 0), 'left', 2200)
  expect(wallLengths(scene, { ...start, end }).left.length).toBe(2200)
})

describe('열린 끝 잇기', () => {
  const drawOver = (scene: Scene, start: Point, end: Point, thickness = 100) => {
    const drawn = applyChanges(scene, drawLine(scene, 'walls', { id: 'new', levelId, start, end, thickness }))
    return applyChanges(drawn, joinOpenEnds(drawn, 'new'))
  }
  test('모자라거나 지나친 끝을 제 방향으로 늘이거나 줄인다', () => {
    const scene = build(['short', p(1000, 45), p(1000, 3000)], ['long', p(2000, 3000), p(2000, -50)], ['slant', p(3030, 30), p(6000, 3000)])
    const after = drawOver(scene, p(0, 0), p(5000, 0))
    expect(after.walls.short!.start).toEqual(p(1000, 0))
    expect(after.walls.long!.end).toEqual(p(2000, 0))
    expect(after.walls.slant!.start).toEqual(p(3000, 0))
  })

  test('두께 밖의 끝과 이미 이어진 끝은 움직이지 않는다', () => {
    const scene = build(['far', p(1000, 51), p(1000, 3000)], ['joined', p(2000, 40), p(2000, 3000)], ['mate', p(2000, 40), p(3000, 40)])
    const after = drawOver(scene, p(0, 0), p(2500, 0))
    expect(after.walls.far).toEqual(scene.walls.far)
    expect(after.walls.joined).toEqual(scene.walls.joined)
    expect(after.walls.mate).toEqual(scene.walls.mate)
  })

  test('문이 벽 밖으로 나가거나 이어진 벽이 끌려가게 되면 그대로 둔다', () => {
    const doored = opening(build(['long', p(2000, 3000), p(2000, -50)]), 'door', 'long', p(2000, 400))
    expect(drawOver(doored, p(0, 0), p(5000, 0)).walls.long).toEqual(doored.walls.long)
    // 잘려 나갈 자리에 다른 벽의 끝이 닿아 있다. 1mm 떨어진 끝도 이어진 것이다.
    for (const x of [2000, 2001]) {
      const stub = build(['long', p(2000, 3000), p(2000, -50)], ['tee', p(x, -45), p(3000, -45)])
      expect(drawOver(stub, p(0, 0), p(5000, 0)).walls).toMatchObject(stub.walls)
    }
  })

  /** 벽 w의 방향이 좌표 반올림보다 더 달라졌는지. 옮긴 뒤의 양 끝이 원래 선에서 떨어진 거리로 본다. */
  const offLine = (before: Scene, after: Scene, id: string) => {
    const { start, end } = before.walls[id]!
    const length = distance(start, end)
    const now = after.walls[id]!
    return Math.max(...[now.start, now.end].map((q) =>
      Math.abs((q.x - start.x) * (end.y - start.y) - (q.y - start.y) * (end.x - start.x)) / length))
  }

  test('나란하거나 거의 나란한 벽은 얼마나 겹치든 움직이지 않는다', () => {
    for (const [gap, thickness] of [[100, 200], [40, 100], [80, 200], [100, 300], [-60, 200]] as const) {
      const scene = build(['par', p(0, gap), p(3000, gap)])
      for (const [from, to] of [
        [-500, 5000], [500, 3000], [500, 3100], [500, 3250], [110, 3000], [2000, 3000], [0, 2000], [2800, 6000], [3000, 6000],
      ] as const) {
        for (const [a, b] of [[from, to], [to, from]] as const) {
          expect(drawOver(scene, p(a, 0), p(b, 0), thickness).walls.par, `${gap} ${a} ${b}`).toEqual(scene.walls.par)
        }
      }
    }
    // 제 선을 따라 1500mm를 더 가야 만나는 벽
    const shallow = build(['shallow', p(0, 30), p(3000, 90)])
    expect(drawOver(shallow, p(-3000, 0), p(3000, 0)).walls.shallow).toEqual(shallow.walls.shallow)
  })

  test('제 선이 새 벽 밖에서 만나면 움직이지 않는다', () => {
    const scene = build(['side', p(-30, 45), p(-30, 3000)], ['slant', p(4010, 40), p(5000, 1500)])
    const after = drawOver(scene, p(0, 0), p(3900, 0))
    expect(after.walls).toMatchObject(scene.walls)
    // 늘이면 만나지만 끝이 새 벽의 두께 안에 있지 않다.
    const beyond = build(['w', p(4120, 40), p(6520, 820)])
    expect(drawOver(beyond, p(0, 0), p(4000, 0)).walls.w).toEqual(beyond.walls.w)
  })

  test('새 벽의 끝 바로 너머에 있는 끝도 제 선이 새 벽과 만나면 잇는다', () => {
    const scene = build(['w', p(-30, 30), p(-2000, 2000)])
    expect(drawOver(scene, p(0, 0), p(3000, 0)).walls.w!.start).toEqual(p(0, 0))
  })

  test('직각과 비스듬한 T자에서 이어지고, 무작위로 놓은 벽의 방향은 반올림만큼만 달라진다', () => {
    for (const angle of [90, 60, 45, 30, 15]) {
      const r = (angle * Math.PI) / 180
      for (const depth of [45, -45]) {
        const start = p(2000 + Math.round(depth / Math.tan(r)), depth)
        const scene = build(['w', start, p(2000 + Math.round(3000 * Math.cos(r)), Math.round(3000 * Math.sin(r)))])
        const after = drawOver(scene, p(0, 0), p(6000, 0))
        expect(after.walls.w!.start.y, `${angle} ${depth}`).toBe(0)
        expect(levelTopology(after, levelId).openEnds.filter((e) => e.id === 'w')).toHaveLength(1)
      }
    }
    const next = random(21)
    let moved = 0
    for (let i = 0; i < 20000; i++) {
      const thickness = 40 + Math.floor(next() * 260)
      const [a, b] = [p(0, 0), p(Math.round((next() - 0.5) * 8000), Math.round((next() - 0.5) * 8000))]
      if (distance(a, b) < 200) continue
      // 새 벽의 가까이에 한쪽 끝이 오도록 놓는다.
      const t = next() * 1.1 - 0.05
      const near = p(Math.round(b.x * t + (next() - 0.5) * thickness), Math.round(b.y * t + (next() - 0.5) * thickness))
      const turn = next() * 2 * Math.PI
      const size = 100 + next() * 4000
      const far = p(Math.round(near.x + Math.cos(turn) * size), Math.round(near.y + Math.sin(turn) * size))
      const scene = build(['w', near, far, 40 + Math.floor(next() * 260)])
      const after = drawOver(scene, a, b, thickness)
      if (distance(after.walls.w!.start, near) > 0 || distance(after.walls.w!.end, far) > 0) moved += 1
      expect(offLine(scene, after, 'w'), JSON.stringify([a, b, scene.walls.w])).toBeLessThanOrEqual(1.5)
    }
    expect(moved).toBeGreaterThan(3000)
  }, 60_000)

  test('줄이면 가로질러 이어진 벽에서 떨어지는 끝은 그대로 둔다', () => {
    const scene = build(['long', p(3000, 3000), p(3000, -10)], ['across', p(0, 0), p(4000, 0), 20])
    expect(drawOver(scene, p(3000, 30), p(5000, 30)).walls.long).toEqual(scene.walls.long)
  })

  test('새 벽에 통째로 묻힌 짧은 벽은 길이가 0이 되지 않는다', () => {
    const scene = build(['stub', p(1000, -30), p(1000, 40)], ['inner', p(2000, 20), p(2300, 30)])
    const after = drawOver(scene, p(0, 0), p(5000, 0))
    for (const { start, end } of Object.values(after.walls)) expect(distance(start, end)).toBeGreaterThan(1)
    expect(validateScene(after).filter((i) => i.code !== 'OPEN_END')).toEqual([])
  })
})

describe('문·창을 가로지르는 벽', () => {
  const blocked = (scene: Scene) => validateScene(scene).filter((i) => i.code === 'OPENING_BLOCKED')
  const host: Spec = ['host', p(0, 0), p(6000, 0)]
  const withDoor = (...walls: Spec[]) => opening(build(host, ...walls), 'door', 'host', p(3000, 0))

  test('가로지르는 벽, 자리에 닿는 벽, 바짝 붙어 가리는 벽을 알린다', () => {
    expect(blocked(withDoor(['x', p(3000, -1000), p(3000, 1000)]))).toEqual([{
      code: 'OPENING_BLOCKED', severity: 'warning', targets: [{ kind: 'openings', id: 'door' }, { kind: 'walls', id: 'x' }],
    }])
    for (const x of [
      ['x', p(2600, 0), p(2600, 1000)], ['x', p(3000, 45), p(3000, 1000)], ['x', p(3400, 50), p(3400, 1000)],
      ['x', p(2000, 100), p(4000, 100)], ['x', p(2000, -1000), p(4000, 1000)], ['x', p(3000, 100), p(4000, 100)],
    ] as Spec[]) expect(blocked(withDoor(x)), JSON.stringify(x)).toHaveLength(1)
  })

  test('옆에 닿은 벽, 떨어진 벽, 다른 층의 벽은 알리지 않는다', () => {
    for (const x of [
      ['x', p(2550, 0), p(2550, 1000)], ['x', p(3450, -1000), p(3450, 1000)], ['x', p(3000, 60), p(3000, 1000)],
      ['x', p(2000, 110), p(4000, 110)], ['x', p(0, 100), p(2550, 100)], ['x', p(6000, 0), p(8000, 0)],
    ] as Spec[]) expect(blocked(withDoor(x)), JSON.stringify(x)).toEqual([])
    // 벽 끝까지 붙인 문과 45도로 꺾인 모서리
    const corner = opening(build(host, ['x', p(0, 0), p(2000, 2000)], ['y', p(0, 0), p(0, -2000)]), 'door', 'host', p(450, 0))
    expect(blocked(corner)).toEqual([])
    let upstairs = withDoor()
    upstairs = applyChanges(upstairs, addEntity(upstairs, 'levels', { id: 'M', name: '2층', elevation: 3000, ceilingHeight: 2400 }))
    upstairs = applyChanges(upstairs, addEntity(upstairs, 'walls', { id: 'x', levelId: 'M', start: p(3000, -500), end: p(3000, 500), thickness: 100 }))
    expect(blocked(upstairs)).toEqual([])
  })

  test('비스듬한 벽은 만나는 곳이 자리 밖이어도 몸통이 자리를 크게 가리면 알린다', () => {
    const thick: Spec = ['host', p(0, 0), p(6000, 0), 300]
    for (const x of [['x', p(1843, 310), p(4749, -1146), 300], ['x', p(3000, -97), p(6145, 518), 300]] as Spec[]) {
      expect(blocked(opening(build(thick, x), 'door', 'host', p(3000, 0))), JSON.stringify(x)).toHaveLength(1)
    }
    // 두께 100인 벽이 30도로 만나는 모서리에 붙인 문은 190mm쯤 가려진다.
    const corner = build(host, ['x', p(0, 0), p(2598, 1500)])
    expect(blocked(opening(corner, 'door', 'host', p(450, 0)))).toHaveLength(1)
    expect(blocked(opening(corner, 'door', 'host', p(500, 0)))).toEqual([])
  })

  test('창 아래까지만 오는 낮은 벽과, 같은 자리에 문이 난 나란한 벽은 막지 않는다', () => {
    const low: Spec = ['x', p(2000, 100), p(4000, 100), 100, 900]
    const window = (scene: Scene) => opening(scene, 'window', 'host', p(3000, 0), { kind: 'window', height: 1200, sillHeight: 900 })
    expect(blocked(window(build(host, low)))).toEqual([])
    expect(blocked(window(build(host, [...low.slice(0, 4), 901] as unknown as Spec)))).toHaveLength(1)
    const double = withDoor(['x', p(2000, 100), p(4000, 100)])
    expect(blocked(opening(double, 'other', 'x', p(3000, 100)))).toEqual([])
    // 반만 겹치면 두 문이 모두 막힌다.
    expect(blocked(opening(double, 'other', 'x', p(3500, 100)))).toHaveLength(2)
  })

  test('끊긴 참조와 길이 0인 벽에서도 예외가 나지 않고, 예시 집에서는 알리지 않는다', () => {
    expect(blocked(homeScene)).toEqual([])
    const scene = withDoor(['x', p(3000, -10), p(3000, 10)])
    const broken = applyChanges(scene, [
      { type: 'patch', kind: 'walls', id: 'x', set: { end: p(3000, -10) }, unset: [] },
      { type: 'patch', kind: 'openings', id: 'door', set: { position: { wallId: 'none', x: 0, y: 0 } }, unset: [] },
    ])
    expect(blockingWalls(broken, broken.openings.door!)).toEqual([])
    expect(applyChanges(scene, updateEntity(scene, 'walls', 'x', { height: 1 }))).toBeDefined()
  })
})
