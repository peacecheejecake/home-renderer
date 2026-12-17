import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  SceneError, addEntity, applyChanges, bodyOutline, calibrateUnderlay, computeTopology, containsPoint, distance,
  doorSwing, emptyScene, invertChanges, levelTopology, openingOutline, openingSpan, parseScene,
  planToUnderlay, signedArea, underlayToPlan, updateEntity, viewDirection, wallHeight, wallOutline,
  wallSolids, type Opening, type OpeningSpan, type Point, type Underlay, type Wall, type WallSolid,
} from '../src/index.ts'

const pt = (x: number, y: number): Point => ({ x, y })
const expectPoints = (actual: Point[], expected: Point[]) => {
  expect(actual).toHaveLength(expected.length)
  actual.forEach((p, i) => expect(distance(p, expected[i]!)).toBeLessThan(1e-6))
}
const wallOf = (start: Point, end: Point, thickness = 100): Wall =>
  ({ id: 'w', levelId: 'L', start, end, thickness })
const openingAt = (at: Point, width: number, sillHeight: number, height: number, extra: Partial<Opening> = {}): Opening =>
  ({ id: 'o', position: { wallId: 'w', ...at }, kind: 'window', width, height, sillHeight, ...extra })

/** 시드가 고정된 무작위 정수 */
function randomizer(seed: number) {
  return (min: number, max: number) => {
    seed = (seed * 48271) % 2147483647
    return min + (seed % (max - min + 1))
  }
}

const underlay: Underlay = {
  imageId: 'image-1', width: 1200, height: 900, position: pt(-300, 200), mmPerPixel: 5.73,
}

describe('평면도 배경', () => {
  const scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', {
    id: 'L', name: '', elevation: 0, ceilingHeight: 2300,
  }))

  it('층에 넣고 빼고 되돌릴 수 있으며, 없는 장면도 유효하다', () => {
    expect(parseScene(JSON.parse(JSON.stringify(homeScene)))).toEqual(homeScene)
    const add = updateEntity(scene, 'levels', 'L', { underlay })
    const withUnderlay = applyChanges(scene, add)
    expect(parseScene(JSON.parse(JSON.stringify(withUnderlay))).levels.L!.underlay).toEqual(underlay)
    expect(applyChanges(withUnderlay, invertChanges(scene, add))).toEqual(scene)
    expect(applyChanges(withUnderlay, updateEntity(withUnderlay, 'levels', 'L', { underlay: undefined })).levels.L)
      .not.toHaveProperty('underlay')
  })

  it.each([
    { mmPerPixel: 0 }, { mmPerPixel: Infinity }, { opacity: 0.5 }, { width: 0 }, { height: 1.5 },
    { imageId: '' }, { position: pt(0.5, 0) }, { rotation: 0 },
  ])('잘못된 값 %j은 거절한다', (wrong) => {
    expect(() => updateEntity(scene, 'levels', 'L', { underlay: { ...underlay, ...wrong } })).toThrow(SceneError)
  })

  it('픽셀과 평면 좌표를 서로 바꾼다', () => {
    const image = { position: pt(1000, -500), mmPerPixel: 4 }
    expect(underlayToPlan(image, pt(0, 0))).toEqual(pt(1000, -500))
    expect(underlayToPlan(image, pt(10, 20.5))).toEqual(pt(1040, -418))
    expect(planToUnderlay(image, pt(1040, -418))).toEqual(pt(10, 20.5))
  })

  it('축척을 맞추면 두 점의 거리가 입력과 같고 첫 점은 제자리에 있다', () => {
    const random = randomizer(7)
    for (let i = 0; i < 500; i++) {
      const before = { ...underlay, position: pt(random(-9000, 9000), random(-9000, 9000)), mmPerPixel: random(1, 900) / 50 }
      const a = pt(random(0, 1200) + 0.25, random(0, 900))
      const b = pt(random(0, 1200), random(0, 900))
      const real = random(100, 20000)
      const after = calibrateUnderlay(before, a, b, real)
      expect(distance(underlayToPlan(after, a), underlayToPlan(after, b))).toBeCloseTo(real, 6)
      const [was, is] = [underlayToPlan(before, a), underlayToPlan(after, a)]
      expect(Math.abs(was.x - is.x)).toBeLessThan(0.5 + 1e-6)
      expect(Math.abs(was.y - is.y)).toBeLessThan(0.5 + 1e-6)
      expect(after).toEqual({ ...before, position: after.position, mmPerPixel: after.mmPerPixel })
      updateEntity(scene, 'levels', 'L', { underlay: after })
    }
  })

  it.each<[string, Point, Point, number]>([
    ['같은 두 점', pt(5, 5), pt(5, 5), 1000],
    ['거리 0', pt(0, 0), pt(5, 5), 0],
    ['음수 거리', pt(0, 0), pt(5, 5), -10],
    ['무한한 거리', pt(0, 0), pt(5, 5), Infinity],
    ['숫자가 아닌 거리', pt(0, 0), pt(5, 5), NaN],
    ['숫자가 아닌 좌표', pt(NaN, 0), pt(5, 5), 1000],
    ['무한한 좌표', pt(0, 0), pt(Infinity, 5), 1000],
    ['범위를 벗어나는 축척', pt(0, 0), pt(1e-9, 0), 1000],
    ['범위를 벗어나는 위치', pt(1e6, 0), pt(1e6 + 1, 0), 9999],
  ])('축척 입력이 %s이면 거절한다', (_, a, b, real) => {
    expect(() => calibrateUnderlay(underlay, a, b, real)).toThrow(SceneError)
  })
})

describe('시선 방향', () => {
  it.each([
    [0, 0, { x: 0, y: -1, elevation: 0 }],
    [90, 0, { x: 1, y: 0, elevation: 0 }],
    [180, 0, { x: 0, y: 1, elevation: 0 }],
    [270, 0, { x: -1, y: 0, elevation: 0 }],
    [-90, 0, { x: -1, y: 0, elevation: 0 }],
    [450, 0, { x: 1, y: 0, elevation: 0 }],
    [0, 90, { x: 0, y: 0, elevation: 1 }],
    [0, -90, { x: 0, y: 0, elevation: -1 }],
  ])('heading %d, pitch %d', (heading, pitch, expected) => {
    expect(viewDirection({ heading, pitch })).toEqual(expected)
  })

  it('비스듬한 방향도 단위 벡터다', () => {
    const { x, y, elevation } = viewDirection({ heading: 30, pitch: 45 })
    expect(x).toBeCloseTo(0.5 * Math.SQRT1_2)
    expect(y).toBeCloseTo(-(Math.sqrt(3) / 2) * Math.SQRT1_2)
    expect(elevation).toBeCloseTo(Math.SQRT1_2)
  })
})

describe('벽의 모양', () => {
  const wall = wallOf(pt(0, 0), pt(4000, 0))
  const boxes = (solids: WallSolid[]) =>
    solids.map((s) => [s.offset, s.offset + s.width, s.bottom, s.top]).sort((a, b) => a[0]! - b[0]! || a[2]! - b[2]!)

  it('벽 높이는 벽의 값, 없으면 천장고를 따른다', () => {
    const living = homeScene.walls['wall-top']!
    expect(wallHeight(homeScene, living)).toBe(2300)
    expect(wallHeight(homeScene, { ...living, height: 1200 })).toBe(1200)
    expect(wallHeight(homeScene, { ...living, levelId: 'none' })).toBeUndefined()
  })

  it('외곽선은 왼쪽 면에서 시작하고 넓이가 양수다', () => {
    expectPoints(wallOutline(wall), [pt(0, -50), pt(4000, -50), pt(4000, 50), pt(0, 50)])
    expectPoints(wallOutline(wallOf(pt(0, 0), pt(0, 1000))), [pt(50, 0), pt(50, 1000), pt(-50, 1000), pt(-50, 0)])
    expect(signedArea(wallOutline(wallOf(pt(10, 20), pt(-300, -400))))).toBeGreaterThan(0)
    expect(wallOutline(wallOf(pt(1, 1), pt(1, 1)))).toEqual([])
    expectPoints(openingOutline(wall, openingAt(pt(1000, 30), 500, 0, 1)), [pt(750, -50), pt(1250, -50), pt(1250, 50), pt(750, 50)])
  })

  it('문·창이 없으면 벽 전체가 한 덩어리다', () => {
    expect(wallSolids(wall, 2300, [])).toEqual([
      { offset: 0, width: 4000, start: pt(0, 0), end: pt(4000, 0), bottom: 0, top: 2300 },
    ])
  })

  it('창 둘레의 네 부분을 남기고 다른 벽의 창은 무시한다', () => {
    const other = openingAt(pt(3000, 0), 500, 0, 2000, { position: { wallId: 'x', x: 3000, y: 0 } })
    expect(boxes(wallSolids(wall, 2300, [openingAt(pt(1000, 0), 1000, 900, 1200), other]))).toEqual([
      [0, 500, 0, 2300], [500, 1500, 0, 900], [500, 1500, 2100, 2300], [1500, 4000, 0, 2300],
    ])
  })

  it('벽 끝과 높이를 벗어난 부분은 무시한다', () => {
    const holes = [openingAt(pt(0, 0), 1000, 0, 9000), openingAt(pt(4000, 0), 1000, 900, 9000), openingAt(pt(9000, 0), 100, 0, 100), openingAt(pt(2000, 0), 100, 5000, 100)]
    expect(boxes(wallSolids(wall, 2300, holes))).toEqual([[500, 3500, 0, 2300], [3500, 4000, 0, 900]])
    expect(wallSolids(wall, 2300, [openingAt(pt(2000, 0), 9000, 0, 9000)])).toEqual([])
  })

  it('무작위 문·창에서 벽의 모든 지점이 문·창 밖일 때만 정확히 한 부분에 속한다', () => {
    const random = randomizer(42)
    for (let i = 0; i < 300; i++) {
      const holes = Array.from({ length: random(1, 5) }, () =>
        openingAt(pt(random(-2, 12), 0), random(1, 8), random(0, 10), random(1, 10)))
      const solids = wallSolids(wallOf(pt(0, 0), pt(10, 0)), 10, holes)
      for (let x = 0.5; x < 10; x++) {
        for (let z = 0.5; z < 10; z++) {
          const open = holes.some((o) => {
            const from = o.position.x - Math.ceil(o.width / 2)
            return x > from && x < from + o.width && z > o.sillHeight && z < o.sillHeight + o.height
          })
          const count = solids.filter((s) => x > s.offset && x < s.offset + s.width && z > s.bottom && z < s.top).length
          expect(count).toBe(open ? 0 : 1)
        }
      }
    }
  })

  it('기울어진 벽에서 맞닿은 창 사이와 벽 양 끝에 얇은 벽이 남지 않는다', () => {
    const random = randomizer(3)
    const widest = { head: 0, between: 0, tail: 0 }
    for (let i = 0; i < 5000; i++) {
      const end = pt(random(1500, 4000), random(1500, 4000))
      const slanted = wallOf(pt(0, 0), end)
      const length = distance(slanted.start, end)
      const at = (t: number) => pt(Math.round((end.x * t) / length), Math.round((end.y * t) / length))
      // 벽의 시작에 닿은 창, 그 창에 맞닿은 창, 벽의 끝에 닿은 창
      const [a, b, c] = [random(300, 600), random(300, 600), random(300, 600)]
      const holes = [
        openingAt(at(length - c + Math.ceil(c / 2)), c, 900, 900),
        openingAt(at(a + Math.ceil(b / 2)), b, 900, 900),
        openingAt(at(Math.ceil(a / 2)), a, 900, 900),
      ]
      const [last, middle, first] = holes.map((o) => openingSpan(slanted, o)) as [OpeningSpan, OpeningSpan, OpeningSpan]
      widest.head = Math.max(widest.head, first.offset)
      widest.between = Math.max(widest.between, middle.offset - first.offset - a)
      widest.tail = Math.max(widest.tail, length - last.offset - c)

      const solids = wallSolids(slanted, 2300, holes)
      for (const s of solids) {
        expect(s.width).toBeGreaterThan(0)
        expect(distance(s.start, s.end)).toBeCloseTo(s.width, 6)
      }
      // 창이 없는 곳은 둘째와 셋째 창 사이뿐이다.
      const full = solids.filter((s) => s.bottom === 0 && s.top === 2300)
      if (last.offset > middle.offset + b + 2) {
        expect(full).toHaveLength(1)
        expect(full[0]!.offset).toBeCloseTo(middle.offset + b, 6)
      }
    }
    // 세 곳 모두 실제로 틈이 벌어진 경우를 검사했다.
    expect(widest.between).toBeGreaterThan(1)
    expect(widest.head).toBeGreaterThan(0.5)
    expect(widest.tail).toBeGreaterThan(0.5)
  })

  it('맞닿은 창 사이가 반올림으로 1.3mm 벌어져도 메운다', () => {
    const slanted = wallOf(pt(0, 0), pt(3124, 3175))
    const solids = wallSolids(slanted, 2300, [openingAt(pt(306, 311), 659, 900, 900), openingAt(pt(800, 813), 747, 900, 900)])
    expect(solids.filter((s) => s.top - s.bottom === 2300)).toHaveLength(2)
    expect(Math.min(...solids.map((s) => s.width))).toBeGreaterThan(100)
  })

  it('수평 벽에서 창 사이의 1mm 간격은 남긴다', () => {
    const solids = wallSolids(wall, 2300, [openingAt(pt(500, 0), 1000, 0, 2300), openingAt(pt(1501, 0), 1000, 0, 2300)])
    expect(boxes(solids)).toEqual([[1000, 1001, 0, 2300], [2001, 4000, 0, 2300]])
  })

  it('비스듬한 일직선 벽에는 모서리 조각이 없고, 꺾인 벽의 조각은 넓이가 양수다', () => {
    const line = (id: string, start: Point, end: Point) => ({ id, start, end, thickness: 100 })
    const joint = pt(427, 103)
    expect(computeTopology([line('a', pt(0, 0), joint), line('b', joint, pt(3416, 824))]).corners).toEqual([])
    const random = randomizer(11)
    for (let i = 0; i < 2000; i++) {
      const step = pt(random(100, 900), random(-900, 900))
      const at = (k: number) => pt(step.x * k, step.y * k)
      expect(computeTopology([line('a', at(0), at(1)), line('b', at(1), at(random(2, 8)))]).corners).toEqual([])
      const bent = computeTopology([line('a', at(0), at(1)), line('b', at(1), pt(random(-2000, 2000), random(1000, 2000)))])
      for (const c of bent.corners) expect(signedArea(c.outline)).toBeGreaterThan(0)
    }
  })

  it('모서리 조각을 더하면 꺾인 벽의 바깥 모서리가 채워진다', () => {
    let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: 'L', name: '', elevation: 0, ceilingHeight: 2300 }))
    for (const [id, start, end] of [['a', pt(0, 0), pt(1000, 0)], ['b', pt(0, 0), pt(0, 1000)]] as const) {
      scene = applyChanges(scene, addEntity(scene, 'walls', { id, levelId: 'L', start, end, thickness: 100 }))
    }
    const { corners } = levelTopology(scene, 'L')
    expect(corners.map((c) => c.wallId).sort()).toEqual(['a', 'b'])
    expect(corners.every((c) => signedArea(c.outline) > 0)).toBe(true)
    expect(corners.reduce((sum, c) => sum + signedArea(c.outline), 0)).toBeCloseTo(2500)
    for (const p of [pt(-40, -45), pt(-45, -40)]) {
      expect(Object.values(scene.walls).some((w) => containsPoint(wallOutline(w), p))).toBe(false)
      expect(corners.filter((c) => containsPoint(c.outline, p))).toHaveLength(1)
    }
  })
})

describe('설비와 배치의 외곽선', () => {
  const body = { position: { x: 1000, y: 2000, elevation: 0 }, size: { width: 600, depth: 200, height: 1 } }
  it('회전하지 않으면 앞면이 아래쪽이다', () => {
    expectPoints(bodyOutline({ ...body, rotation: 0 }), [pt(700, 1900), pt(1300, 1900), pt(1300, 2100), pt(700, 2100)])
  })
  it('시계 방향으로 90도 돌리면 앞면이 왼쪽이다', () => {
    expect(bodyOutline({ ...body, rotation: 90 })).toEqual([pt(1100, 1700), pt(1100, 2300), pt(900, 2300), pt(900, 1700)])
  })
  it('직각이 아니어도 크기와 방향을 지킨다', () => {
    const [a, b, c, d] = bodyOutline({ ...body, rotation: 30 }) as [Point, Point, Point, Point]
    expect(distance(a, b)).toBeCloseTo(600)
    expect(distance(b, c)).toBeCloseTo(200)
    expect((b.y - a.y) / 600).toBeCloseTo(0.5)
    const front = pt((c.x + d.x) / 2, (c.y + d.y) / 2)
    const facing = viewDirection({ heading: 30 + 180, pitch: 0 })
    expectPoints([front], [pt(1000 + 100 * facing.x, 2000 + 100 * facing.y)])
  })
})

describe('여닫이문', () => {
  const wall = wallOf(pt(0, 0), pt(4000, 0))
  const door = (hinge: 'start' | 'end', side: 'left' | 'right') =>
    openingAt(pt(1000, 0), 800, 0, 2100, { kind: 'door', swing: { hinge, side } })

  it.each([
    ['start', 'right', pt(600, 50), pt(1400, 50), pt(600, 850), true],
    ['start', 'left', pt(600, -50), pt(1400, -50), pt(600, -850), false],
    ['end', 'right', pt(1400, 50), pt(600, 50), pt(1400, 850), false],
    ['end', 'left', pt(1400, -50), pt(600, -50), pt(1400, -850), true],
  ] as const)('경첩 %s, 방향 %s', (hinge, side, at, closed, open, clockwise) => {
    const swing = doorSwing(wall, door(hinge, side))!
    expectPoints([swing.hinge, swing.closed, swing.open], [at, closed, open])
    expect(swing).toMatchObject({ radius: 800, clockwise })
  })

  it('기울어진 벽에서도 문짝은 벽과 직각이다', () => {
    const slanted = wallOf(pt(0, 0), pt(-3000, 2000))
    const opening = { ...door('end', 'left'), position: { wallId: 'w', x: -1500, y: 1000 } }
    const { hinge, closed, open } = doorSwing(slanted, opening)!
    expect((closed.x - hinge.x) * (open.x - hinge.x) + (closed.y - hinge.y) * (open.y - hinge.y)).toBeCloseTo(0, 5)
    expect(distance(hinge, open)).toBeCloseTo(800)
    expect(distance(hinge, openingSpan(slanted, opening).end)).toBeCloseTo(50)
  })

  it('예시 집의 침실 문은 침실 안쪽으로 열린다', () => {
    const opening = homeScene.openings['door-bedroom']!
    expect(doorSwing(homeScene.walls['wall-middle']!, opening)!.open.y).toBe(3150 + 645)
  })

  it('여닫이문이 아니거나 열림 방향이 없으면 null이다', () => {
    const { swing: _, ...plain } = door('start', 'left')
    expect(doorSwing(wall, plain)).toBeNull()
    expect(doorSwing(wall, { ...door('start', 'left'), kind: 'sliding-door' })).toBeNull()
    expect(doorSwing(wallOf(pt(0, 0), pt(0, 0)), door('start', 'left'))).toBeNull()
  })
})
