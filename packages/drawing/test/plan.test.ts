import { emptyScene, placementGaps, type Scene } from '@home-renderer/scene-core'
import { describe, expect, test } from 'vitest'
import { elevationDrawing, elevationWalls, planDrawing } from '../src/index.ts'
import { furnishedScene } from './furnished.ts'
import { Builder, dims, groupBy, ofType, overlappingTexts, polygonsOf, xs, ys } from './helpers.ts'

const refs = (d: ReturnType<typeof planDrawing>, kind: string) =>
  new Set(d.shapes.flatMap((s) => (s.type !== 'dimension' && s.ref?.kind === kind ? [s.ref.id] : [])))

/** 표마다 키 순서를 뒤집은 같은 장면 */
function reversed(scene: Scene): Scene {
  const out = { ...scene } as Record<string, unknown>
  for (const [key, value] of Object.entries(scene)) {
    if (typeof value === 'object' && value !== null) out[key] = Object.fromEntries(Object.entries(value).reverse())
  }
  return out as unknown as Scene
}

describe('평면도', () => {
  test('층 전체: 모든 방, 벽, 문·창, 설비, 가구를 그리고 이름을 넣는다', () => {
    const d = planDrawing(furnishedScene)
    expect(d.kind).toBe('plan')
    expect(d.notices).toEqual([])
    expect(refs(d, 'walls').size).toBe(Object.keys(furnishedScene.walls).length)
    expect(refs(d, 'openings').size).toBe(Object.keys(furnishedScene.openings).length)
    expect(refs(d, 'placements').size).toBe(Object.keys(furnishedScene.placements).length)
    expect(refs(d, 'fixtures').size).toBe(Object.keys(furnishedScene.fixtures).length)
    const names = ofType(d, 'text').filter((t) => t.layer === 'name').map((t) => t.text)
    for (const room of Object.values(furnishedScene.rooms)) expect(names).toContain(room.name)
    expect(names).toContain('3인 소파')
    // 깔개는 이름을 넣지 않는다.
    expect(names).not.toContain('러그')
    // 전체 범위 치수: 벽 바깥 면 기준 7600 × 6400
    expect(dims(d).map((x) => x.value).sort()).toEqual([6400, 7600])
    expect(ofType(d, 'text').find((t) => t.layer === 'note')!.text).toContain('바깥 면')
    expect(overlappingTexts(d)).toEqual([])
  })

  test('방 하나: 둘러싼 벽과 그 문·창은 잘리지 않고, 옆방의 가구는 들어오지 않는다', () => {
    const d = planDrawing(furnishedScene, { roomId: 'room-living' })
    expect(d.title).toBe('거실 평면도')
    // 거실의 서쪽 벽은 침실까지 이어진 한 벽이다. 거실에 닿은 구간과 모서리까지만 그린다.
    const left = polygonsOf(d, 'wall-left').flatMap((p) => p.outline)
    expect(ys(left)).toEqual([0, 3150])
    expect(refs(d, 'walls')).toEqual(new Set(['wall-left', 'wall-middle', 'wall-top']))
    const walls = ofType(d, 'polygon').filter((p) => p.layer === 'wall').flatMap((p) => p.outline)
    expect(xs(walls)).toEqual([-50, 2720])
    expect(ys(walls)).toEqual([-50, 3150])
    // 거실과 침실 사이 벽(wall-middle)의 문은 주방·침실 쪽에 있으므로 넣지 않는다.
    expect(refs(d, 'openings')).toEqual(new Set(['window-living']))
    expect(refs(d, 'placements')).toEqual(new Set(['sofa', 'shelf', 'armchair', 'rug']))
    expect(refs(d, 'fixtures')).toEqual(new Set())
    expect(refs(d, 'dividers')).toEqual(new Set(['divider-living-kitchen']))
    const names = ofType(d, 'text').filter((t) => t.layer === 'name').map((t) => t.text)
    expect(names).not.toContain('침대')
    expect(names).not.toContain('침실')
    expect(overlappingTexts(d)).toEqual([])
  })

  test('방 하나: 방에 걸친 문은 잘리지 않게 끝까지 그리고, 벽도 그 문 끝까지 그린다', () => {
    // 위쪽 벽은 x 0~4000이고, A와 B를 x 2000의 경계선이 나눈다. 문은 x 1800~2600에 걸쳐 있다.
    const scene = new Builder()
      .wall('top', 0, 0, 4000, 0).wall('right', 4000, 0, 4000, 3000).wall('bottom', 4000, 3000, 0, 3000).wall('left', 0, 3000, 0, 0)
      .opening('door', 'top', 1800, 800, { kind: 'door', height: 2100, sillHeight: 0, swing: { hinge: 'start', side: 'right' } })
      .opening('far', 'top', 3000, 600)
      .room('A', 1000, 1500).room('B', 3000, 1500).build()
    scene.dividers.d = { id: 'd', levelId: 'L', start: { x: 2000, y: 0 }, end: { x: 2000, y: 3000 } }
    const d = planDrawing(scene, { roomId: 'A' })
    expect(d.notices).toEqual([])
    expect(refs(d, 'openings')).toEqual(new Set(['door']))
    expect(xs(polygonsOf(d, 'door').flatMap((p) => p.outline))).toEqual([1800, 2600])
    expect(xs(polygonsOf(d, 'top').flatMap((p) => p.outline))).toEqual([0, 2600])
    // 오른쪽 벽은 A에 닿지 않는다.
    expect(polygonsOf(d, 'right')).toEqual([])
    expect(refs(planDrawing(scene, { roomId: 'B' }), 'openings')).toEqual(new Set(['door', 'far']))
  })

  test('좁은 방의 이름은 세로로 쓰거나 빼내서 벽을 덮지 않는다', () => {
    const scene = new Builder()
      .box('a', 0, 0, 3000, 3000).wall('cut', 400, 0, 400, 3000).wall('cut2', 400, 2600, 0, 2600)
      .room('wide', 1700, 1500, '넓은 방').room('narrow', 200, 1300, '설비 공간 2').room('tiny', 200, 2800, '아주 작은 창고').build()
    const d = planDrawing(scene)
    const name = (text: string) => ofType(d, 'text').find((t) => t.text === text)!
    expect(name('넓은 방')).toMatchObject({ angle: 0, at: { x: 1700, y: 1500 } })
    expect(name('넓은 방').leader).toBeUndefined()
    // 안쪽 폭 300에는 가로로 들어가지 않고, 높이 2500에는 세로로 들어간다.
    expect(name('설비 공간 2').angle).toBe(-90)
    expect(name('설비 공간 2').width).toBeLessThan(2500)
    expect(name('설비 공간 2').leader).toBeUndefined()
    // 안쪽 300 × 300에는 어떻게도 들어가지 않으므로 지시선으로 빼낸다.
    expect(name('아주 작은 창고').leader).toBeDefined()
    expect(overlappingTexts(d)).toEqual([])
  })

  test('방 하나의 치수는 안목 기준이며 문·창으로 나눈 치수의 합이 전체와 같다', () => {
    const d = planDrawing(furnishedScene, { roomId: 'room-living' })
    expect(ofType(d, 'text').find((t) => t.layer === 'note')!.text).toContain('안목')
    // 서쪽 벽: 안쪽 면 y 50~3050, 창 y 590~2590
    const west = dims(d).filter((x) => x.start.x === x.end.x && x.start.x < 0)
    const rows = groupBy(west, (x) => x.start.x)
    expect([...rows.values()].map((r) => r.map((x) => x.value))).toEqual(
      expect.arrayContaining([[3000], expect.arrayContaining([540, 2000, 460])]),
    )
    for (const room of Object.values(furnishedScene.rooms)) {
      const plan = planDrawing(furnishedScene, { roomId: room.id })
      expect(plan.notices).toEqual([])
      expect(overlappingTexts(plan)).toEqual([])
      // 같은 변의 줄들: 한 줄짜리 전체와, 나눈 줄의 합이 같다.
      const across = (x: (typeof plan.shapes)[number] & { type: 'dimension' }, p: { x: number; y: number }) => {
        const length = Math.hypot(x.end.x - x.start.x, x.end.y - x.start.y)
        return Math.round((-p.x * (x.end.y - x.start.y) + p.y * (x.end.x - x.start.x)) / length)
      }
      const byEdge = groupBy(dims(plan), (x) => `${Math.round(Math.atan2(x.end.y - x.start.y, x.end.x - x.start.x) * 1000)},${across(x, x.from)}`)
      expect(byEdge.size).toBeGreaterThan(0)
      for (const group of byEdge.values()) {
        const lines = groupBy(group, (x) => across(x, x.start))
        const sums = [...lines.values()].map((line) => line.reduce((sum, x) => sum + x.value, 0))
        expect(new Set(sums).size).toBe(1)
      }
    }
  })

  test('방 하나에서 가구와 벽·가구 사이 간격 치수를 켜고 끈다', () => {
    // 방 안쪽 x 50~3950, y 50~2950. 책상(x 400~1600)과 의자(x 1900~2200) 사이는 300이다.
    const scene = new Builder().box('a', 0, 0, 4000, 3000).room('A', 2000, 1500, '작은 방')
      .furniture('desk', 1000, 400, { width: 1200, depth: 600, height: 750 }, { name: '책상' })
      .furniture('chair', 2050, 400, { width: 300, depth: 300, height: 450 }, { name: '의자' })
      .build()
    const off = planDrawing(scene, { roomId: 'A' })
    const on = planDrawing(scene, { roomId: 'A', gaps: true })
    const gaps = (d: typeof on) => dims(d).filter((x) => !dims(off).some((y) => y.from.x === x.from.x && y.from.y === x.from.y && y.to.x === x.to.x && y.to.y === x.to.y))
    expect(gaps(off)).toEqual([])
    const values = gaps(on).map((x) => x.value).sort((a, b) => a - b)
    // 간격 치수는 placementGaps가 내놓은 선과 하나씩 맞는다.
    const expected = new Set<string>()
    for (const p of Object.values(scene.placements)) {
      for (const g of placementGaps(scene, p)) {
        if (g.distance && !g.overlap) expected.add([g.from, g.to].map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).sort().join('|'))
      }
    }
    // 책상 오른쪽과 의자 왼쪽은 같은 선이라 한 번만 넣는다.
    expect(values).toContain(300)
    expect(values.filter((v) => v === 300)).toHaveLength(1)
    expect(gaps(on)).toHaveLength(expected.size)
    for (const x of gaps(on)) {
      expect(x.value).toBe(Math.round(Math.hypot(x.to.x - x.from.x, x.to.y - x.from.y)))
    }
    expect(overlappingTexts(on)).toEqual([])
    // 치수를 끄거나 층 전체를 그리면 넣지 않는다.
    expect(dims(planDrawing(scene, { roomId: 'A', gaps: true, dimensions: false }))).toEqual([])
    expect(dims(planDrawing(scene, { gaps: true }))).toEqual(dims(planDrawing(scene)))
  })

  test('간격 치수는 가벽이나 트인 곳 너머 다른 방의 것까지 잰 것을 넣지 않는다', () => {
    const plain = planDrawing(furnishedScene, { roomId: 'room-living' })
    const d = planDrawing(furnishedScene, { roomId: 'room-living', gaps: true })
    const added = dims(d).length - dims(plain).length
    expect(added).toBeGreaterThan(0)
    // 거실 영역 x 50~2620(가벽 x 2620)을 넘는 치수가 없다.
    for (const x of dims(d)) expect(Math.max(x.from.x, x.to.x)).toBeLessThanOrEqual(2622)
    expect(overlappingTexts(d)).toEqual([])
  })

  test('이름과 치수를 각각 끄고 켠다', () => {
    const noNames = planDrawing(furnishedScene, { roomId: 'room-bedroom', names: false })
    expect(ofType(noNames, 'text').filter((t) => t.layer === 'name')).toEqual([])
    expect(dims(noNames).length).toBeGreaterThan(0)
    const noDims = planDrawing(furnishedScene, { roomId: 'room-bedroom', dimensions: false })
    expect(dims(noDims)).toEqual([])
    expect(ofType(noDims, 'text').filter((t) => t.layer === 'note')).toEqual([])
    expect(ofType(noDims, 'text').map((t) => t.text)).toEqual(expect.arrayContaining(['침실', '침대']))
  })

  test('축척에 따라 글자와 선의 실제 크기가 바뀐다', () => {
    const at50 = planDrawing(furnishedScene, { roomId: 'room-living' })
    const at100 = planDrawing(furnishedScene, { roomId: 'room-living', scale: 100 })
    const size = (d: typeof at50) => ofType(d, 'text').find((t) => t.text === '거실')!.size
    expect(size(at100)).toBe(size(at50) * 2)
    expect(overlappingTexts(at100)).toEqual([])
  })
})

describe('같은 장면이면 같은 결과', () => {
  test('평면도와 입면도가 요소를 넣은 순서와 관계없이 같다', () => {
    const shuffled = reversed(furnishedScene)
    const roundTrip = JSON.parse(JSON.stringify(furnishedScene)) as Scene
    for (const options of [{}, { roomId: 'room-living' }, { roomId: 'room-kitchen' }]) {
      const d = planDrawing(furnishedScene, options)
      expect(planDrawing(furnishedScene, options)).toEqual(d)
      expect(planDrawing(shuffled, options)).toEqual(d)
      expect(planDrawing(roundTrip, options)).toEqual(d)
    }
    for (const roomId of ['room-living', 'room-kitchen', 'room-bedroom']) {
      const walls = elevationWalls(furnishedScene, roomId)
      expect(elevationWalls(shuffled, roomId)).toEqual(walls)
      for (const { wallId, side } of walls) {
        const d = elevationDrawing(furnishedScene, { roomId, wallId, side })
        expect(elevationDrawing(shuffled, { roomId, wallId, side })).toEqual(d)
        expect(JSON.parse(JSON.stringify(d))).toEqual(d)
        expect(overlappingTexts(d)).toEqual([])
      }
    }
  })

  test('캔버스가 없는 Node에서 만든다', () => {
    expect(typeof document).toBe('undefined')
    expect(typeof OffscreenCanvas).toBe('undefined')
    expect(planDrawing(furnishedScene).shapes.length).toBeGreaterThan(0)
  })
})

describe('평면도를 그릴 수 없는 경우', () => {
  test('빈 장면, 없는 층·방, 닫히지 않은 방을 오류 없이 알린다', () => {
    expect(planDrawing(emptyScene())).toMatchObject({ shapes: [], bounds: null, notices: [{ code: 'EMPTY_SCENE' }] })
    const onlyLevel = new Builder().build()
    expect(planDrawing(onlyLevel).notices).toEqual([expect.objectContaining({ code: 'EMPTY_SCENE' })])
    expect(planDrawing(furnishedScene, { levelId: 'nope' }).notices).toEqual([expect.objectContaining({ code: 'LEVEL_NOT_FOUND' })])
    expect(planDrawing(furnishedScene, { roomId: 'nope' }).notices).toEqual([expect.objectContaining({ code: 'ROOM_NOT_FOUND' })])

    const open = new Builder().box('a', 0, 0, 3000, 3000).room('A', 1500, 1500).build()
    delete (open.walls as Record<string, unknown>)['a-left']
    expect(planDrawing(open, { roomId: 'A' })).toMatchObject({ shapes: [], notices: [{ code: 'ROOM_NOT_CLOSED', id: 'A' }] })
    // 층 전체는 닫히지 않은 방을 알리고 나머지는 그린다.
    const whole = planDrawing(open)
    expect(whole.notices).toEqual([expect.objectContaining({ code: 'ROOM_NOT_CLOSED', id: 'A' })])
    expect(refs(whole, 'walls').size).toBe(3)
    expect(ofType(whole, 'text').some((t) => t.text === 'A')).toBe(true)
  })

  test('사본이 없는 가구를 상자로 그리고 알린다', () => {
    const scene = { ...furnishedScene, furnitureVersions: {} }
    const d = planDrawing(scene, { roomId: 'room-bedroom' })
    expect(d.notices).toEqual([expect.objectContaining({ code: 'MISSING_VERSION', id: 'bed' })])
    expect(xs(polygonsOf(d, 'bed')[0]!.outline)).toEqual([950, 2450])
  })
})
