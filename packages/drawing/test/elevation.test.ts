import { describe, expect, test } from 'vitest'
import { elevationDrawing, elevationWalls, type Drawing } from '../src/index.ts'
import { Builder, dims, groupBy, ofType, overlappingTexts, polygonsOf, xs, ys } from './helpers.ts'

/**
 * 위아래 두 방 A(y 0~3000)와 B(y 3000~6000)가 벽 mid를 나눠 쓴다. 벽 중심선 기준이고 두께는 100이다.
 * mid에는 start(x=0)에서 500 떨어진 곳부터 폭 1000의 창이 있다.
 */
function pair(options: { split?: boolean; divideB?: boolean; midHeight?: number } = {}) {
  const b = new Builder()
    .wall('top', 0, 0, 4000, 0).wall('right1', 4000, 0, 4000, 3000).wall('left1', 0, 3000, 0, 0)
    .wall('right2', 4000, 3000, 4000, 6000).wall('bottom', 4000, 6000, 0, 6000).wall('left2', 0, 6000, 0, 3000)
  const height = options.midHeight === undefined ? {} : { height: options.midHeight }
  if (options.split) b.wall('mid-a', 0, 3000, 2000, 3000, height).wall('mid-b', 2000, 3000, 4000, 3000, height)
  else b.wall('mid', 0, 3000, 4000, 3000, height)
  b.room('A', 2000, 1500).room('B', 1000, 4500)
  if (options.divideB) b.wall('b-split', 2000, 3000, 2000, 6000).room('B2', 3000, 4500)
  b.opening('win', options.split ? 'mid-a' : 'mid', 500, 1000)
  return b
}

const refsOf = (d: Drawing) => new Set(ofType(d, 'polygon').flatMap((p) => (p.ref ? [p.ref.id] : [])))
const span = (d: Drawing, id: string) => xs(polygonsOf(d, id).flatMap((p) => p.outline))
const wallWidth = (d: Drawing) => xs(ofType(d, 'polygon').filter((p) => p.layer === 'wall').flatMap((p) => p.outline))

describe('입면도의 좌우와 범위', () => {
  test('방 안에서 벽을 본 좌우로 그리고, 같은 벽을 양쪽 방에서 보면 서로 뒤집힌다', () => {
    const scene = pair().build()
    const fromA = elevationDrawing(scene, { roomId: 'A', wallId: 'mid' })
    const fromB = elevationDrawing(scene, { roomId: 'B', wallId: 'mid' })
    expect(fromA.notices).toEqual([expect.objectContaining({ code: 'NO_FURNITURE' })])
    // A에서는 남쪽을 보므로 오른쪽이 서쪽이다. 벽면은 x 50~3950, 창은 x 500~1500.
    expect(wallWidth(fromA)).toEqual([0, 3900])
    expect(span(fromA, 'win')).toEqual([2450, 3450])
    // B에서는 북쪽을 보므로 오른쪽이 동쪽이다.
    expect(span(fromB, 'win')).toEqual([450, 1450])
    const [a, b] = [span(fromA, 'win'), span(fromB, 'win')]
    expect(3900 - a[1]!).toBe(b[0])
    // 창의 높이: 바닥에서 900~2100. 위쪽이 음수다.
    expect(ys(polygonsOf(fromA, 'win')[0]!.outline)).toEqual([-2100, -900])
  })

  test('나뉜 벽은 이어서 하나로 그린다', () => {
    const scene = pair({ split: true }).build()
    const walls = elevationWalls(scene, 'A')
    const mid = walls.find((w) => w.wallIds.includes('mid-a'))!
    expect(mid.wallIds).toEqual(['mid-a', 'mid-b'])
    expect(mid.length).toBeCloseTo(3900, 6)
    for (const wallId of ['mid-a', 'mid-b']) {
      const d = elevationDrawing(scene, { roomId: 'A', wallId })
      expect(wallWidth(d)).toEqual([0, 3900])
      expect(polygonsOf(d, 'mid-a').length).toBe(1)
      expect(polygonsOf(d, 'mid-b').length).toBe(1)
      expect(span(d, 'win')).toEqual([2450, 3450])
    }
  })

  test('같은 평면이어도 떨어진 벽면은 따로 고르고 따로 그린다', () => {
    // ㄷ자 방: 아래쪽 가운데가 x 1000~2000, y 1500~3000만큼 파여 있다.
    const scene = new Builder()
      .wall('t', 0, 0, 3000, 0).wall('r', 3000, 0, 3000, 3000).wall('br', 3000, 3000, 2000, 3000)
      .wall('nr', 2000, 3000, 2000, 1500).wall('nm', 2000, 1500, 1000, 1500).wall('nl', 1000, 1500, 1000, 3000)
      .wall('bl', 1000, 3000, 0, 3000).wall('l', 0, 3000, 0, 0).room('R', 500, 500)
      .opening('wl', 'bl', 200, 500).opening('wr', 'br', 100, 600)
      .build()
    const walls = elevationWalls(scene, 'R')
    const bottom = walls.filter((w) => w.wallId === 'bl' || w.wallId === 'br')
    expect(bottom.map((w) => [w.wallId, w.wallIds, Math.round(w.length)])).toEqual(
      expect.arrayContaining([['bl', ['bl'], 900], ['br', ['br'], 900]]),
    )
    expect(bottom.length).toBe(2)
    for (const w of bottom) {
      const d = elevationDrawing(scene, { roomId: 'R', wallId: w.wallId, side: w.side, at: w.at })
      expect(wallWidth(d)).toEqual([0, 900])
      expect(refsOf(d)).toEqual(new Set([w.wallId, w.wallId === 'bl' ? 'wl' : 'wr']))
    }
  })

  test('한 벽이 방에 두 군데 닿으면 at으로 벽면을 고른다', () => {
    // 아래 벽 b는 하나이고, 가운데(x 1000~2000)가 방 안쪽으로 파여 방이 b에 두 군데 닿는다.
    const scene = new Builder()
      .wall('t', 0, 0, 3000, 0).wall('r', 3000, 0, 3000, 3000).wall('b', 3000, 3000, 0, 3000).wall('l', 0, 3000, 0, 0)
      .wall('nr', 2000, 3000, 2000, 1500).wall('nm', 2000, 1500, 1000, 1500).wall('nl', 1000, 1500, 1000, 3000)
      .room('R', 500, 500)
      .opening('east', 'b', 200, 500).opening('west', 'b', 2300, 500)
      .build()
    const faces = elevationWalls(scene, 'R').filter((w) => w.wallId === 'b')
    expect(faces.length).toBe(2)
    const drawn = faces.map((w) => {
      const d = elevationDrawing(scene, { roomId: 'R', wallId: 'b', side: w.side, at: w.at })
      expect(wallWidth(d)).toEqual([0, 900])
      return [...refsOf(d)].filter((id) => id === 'east' || id === 'west')
    })
    expect(drawn.flat().sort()).toEqual(['east', 'west'])
    expect(drawn.every((ids) => ids.length === 1)).toBe(true)
  })

  test('다른 방에 닿은 구간은 뺀다', () => {
    const scene = pair({ divideB: true }).build()
    // B는 x 0~2000만 차지한다. 벽면은 x 50~1950이다.
    const fromB = elevationDrawing(scene, { roomId: 'B', wallId: 'mid' })
    expect(wallWidth(fromB)).toEqual([0, 1900])
    expect(span(fromB, 'win')).toEqual([450, 1450])
    const fromB2 = elevationDrawing(scene, { roomId: 'B2', wallId: 'mid' })
    expect(wallWidth(fromB2)).toEqual([0, 1900])
    expect(polygonsOf(fromB2, 'win')).toEqual([])
    // A에서는 B 쪽이 나뉜 것과 관계없이 전체가 보인다.
    expect(wallWidth(elevationDrawing(scene, { roomId: 'A', wallId: 'mid' }))).toEqual([0, 3900])
  })

  test('천장보다 낮은 벽은 제 높이로 그리고 천장선을 따로 긋는다', () => {
    const scene = pair({ midHeight: 1200 }).build()
    scene.openings.win!.sillHeight = 300
    const d = elevationDrawing(scene, { roomId: 'A', wallId: 'mid' })
    expect(ys(polygonsOf(d, 'mid')[0]!.outline)).toEqual([-1200, 0])
    // 창은 벽 높이에서 잘린다.
    expect(ys(polygonsOf(d, 'win')[0]!.outline)).toEqual([-1200, -300])
    const ceiling = ofType(d, 'line').filter((l) => l.layer === 'ceiling')
    expect(ceiling.map((l) => l.points.map((p) => p.y))).toEqual([[-2400, -2400]])
    // 왼쪽 높이 치수는 벽 높이와 천장고를 각각 잰다.
    const vertical = dims(d).filter((x) => x.start.x === x.end.x && x.start.x < 0).map((x) => x.value).sort()
    expect(vertical).toEqual([1200, 2400])
  })
})

describe('입면도의 가구', () => {
  // A 쪽 벽면은 y = 2950이고 방 안쪽이 -y다.
  const face = 2950

  test('벽에서 정한 깊이에 걸친 가구만 그린다', () => {
    const scene = pair()
      .furniture('near', 1000, face - 100 - 300, { width: 800, depth: 600, height: 700 })
      .furniture('far', 2500, face - 1500 - 300, { width: 800, depth: 600, height: 700 })
      // 벽 너머 B의 가구는 벽에 붙어 있어도 그리지 않는다.
      .furniture('behind', 2000, 3050 + 300, { width: 800, depth: 600, height: 700 })
      .build()
    const shallow = elevationDrawing(scene, { roomId: 'A', wallId: 'mid' })
    expect(polygonsOf(shallow, 'near').length).toBe(1)
    expect(polygonsOf(shallow, 'far')).toEqual([])
    expect(polygonsOf(shallow, 'behind')).toEqual([])
    expect(shallow.notices).toEqual([])
    const deep = elevationDrawing(scene, { roomId: 'A', wallId: 'mid', depth: 2000 })
    expect(polygonsOf(deep, 'far').length).toBe(1)
    expect(polygonsOf(deep, 'behind')).toEqual([])
    // 깊이 경계에 딱 걸친 가구도 넣는다: far의 벽 쪽 면은 벽에서 1500.
    expect(polygonsOf(elevationDrawing(scene, { roomId: 'A', wallId: 'mid', depth: 1500 }), 'far').length).toBe(1)
    expect(polygonsOf(elevationDrawing(scene, { roomId: 'A', wallId: 'mid', depth: 1499 }), 'far')).toEqual([])
  })

  test('앞의 가구가 뒤의 가구를 가린다(벽에서 가까운 것부터 그린다)', () => {
    const scene = pair()
      .furniture('front', 2000, face - 700 - 200, { width: 600, depth: 400, height: 500 })
      .furniture('back', 2100, face - 200, { width: 1200, depth: 400, height: 1800 })
      .build()
    const d = elevationDrawing(scene, { roomId: 'A', wallId: 'mid' })
    const order = d.shapes.map((s) => (s.type === 'polygon' ? s.ref?.id : undefined))
    expect(order.indexOf('back')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('front')).toBeGreaterThan(order.indexOf('back'))
    // 이름을 바꿔 id 순서가 반대여도 결과가 같다.
    const swapped = pair()
      .furniture('a-front', 2000, face - 700 - 200, { width: 600, depth: 400, height: 500 })
      .furniture('z-back', 2100, face - 200, { width: 1200, depth: 400, height: 1800 })
      .build()
    const ids = elevationDrawing(swapped, { roomId: 'A', wallId: 'mid' }).shapes
      .map((s) => (s.type === 'polygon' ? s.ref?.id : undefined))
    expect(ids.indexOf('a-front')).toBeGreaterThan(ids.indexOf('z-back'))
  })

  test('벽걸이 가구의 높이와 비스듬히 놓인 가구의 폭이 맞다', () => {
    const scene = pair()
      .furniture('shelf', 1000, face - 150, { width: 800, depth: 300, height: 600 }, { elevation: 1500, version: { mount: 'wall' } })
      .furniture('tilted', 2500, face - 600, { width: 1000, depth: 600, height: 700 }, { rotation: 45 })
      .build()
    const d = elevationDrawing(scene, { roomId: 'A', wallId: 'mid' })
    const shelf = polygonsOf(d, 'shelf')[0]!.outline
    expect(ys(shelf)).toEqual([-2100, -1500])
    // h = -x + 3950
    expect(xs(shelf)).toEqual([2550, 3350])
    const [left, right] = xs(polygonsOf(d, 'tilted')[0]!.outline)
    expect(right! - left!).toBeCloseTo((1000 + 600) / Math.SQRT2, 6)
    expect((left! + right!) / 2).toBeCloseTo(3950 - 2500, 6)
  })

  test('원기둥 부품은 회전한 타원의 폭으로 그린다', () => {
    const edge = (ratio: number) => ({ ratio, mm: 0 })
    const parts = [{ type: 'cylinder' as const, x: [edge(0), edge(1)] as [ReturnType<typeof edge>, ReturnType<typeof edge>], y: [edge(0), edge(1)] as [ReturnType<typeof edge>, ReturnType<typeof edge>], z: [edge(0), edge(1)] as [ReturnType<typeof edge>, ReturnType<typeof edge>] }]
    const at = (rotation: number) => {
      const scene = pair().furniture('drum', 1200, face - 500, { width: 800, depth: 400, height: 500 }, { rotation, version: { parts } }).build()
      const [l, r] = xs(polygonsOf(elevationDrawing(scene, { roomId: 'A', wallId: 'mid' }), 'drum')[0]!.outline)
      // 가운데는 회전과 관계없이 배치의 중심이다(h = -x + 3950).
      expect((l! + r!) / 2).toBeCloseTo(3950 - 1200, 6)
      return r! - l!
    }
    expect(at(0)).toBeCloseTo(800, 6)
    expect(at(90)).toBeCloseTo(400, 6)
    // 60도: 폭 방향 성분 cos60, 깊이 방향 성분 sin60
    expect(at(60)).toBeCloseTo(2 * Math.hypot(400 * 0.5, 200 * Math.sin(Math.PI / 3)), 6)
  })
})

describe('입면도의 문', () => {
  test('여닫이 표시의 꼭짓점이 경첩 쪽에 있다', () => {
    const apex = (hinge: 'start' | 'end', roomId: 'A' | 'B') => {
      const b = pair()
      b.opening('door', 'mid', 2500, 800, { kind: 'door', height: 2100, sillHeight: 0, swing: { hinge, side: 'left' } })
      const d = elevationDrawing(b.build(), { roomId, wallId: 'mid' })
      const [left, right] = xs(polygonsOf(d, 'door')[0]!.outline)
      const line = ofType(d, 'line').find((l) => l.ref?.id === 'door' && l.points.length === 3)!
      return line.points[1]!.x === left ? 'left' : line.points[1]!.x === right ? 'right' : 'none'
    }
    // 벽 mid는 x가 커지는 쪽으로 간다. start 경첩은 x 2500 쪽이다.
    // B에서는 오른쪽이 +x이므로 start가 왼쪽, A에서는 반대다.
    expect(apex('start', 'B')).toBe('left')
    expect(apex('end', 'B')).toBe('right')
    expect(apex('start', 'A')).toBe('right')
    expect(apex('end', 'A')).toBe('left')
  })
})

describe('입면도의 치수', () => {
  test('이어진 치수의 합이 전체와 같다', () => {
    const scene = pair()
      .furniture('a', 1000, 2950 - 250, { width: 733, depth: 500, height: 701 })
      .furniture('b', 2333, 2950 - 250, { width: 457, depth: 500, height: 900 }, { rotation: 7 })
      .build()
    scene.openings.win!.width = 1001
    const d = elevationDrawing(scene, { roomId: 'A', wallId: 'mid' })
    const rows = new Map<number, number[]>()
    for (const x of dims(d).filter((x) => x.start.y === x.end.y)) {
      rows.set(x.start.y, [...(rows.get(x.start.y) ?? []), x.value])
    }
    // 가구 줄, 문·창 줄, 전체
    expect(rows.size).toBe(3)
    for (const values of rows.values()) expect(values.reduce((a, b) => a + b, 0)).toBe(3900)
    for (const x of dims(d)) expect(Number.isInteger(x.value)).toBe(true)
  })

  test('이름과 치수를 각각 끄고 켠다', () => {
    const scene = pair().furniture('sofa', 2000, 2950 - 450, { width: 2000, depth: 900, height: 800 }, { name: '소파' }).build()
    const all = elevationDrawing(scene, { roomId: 'A', wallId: 'mid' })
    expect(ofType(all, 'text').some((t) => t.text === '소파')).toBe(true)
    expect(dims(all).length).toBeGreaterThan(0)
    expect(ofType(all, 'text').some((t) => t.layer === 'note' && t.text.includes('안목'))).toBe(true)
    const noNames = elevationDrawing(scene, { roomId: 'A', wallId: 'mid', names: false })
    expect(ofType(noNames, 'text').some((t) => t.layer === 'name')).toBe(false)
    expect(dims(noNames).length).toBe(dims(all).length)
    const noDims = elevationDrawing(scene, { roomId: 'A', wallId: 'mid', dimensions: false })
    expect(dims(noDims)).toEqual([])
    expect(ofType(noDims, 'text').some((t) => t.layer === 'note')).toBe(false)
    expect(ofType(noDims, 'text').some((t) => t.text === '소파')).toBe(true)
  })

  test('좁은 곳에 몰린 가구의 이름과 치수 글자가 겹치지 않는다', () => {
    const b = pair()
    for (let i = 0; i < 12; i++) {
      b.furniture(`f${i}`, 300 + i * 300, 2950 - 150 - (i % 3) * 100, { width: 120 + i * 7, depth: 300, height: 400 + (i % 4) * 300 }, { name: `아주 긴 이름의 가구 ${i}` })
    }
    const scene = b.build()
    for (const scale of [20, 50, 100]) {
      const d = elevationDrawing(scene, { roomId: 'A', wallId: 'mid', scale })
      expect(overlappingTexts(d)).toEqual([])
      // 줄이거나 빼낸 글자가 있다.
      const texts = ofType(d, 'text')
      expect(texts.some((t) => t.leader) || dims(d).some((x) => x.text.leader || x.text.size < 2 * scale)).toBe(true)
    }
  })
})

describe('입면도를 그릴 수 없는 경우', () => {
  test('닫히지 않은 방, 방에 닿지 않는 벽, 없는 방·벽을 오류 없이 알린다', () => {
    const open = pair().build()
    delete (open.walls as Record<string, unknown>).left1
    expect(elevationDrawing(open, { roomId: 'A', wallId: 'mid' })).toMatchObject({ shapes: [], bounds: null, notices: [{ code: 'ROOM_NOT_CLOSED' }] })
    expect(elevationWalls(open, 'A')).toEqual([])
    const scene = pair().build()
    expect(elevationDrawing(scene, { roomId: 'A', wallId: 'bottom' }).notices).toEqual([expect.objectContaining({ code: 'WALL_NOT_IN_ROOM' })])
    expect(elevationDrawing(scene, { roomId: 'A', wallId: 'nope' }).notices).toEqual([expect.objectContaining({ code: 'WALL_NOT_FOUND' })])
    expect(elevationDrawing(scene, { roomId: 'nope', wallId: 'mid' }).notices).toEqual([expect.objectContaining({ code: 'ROOM_NOT_FOUND' })])
    expect(elevationDrawing(scene, { roomId: 'A', wallId: 'mid', side: 'right' }).notices).toEqual([expect.objectContaining({ code: 'WALL_NOT_IN_ROOM' })])
  })

  test('가구 없는 벽은 벽과 문·창을 그리고 가구가 없다고 알린다', () => {
    const d = elevationDrawing(pair().build(), { roomId: 'A', wallId: 'top' })
    expect(d.notices).toEqual([expect.objectContaining({ code: 'NO_FURNITURE' })])
    expect(polygonsOf(d, 'top').length).toBe(1)
    expect(d.bounds).not.toBeNull()
  })

  test('사본이 없는 가구는 상자로 그리고 알린다', () => {
    const scene = pair().furniture('ghost', 2000, 2700, { width: 500, depth: 500, height: 500 }).build()
    scene.furnitureVersions = {}
    const d = elevationDrawing(scene, { roomId: 'A', wallId: 'mid' })
    expect(d.notices.map((n) => n.code)).toEqual(['MISSING_VERSION'])
    expect(polygonsOf(d, 'ghost').length).toBe(1)
  })

  test('잘못된 깊이와 축척은 거절한다', () => {
    const scene = pair().build()
    expect(() => elevationDrawing(scene, { roomId: 'A', wallId: 'mid', depth: -1 })).toThrow(RangeError)
    expect(() => elevationDrawing(scene, { roomId: 'A', wallId: 'mid', scale: 0 })).toThrow(RangeError)
  })
})

describe('기울어진 벽', () => {
  test('비스듬한 벽도 입면도와 치수를 만든다', () => {
    const scene = new Builder()
      .wall('a', 0, 0, 4000, 0).wall('b', 4000, 0, 4000, 1000).wall('slant', 4000, 1000, 1000, 4000).wall('c', 1000, 4000, 0, 4000)
      .wall('d', 0, 4000, 0, 0).room('R', 1500, 1500)
      .opening('w', 'slant', 1000, 900)
      .furniture('desk', 2400, 1800, { width: 1200, depth: 600, height: 720 }, { rotation: 315 })
      .build()
    const walls = elevationWalls(scene, 'R')
    const slant = walls.find((w) => w.wallId === 'slant')!
    const d = elevationDrawing(scene, { roomId: 'R', wallId: 'slant', side: slant.side })
    expect(d.notices).toEqual([])
    const [left, right] = wallWidth(d)
    expect(right! - left!).toBeCloseTo(slant.length, 6)
    // 벽과 나란히 놓인 책상은 제 폭으로 보인다.
    const [dl, dr] = span(d, 'desk')
    expect(dr! - dl!).toBeCloseTo(1200, 6)
    const [wl, wr] = span(d, 'w')
    expect(wr! - wl!).toBeCloseTo(900, 6)
    const rows = groupBy(dims(d).filter((x) => x.start.y === x.end.y), (x) => x.start.y)
    for (const values of rows.values()) expect(values.reduce((a, x) => a + x.value, 0)).toBe(Math.round(slant.length))
    expect(overlappingTexts(d)).toEqual([])
  })
})
