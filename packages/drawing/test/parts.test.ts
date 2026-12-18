import { describe, expect, test } from 'vitest'
import { chainDimensions } from '../src/dimensions.ts'
import {
  CANVAS_LIMIT, TextLayout, dimensionLines, estimateTextWidth, fitCanvas, readableAngle, type Drawing,
} from '../src/index.ts'
import { overlappingTexts } from './helpers.ts'

describe('이어진 치수', () => {
  const chain = (breaks: number[]) => chainDimensions({
    origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 }, out: { x: 0, y: 1 }, breaks, offset: 300, scale: 50,
    layout: new TextLayout(estimateTextWidth), measure: estimateTextWidth,
  })

  test('실수 경계를 반올림해도 합이 전체와 같고, 0이 되는 구간은 뺀다', () => {
    expect(chain([0, 100.4, 200.8, 301.2]).map((d) => d.value)).toEqual([100, 101, 100])
    expect(chain([0, 0.3, 1000, 1000.2]).map((d) => d.value)).toEqual([1000])
    for (let i = 0; i < 200; i++) {
      const breaks = [0, ...Array.from({ length: 6 }, () => Math.random() * 5000)].sort((a, b) => a - b)
      const shapes = chain(breaks)
      expect(shapes.reduce((sum, d) => sum + d.value, 0)).toBe(Math.round(breaks.at(-1)!))
      // 그린 선은 경계를 그대로 잇는다.
      expect(shapes[0]!.from.x).toBe(0)
      expect(shapes.at(-1)!.to.x).toBe(breaks.at(-1))
    }
  })

  test('치수선은 out 쪽으로 offset만큼 떨어지고 보조선과 끝 표시가 있다', () => {
    const [d] = chain([0, 2000])
    expect(d!.start).toEqual({ x: 0, y: 300 })
    expect(d!.end).toEqual({ x: 2000, y: 300 })
    const lines = dimensionLines(d!)
    // 보조선 둘, 치수선 하나, 끝 표시 둘
    expect(lines.length).toBe(5)
    expect(d!.text.text).toBe('2000')
    expect(d!.text.at.y).toBeGreaterThan(300)
  })
})

describe('글자 배치', () => {
  test('같은 자리에 몰린 글자를 줄이거나 지시선으로 빼내 겹치지 않게 한다', () => {
    const layout = new TextLayout(estimateTextWidth)
    const shapes = Array.from({ length: 30 }, (_, i) => layout.place({
      text: `가구 ${i}`, layer: 'name', color: '#000', size: 100, spots: [{ at: { x: 0, y: 0 }, angle: 0 }],
      away: (step) => ({ at: { x: 0, y: -step * 140 }, angle: 0, leader: [{ x: 0, y: 0 }, { x: 0, y: -step * 140 + 60 }] }),
    }))
    const drawing: Drawing = { kind: 'plan', title: '', scale: 50, shapes, bounds: null, notices: [] }
    expect(overlappingTexts(drawing)).toEqual([])
    expect(shapes[0]!.size).toBe(100)
    expect(shapes.filter((s) => s.leader).length).toBeGreaterThan(20)
  })

  test('세로 글자는 아래에서 위로 읽힌다', () => {
    expect(readableAngle({ x: 0, y: 0 }, { x: 0, y: 100 })).toBe(-90)
    expect(readableAngle({ x: 0, y: 100 }, { x: 0, y: 0 })).toBe(-90)
    expect(readableAngle({ x: 100, y: 0 }, { x: 0, y: 0 })).toBe(0)
    expect(readableAngle({ x: 0, y: 0 }, { x: 100, y: 100 })).toBeCloseTo(45, 9)
  })

  test('글자 폭 어림셈은 한글을 영문보다 넓게 잡는다', () => {
    expect(estimateTextWidth('가나', 10)).toBe(20)
    expect(estimateTextWidth('12', 10)).toBeCloseTo(12.4, 9)
  })
})

describe('캔버스 크기', () => {
  test('iOS 한도를 넘지 않게 해상도를 줄인다', () => {
    const small = fitCanvas({ minX: 0, minY: 0, maxX: 8000, maxY: 6000 }, 0.2, 250)
    expect(small).toMatchObject({ width: 1700, height: 1300, pxPerMm: 0.2, reduced: false, origin: { x: -250, y: -250 } })
    for (const [w, h] of [[100_000, 80_000], [200_000, 1000], [1000, 200_000], [40_000, 40_000]] as const) {
      const fit = fitCanvas({ minX: 0, minY: 0, maxX: w, maxY: h }, 1)
      expect(fit.reduced).toBe(true)
      expect(fit.width).toBeLessThanOrEqual(CANVAS_LIMIT.side)
      expect(fit.height).toBeLessThanOrEqual(CANVAS_LIMIT.side)
      expect(fit.width * fit.height).toBeLessThanOrEqual(CANVAS_LIMIT.pixels)
      expect(fit.width).toBeGreaterThanOrEqual(Math.floor(w * fit.pxPerMm))
      expect(fit.height).toBeGreaterThanOrEqual(Math.floor(h * fit.pxPerMm))
    }
    expect(() => fitCanvas({ minX: 0, minY: 0, maxX: 1, maxY: 1 }, 0)).toThrow(RangeError)
  })
})
