import { describe, expect, it } from 'vitest'
import { scaling, translation } from '../src/matrix.ts'
import { warpRows, type Pixels } from '../src/warp.ts'

const blank = (width: number, height: number): Pixels => ({ data: new Uint8ClampedArray(width * height * 4), width, height })
const source = blank(3, 2)
for (let i = 0; i < 6; i++) source.data.set([i * 40, 255 - i * 40, i, 255], i * 4)

describe('warpRows', () => {
  it('제자리 변환은 픽셀을 그대로 옮긴다', () => {
    const output = blank(3, 2)
    warpRows(source, output, scaling(1), 0)
    expect(output.data).toEqual(source.data)
  })

  it('원본 밖은 흰색이고 시작 줄부터 이어서 그린다', () => {
    const output = blank(3, 1)
    warpRows(source, output, translation(1, 0), 1)
    expect([...output.data.slice(0, 4)]).toEqual([160, 95, 4, 255])
    expect([...output.data.slice(8)]).toEqual([255, 255, 255, 255])
  })

  it('픽셀 사이는 거리에 따라 섞는다', () => {
    const output = blank(1, 1)
    warpRows(source, output, translation(0.25, 0), 0)
    expect(output.data[0]).toBe(10)
  })

  it('펼친 직사각형 밖은 원본에 그림이 있어도 흰색이다', () => {
    const output = blank(3, 1)
    warpRows(source, output, scaling(1), 0, scaling(1 / 2, 1))
    expect([...output.data.slice(4, 8)]).toEqual([40, 215, 1, 255])
    expect([...output.data.slice(8)]).toEqual([255, 255, 255, 255])
  })
})
