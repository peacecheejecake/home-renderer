import { describe, expect, it } from 'vitest'
import { computeTopology, distance, type Point } from '@home-renderer/scene-core'
import {
  DEFAULT_SCALE_TOLERANCE, checkChains, estimateScale, fixWalls, matchRoomName, roomTypeOfFixture,
  type DimensionReading, type DraftWall,
} from '../../src/recognition/index.ts'

/** 가로 치수. 픽셀 길이 px, 값 mm */
const dim = (id: string, valueMm: number | null, from: number, px: number, extra: Partial<DimensionReading> = {}): DimensionReading => ({
  id, text: valueMm === null ? '' : String(valueMm), valueMm,
  start: { x: from, y: 10 }, end: { x: from + px, y: 10 }, chain: null, role: 'part', confidence: 0.9, ...extra,
})

describe('축척 (FP-5, 기준 1)', () => {
  it('서로 맞는 치수 3개와 틀린 치수 1개면 틀린 치수를 알리고 나머지로 축척을 낸다', () => {
    const result = estimateScale([dim('a', 3000, 0, 300), dim('b', 1500, 0, 151), dim('c', 4200, 0, 419), dim('x', 3400, 0, 240)])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.used).toEqual(['a', 'b', 'c'])
    expect(result.mmPerPixel).toBeCloseTo((3000 + 1500 + 4200) / (300 + 151 + 419), 9)
    expect(result.mismatches).toEqual([{ id: 'x', mmPerPixel: 3400 / 240, expectedMm: Math.round(240 * result.mmPerPixel) }])
  })

  it('틀린 치수의 순서나 크기가 달라도 같은 치수를 골라낸다', () => {
    const good = [dim('a', 3000, 0, 300), dim('b', 1500, 0, 150), dim('c', 4200, 0, 420)]
    for (const bad of [dim('x', 100, 0, 300), dim('x', 90_000, 0, 300), dim('x', 3200, 0, 300)]) {
      for (const order of [[bad, ...good], [...good, bad], [good[0]!, bad, good[1]!, good[2]!]]) {
        const result = estimateScale(order)
        expect(result.ok && result.mismatches.map((m) => m.id)).toEqual(['x'])
      }
    }
  })

  it('치수가 2개 미만이면 제안하지 않는다(few)', () => {
    expect(estimateScale([])).toMatchObject({ ok: false, reason: 'few' })
    expect(estimateScale([dim('a', 3000, 0, 300)])).toMatchObject({ ok: false, reason: 'few' })
    // 가려진 치수와 너무 짧은 치수는 세지 않는다.
    expect(estimateScale([dim('a', 3000, 0, 300), dim('b', null, 0, 300), dim('c', 50, 0, 5)])).toMatchObject({ ok: false, reason: 'few' })
  })

  it('서로 맞지 않으면 제안하지 않는다(disagree)', () => {
    expect(estimateScale([dim('a', 3000, 0, 300), dim('b', 3000, 0, 200)])).toMatchObject({ ok: false, reason: 'disagree' })
    // 맞는 둘이 있어도 과반이 아니면 제안하지 않는다.
    expect(estimateScale([dim('a', 3000, 0, 300), dim('b', 1500, 0, 150), dim('c', 3000, 0, 200), dim('d', 3000, 0, 100)]))
      .toMatchObject({ ok: false, reason: 'disagree' })
    // 크기가 같고 서로 다른 축척의 두 무리는 어느 쪽도 과반이 아니라 고르지 않는다.
    expect(estimateScale([dim('a', 3000, 0, 300), dim('b', 1500, 0, 150), dim('c', 3000, 0, 200), dim('d', 1500, 0, 100)]))
      .toMatchObject({ ok: false, reason: 'disagree' })
  })

  it('허용 차이 경계에 걸려 크기가 같은 무리가 여럿이면 중앙값에 가까운 무리를 고른다(M4-1 실측)', () => {
    // 실측 응답(opus, 3543)과 같은 모양: 축척 후보 7개가 정답(약 5.73)의 0.98~1.04배 안에 있지만 3% 안에서는
    // 양 끝(5.620과 5.935)이 함께 들지 못해 {d0..d5}와 {d1..d6} 두 무리가 6개씩으로 갈린다. 예전 규칙은 축척을 내지 못했다.
    const values = [5620, 5730, 5733, 5751, 5753, 5798, 5935]
    const dims = values.map((v, i) => dim(`d${i}`, v, 0, 1000))
    for (const order of [dims, [...dims].reverse()]) {
      const result = estimateScale(order)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      // 중앙값 5.751에 가까운 쪽은 {d0..d5}(5.731)이고 {d1..d6}(5.783)이 아니다.
      expect([...result.used].sort()).toEqual(['d0', 'd1', 'd2', 'd3', 'd4', 'd5'])
      expect(result.mmPerPixel).toBeCloseTo((5620 + 5730 + 5733 + 5751 + 5753 + 5798) / 6000, 9)
      expect(result.mismatches.map((m) => m.id)).toEqual(['d6'])
    }
    // 크게 틀린 치수가 섞여도 중앙값이 바른 무리 쪽에 있으면 같은 무리를 고른다.
    const noisy = estimateScale([...dims, dim('x', 8000, 0, 1000), dim('y', 12_600, 0, 1000)])
    expect(noisy.ok && [...noisy.used].sort()).toEqual(['d0', 'd1', 'd2', 'd3', 'd4', 'd5'])
  })

  it('기본 허용 차이는 DEFAULT_SCALE_TOLERANCE(3%)다', () => {
    expect(DEFAULT_SCALE_TOLERANCE).toBe(0.03)
    // 3% 안은 맞고, 넘으면 맞지 않는다.
    expect(estimateScale([dim('a', 3000, 0, 300), dim('b', 3080, 0, 300)])).toMatchObject({ ok: true })
    expect(estimateScale([dim('a', 3000, 0, 300), dim('b', 3100, 0, 300)])).toMatchObject({ ok: false, reason: 'disagree' })
    expect(estimateScale([dim('a', 3000, 0, 300), dim('b', 3100, 0, 300)], { tolerance: 0.04 })).toMatchObject({ ok: true })
  })

  it('맞는 치수 2개면 제안한다', () => {
    expect(estimateScale([dim('a', 3000, 0, 300), dim('b', 1500, 0, 150)])).toMatchObject({ ok: true, mmPerPixel: 10 })
  })
})

describe('치수 사슬 (FP-9, 기준 2)', () => {
  const chain = (values: (number | null)[], total: number | null, px = 0.1) => {
    let from = 0
    const parts = values.map((v, i) => {
      const width = (v ?? 2100) * px
      const d = dim(`p${i}`, v, from, width, { chain: 'c' })
      from += width
      return d
    })
    return [dim('t', total, 0, from, { chain: 'c', role: 'total' }), ...parts]
  }

  it('[전체 5400, 1200, ?, 2100]에서 가려진 값 2100을 낸다', () => {
    const [result] = checkChains(chain([1200, null, 2100], 5400), undefined)
    expect(result).toMatchObject({ status: 'computed', axis: 'x', computed: { id: 'p1', valueMm: 2100 } })
    expect(result!.parts!.map((p) => p.valueMm)).toEqual([1200, 2100, 2100])
  })

  it('전체가 가려졌으면 나머지 합으로 낸다', () => {
    expect(checkChains(chain([1200, 2100, 2100], null), undefined)[0]).toMatchObject({ status: 'computed', computed: { id: 't', valueMm: 5400 } })
  })

  it('합이 맞지 않으면 계산하지 않고 알린다', () => {
    expect(checkChains(chain([1200, 2100, 2200], 5400), undefined)[0]).toMatchObject({ status: 'mismatch' })
    expect(checkChains(chain([3200, null, 2200], 5400), undefined)[0]).toMatchObject({ status: 'mismatch' })
    expect(checkChains(chain([1200, null, 2100], 5400), undefined)[0]!.parts).toBeDefined()
    expect(checkChains(chain([3200, null, 2200], 5400), undefined)[0]!.parts).toBeUndefined()
  })

  it('축척을 알면 계산한 값이 도면 길이와 크게 다를 때 계산하지 않는다', () => {
    // 가려진 칸의 픽셀 길이는 210(=2100mm × 0.1)인데 축척 20mm/픽셀이면 4200mm다.
    expect(checkChains(chain([1200, null, 2100], 5400), 20)[0]).toMatchObject({ status: 'mismatch' })
    expect(checkChains(chain([1200, null, 2100], 5400), 10)[0]).toMatchObject({ status: 'computed' })
  })

  it('가려진 값이 둘 이상이거나 전체 없이 가려졌으면 계산할 수 없다', () => {
    expect(checkChains(chain([null, null, 2100], 5400), undefined)[0]).toMatchObject({ status: 'incomplete' })
    expect(checkChains(chain([1200, null, 2100], 5400).slice(1), undefined)[0]).toMatchObject({ status: 'incomplete' })
  })

  it('모두 읽었고 합이 맞으면 ok, 세로 사슬은 axis y다', () => {
    expect(checkChains(chain([1200, 2100, 2100], 5400), undefined)[0]).toMatchObject({ status: 'ok' })
    const vertical = chain([1200, 2100, 2100], 5400).map((d) => ({ ...d, start: { x: 10, y: d.start.x }, end: { x: 10, y: d.end.x } }))
    expect(checkChains(vertical, undefined)[0]).toMatchObject({ status: 'ok', axis: 'y' })
  })
})

describe('벽 보정 (기준 3)', () => {
  const wall = (start: Point, end: Point, thickness = 100): DraftWall => ({ start, end, thickness, confidence: 0.9, sources: [0] })
  const numbered = (walls: DraftWall[]) => walls.map((w, i) => ({ ...w, sources: [i] }))

  it('수평·수직에서 기준 각도 안의 벽은 바로 세우고, 그보다 기운 벽은 그대로 둔다', () => {
    const tilt = (degrees: number) => {
      const r = (degrees * Math.PI) / 180
      return wall({ x: 0, y: 0 }, { x: 4000 * Math.cos(r), y: 4000 * Math.sin(r) })
    }
    const fixed = (w: DraftWall) => fixWalls([w], []).walls[0]!
    expect(fixed(tilt(2)).start.y).toBe(fixed(tilt(2)).end.y)
    expect(fixed(tilt(-2.9)).start.y).toBe(fixed(tilt(-2.9)).end.y)
    expect(fixed(tilt(88)).start.x).toBe(fixed(tilt(88)).end.x)
    const real = fixed(tilt(5))
    expect(real.end.y - real.start.y).toBe(Math.round(4000 * Math.sin((5 * Math.PI) / 180)))
    const diagonal = fixed(tilt(45))
    expect(diagonal.end).toEqual({ x: 2828, y: 2828 })
    // 기준값은 바꿀 수 있다.
    const loose = fixWalls([tilt(5)], [], { straightenDegrees: 6 }).walls[0]!
    expect(loose.start.y).toBe(loose.end.y)
  })

  it('가까운 끝점을 합쳐 방이 닫힌다(모자람, 삐져나옴, ㅜ자 맞닿음)', () => {
    const walls = numbered([
      wall({ x: 30, y: 10 }, { x: 4950, y: -20 }), // 위: 왼쪽 끝이 모자라고 오른쪽 끝이 삐져나옴
      wall({ x: 5040, y: 0 }, { x: 5010, y: 3100 }), // 오른쪽: 위로 모자람, 아래로 삐져나옴
      wall({ x: 5150, y: 3010 }, { x: -60, y: 2990 }), // 아래
      wall({ x: 10, y: 3080 }, { x: -10, y: 120 }), // 왼쪽
      wall({ x: 2500, y: 80 }, { x: 2490, y: 2900 }), // 가운데: 위아래로 모자란 ㅜ자
    ])
    const { walls: fixed } = fixWalls(walls, [])
    const topology = computeTopology(fixed.map((w, i) => ({ id: String(i), start: w.start, end: w.end, thickness: w.thickness })))
    expect(topology.faces).toHaveLength(2)
    expect(topology.openEnds).toEqual([])
    for (const w of fixed) expect(w.start.x === w.end.x || w.start.y === w.end.y).toBe(true)
  })

  it('끝점이 너무 멀면 붙이지 않는다', () => {
    const { walls } = fixWalls(numbered([wall({ x: 0, y: 0 }, { x: 3000, y: 0 }), wall({ x: 3500, y: 300 }, { x: 3500, y: 3000 })]), [])
    const topology = computeTopology(walls.map((w, i) => ({ id: String(i), ...w })))
    expect(topology.openEnds).toHaveLength(4)
  })

  it('한 줄에 놓인 끊긴 벽을 잇고, 같은 벽을 두 번 읽었으면 하나로 합친다', () => {
    const joined = fixWalls(numbered([wall({ x: 0, y: 0 }, { x: 2000, y: 10 }), wall({ x: 2120, y: 20 }, { x: 4000, y: 0 })]), []).walls
    expect(joined).toHaveLength(2)
    expect(joined[0]!.end).toEqual(joined[1]!.start)
    const merged = fixWalls(numbered([wall({ x: 0, y: 0 }, { x: 3000, y: 0 }, 100), wall({ x: 2000, y: 20 }, { x: 5000, y: 20 }, 150)]), []).walls
    expect(merged).toEqual([{ start: { x: 0, y: 10 }, end: { x: 5000, y: 10 }, thickness: 150, confidence: 0.9, sources: [0, 1] }])
  })

  it('보정 뒤 너무 짧은 벽은 버리고 알린다', () => {
    const result = fixWalls(numbered([wall({ x: 0, y: 0 }, { x: 3000, y: 0 }), wall({ x: 1000, y: 1000 }, { x: 1060, y: 1030 })]), [])
    expect(result.walls).toHaveLength(1)
    expect(result.dropped).toEqual([1])
  })

  it('치수 경계 가까이 있는 벽을 그 경계로 옮긴다', () => {
    const { walls } = fixWalls([wall({ x: 2830, y: 0 }, { x: 2830, y: 3000 })], [{ axis: 'x', value: 2800 }, { axis: 'y', value: 2830 }])
    expect(walls[0]!.start.x).toBe(2800)
    expect(fixWalls([wall({ x: 3100, y: 0 }, { x: 3100, y: 3000 })], [{ axis: 'x', value: 2800 }]).walls[0]!.start.x).toBe(3100)
  })

  it('벽이 뒤집히거나 사라지는 쪽으로 끝점을 옮기지 않는다', () => {
    // 짧은 벽의 두 끝이 모두 긴 벽 가까이 있다.
    const { walls } = fixWalls(numbered([wall({ x: 0, y: 0 }, { x: 4000, y: 0 }), wall({ x: 1000, y: 150 }, { x: 1000, y: 180 })]), [], { minLengthMm: 10 })
    const short = walls.find((w) => w.sources.includes(1))!
    expect(short.start).toEqual({ x: 1000, y: 0 })
    expect(distance(short.start, short.end)).toBeGreaterThan(0)
  })
})

describe('방 이름 사전 (RM-4, 기준 5)', () => {
  it('표기 변형을 맞춘다', () => {
    const cases: [string, string][] = [
      ['안방', 'bedroom'], ['침실1', 'bedroom'], ['침실 2', 'bedroom'], ['욕실 2', 'bathroom'], ['욕실2', 'bathroom'],
      ['드레스 룸', 'dressing'], ['드레스룸', 'dressing'], ['부부 욕실', 'bathroom'], ['공용욕실(2)', 'bathroom'],
      ['거실', 'living'], ['주방/식당', 'kitchen'], ['주방 및 식당', 'kitchen'], ['발코니 1', 'balcony'], ['현관', 'entrance'],
      ['다용도실', 'utility'], ['실외기실', 'utility'], ['펜트리', 'utility'], ['BED ROOM 3', 'bedroom'], ['Kitchen', 'kitchen'],
      ['PS', 'shaft'], ['방', 'bedroom'], ['방3', 'bedroom'],
    ]
    for (const [text, type] of cases) expect(matchRoomName(text)?.type, text).toBe(type)
  })

  it('사전에 없으면 null이다', () => {
    for (const text of ['ㅋㅋ', '', '  ', 'shade', 'storeroom', 'constructor', '__proto__']) expect(matchRoomName(text), text).toBeNull()
  })

  it('설비 기호가 가리키는 방 종류', () => {
    expect(roomTypeOfFixture('toilet')).toBe('bathroom')
    expect(roomTypeOfFixture('kitchen-sink')).toBe('kitchen')
    expect(roomTypeOfFixture('washbasin')).toBeNull()
  })
})
