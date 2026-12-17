import { describe, expect, it } from 'vitest'
import { distance, type Point } from '@home-renderer/scene-core'
import { PHOTO_SIZE, photographCorners } from '../demo/samples.ts'
import {
  dragRect, flattenedSize, frameSize, INITIAL_EDIT, planRender, resolveCrop, rotateQuarter, withAngle, withCorners, withCrop,
  type ImageEdit,
} from '../src/edit.ts'
import { clampMaxSide, fitWithin, MAX_SIDE } from '../src/limits.ts'
import { invert, transform, type Quad } from '../src/matrix.ts'

const SIZE = { width: 400, height: 300 }
const close = (actual: Point, expected: Point, tolerance = 1e-6) =>
  expect(distance(actual, expected), JSON.stringify({ actual, expected })).toBeLessThan(tolerance)
const toResult = (size: typeof SIZE, edit: ImageEdit, p: Point, maxSide = MAX_SIDE) =>
  transform(invert(planRender(size, edit, maxSide).toSource), p)

describe('크기 한도', () => {
  it('긴 변을 한도에 맞추고 키우지 않는다', () => {
    expect(fitWithin(8000, 6000, MAX_SIDE)).toEqual({ width: 4096, height: 3072 })
    expect(fitWithin(100, 50, MAX_SIDE)).toEqual({ width: 100, height: 50 })
    expect(fitWithin(100000, 3, 4096)).toEqual({ width: 4096, height: 1 })
  })
  it('호출하는 쪽의 한도는 MAX_SIDE를 넘지 못한다', () => {
    expect([undefined, 1000.7, 99999, 0, NaN].map((v) => clampMaxSide(v))).toEqual([4096, 1000, 4096, 1, 4096])
  })
})

describe('회전과 자르기', () => {
  it('아무것도 바꾸지 않으면 원본 그대로다', () => {
    const plan = planRender(SIZE, INITIAL_EDIT, MAX_SIDE)
    expect([plan.width, plan.height]).toEqual([400, 300])
    close(transform(plan.toSource, { x: 123, y: 45 }), { x: 123, y: 45 })
  })

  it('90도 회전은 시계 방향이고 네 번 돌리면 제자리다', () => {
    const once = rotateQuarter(INITIAL_EDIT, 1)
    expect(planRender(SIZE, once, MAX_SIDE)).toMatchObject({ width: 300, height: 400 })
    close(toResult(SIZE, once, { x: 0, y: 0 }), { x: 300, y: 0 })
    close(toResult(SIZE, once, { x: 400, y: 0 }), { x: 300, y: 400 })
    const back = rotateQuarter(INITIAL_EDIT, -1)
    close(toResult(SIZE, back, { x: 0, y: 0 }), { x: 0, y: 400 })
    close(toResult(SIZE, rotateQuarter(once, 1), { x: 0, y: 0 }), { x: 400, y: 300 })
    expect([1, 1, 1, 1].reduce<ImageEdit>((edit) => rotateQuarter(edit, 1), INITIAL_EDIT)).toEqual(INITIAL_EDIT)
  })

  it('미세 회전은 시계 방향이고 이미지 전체가 결과에 들어간다', () => {
    const edit = withAngle(INITIAL_EDIT, 10)
    const { width, height } = planRender(SIZE, edit, MAX_SIDE)
    const right = toResult(SIZE, edit, { x: 400, y: 150 })
    expect(right.y).toBeGreaterThan(height / 2)
    for (const corner of [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 300 }, { x: 0, y: 300 }]) {
      const p = toResult(SIZE, edit, corner)
      expect(p.x).toBeGreaterThan(-1e-6)
      expect(p.y).toBeGreaterThan(-1e-6)
      expect(p.x).toBeLessThan(width + 1e-6)
      expect(p.y).toBeLessThan(height + 1e-6)
    }
  })

  it('자른 영역의 왼쪽 위가 결과의 원점이고, 90도 회전을 더해도 같은 곳이 잘린다', () => {
    const edit = withCrop(INITIAL_EDIT, SIZE, { x: 50, y: 20, width: 200, height: 100 })
    expect(planRender(SIZE, edit, MAX_SIDE)).toMatchObject({ width: 200, height: 100 })
    close(toResult(SIZE, edit, { x: 50, y: 20 }), { x: 0, y: 0 })
    const turned = rotateQuarter(edit, 1)
    expect(planRender(SIZE, turned, MAX_SIDE)).toMatchObject({ width: 100, height: 200 })
    close(toResult(SIZE, turned, { x: 50, y: 120 }), { x: 0, y: 0 })
  })

  it('전체를 자르면 자르지 않은 것과 같다', () => {
    expect(withCrop(INITIAL_EDIT, SIZE, { x: 0, y: 0, ...SIZE }).crop).toBeNull()
  })

  it('각도를 바꿔도 자르기 영역의 중심은 이미지의 같은 지점이고, 되돌리면 원래 영역이다', () => {
    const edit = withCrop(INITIAL_EDIT, SIZE, { x: 220, y: 40, width: 60, height: 40 })
    const tilted = withAngle(edit, 20)
    const { width, height, toSource } = planRender(SIZE, tilted, MAX_SIDE)
    close(transform(toSource, { x: width / 2, y: height / 2 }), { x: 250, y: 60 }, 1)
    expect(resolveCrop(SIZE, withAngle(tilted, 0).crop)).toEqual({ x: 220, y: 40, width: 60, height: 40 })
  })

  it('무작위 보정에서도 결과는 한도 안의 정수 크기다', () => {
    let seed = 7
    const random = (low: number, high: number) => {
      seed = (seed * 16807) % 2147483647
      return low + (high - low) * (seed / 2147483647)
    }
    for (let i = 0; i < 2000; i++) {
      const size = { width: Math.round(random(1, 4096)), height: Math.round(random(1, 4096)) }
      const maxSide = Math.round(random(1, 4096))
      let edit = withAngle(INITIAL_EDIT, random(-60, 60))
      edit = withCrop(edit, size, { x: random(-100, 5000), y: random(-100, 5000), width: random(0, 6000), height: random(0, 6000) })
      edit = withAngle(rotateQuarter(edit, 1), random(-60, 60))
      const plan = planRender(size, edit, maxSide)
      for (const side of [plan.width, plan.height]) {
        expect(Number.isInteger(side) && side >= 1 && side <= maxSide, JSON.stringify({ size, edit, plan })).toBe(true)
      }
      expect(plan.toSource.every(Number.isFinite)).toBe(true)
    }
  })
})

describe('dragRect', () => {
  const rect = { x: 10, y: 10, width: 50, height: 40 }
  const frame = { width: 100, height: 100 }
  it('끈 변만 움직이고 범위와 최소 크기를 지킨다', () => {
    expect(dragRect(rect, { x: -1, y: 0 }, { x: -30, y: 5 }, frame, 8)).toEqual({ x: 0, y: 10, width: 60, height: 40 })
    expect(dragRect(rect, { x: -1, y: -1 }, { x: 99, y: 99 }, frame, 8)).toEqual({ x: 52, y: 42, width: 8, height: 8 })
    expect(dragRect(rect, { x: 1, y: 1 }, { x: 99, y: -99 }, frame, 8)).toEqual({ x: 10, y: 10, width: 90, height: 8 })
    expect(dragRect(rect, { x: 0, y: 0 }, { x: 99, y: -99 }, frame, 8)).toEqual({ x: 50, y: 0, width: 50, height: 40 })
  })
})

describe('원근 보정', () => {
  const sheet = { width: 2100, height: 1500 }
  const shots = [
    { pitch: 30, yaw: 15, roll: 3, distance: 3000, focal: 1800 },
    { pitch: 40, yaw: -20, roll: -8, distance: 3500, focal: 1600 },
    { pitch: 35, yaw: 0, roll: 0, distance: 3000, focal: 1800 },
    { pitch: 0, yaw: -30, roll: 0, distance: 3200, focal: 1800 },
    { pitch: 0, yaw: 0, roll: 0, distance: 3000, focal: 2500 },
  ]

  it.each(shots)('비스듬히 찍은 종이의 원래 비율을 되찾는다 %o', (shot) => {
    const { width, height } = flattenedSize(PHOTO_SIZE, photographCorners(sheet, shot))
    expect(Math.abs(width / height / (2100 / 1500) - 1)).toBeLessThan(0.01)
  })

  it('고른 네 점이 결과의 네 모서리가 되고 직선은 직선으로 남는다', () => {
    const corners = photographCorners(sheet, shots[1]!)
    const edit = withCorners(INITIAL_EDIT, PHOTO_SIZE, corners)!
    const { width, height } = planRender(PHOTO_SIZE, edit, MAX_SIDE)
    const expected = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]
    edit.corners!.forEach((p, i) => close(toResult(PHOTO_SIZE, edit, p), expected[i]!, 1e-6))
    // 원본의 대각선은 결과에서도 대각선이다
    const [a, , c] = edit.corners!
    for (const t of [0.1, 0.37, 0.8]) {
      const p = toResult(PHOTO_SIZE, edit, { x: a.x + (c.x - a.x) * t, y: a.y + (c.y - a.y) * t })
      expect(Math.abs(p.x / width - p.y / height)).toBeLessThan(1e-9)
    }
  })

  it('뒤집히거나 오목하거나 납작한 모양은 받지 않는다', () => {
    const at = (...values: number[]) => [0, 2, 4, 6].map((i) => ({ x: values[i]!, y: values[i + 1]! })) as unknown as Quad
    expect(withCorners(INITIAL_EDIT, SIZE, at(400, 0, 0, 0, 0, 300, 400, 300))).toBeNull()
    expect(withCorners(INITIAL_EDIT, SIZE, at(0, 0, 400, 0, 100, 80, 0, 300))).toBeNull()
    expect(withCorners(INITIAL_EDIT, SIZE, at(0, 0, 400, 0, 200, 150.1, 0, 300))).toBeNull()
    expect(withCorners(INITIAL_EDIT, SIZE, at(0, 0, 400, 0, 400, 2, 0, 2))).toBeNull()
  })

  it('이미지 밖의 점은 안으로 옮기고, 전체 모서리면 보정하지 않는다', () => {
    const whole = [{ x: -50, y: -9 }, { x: 900, y: 0 }, { x: 400, y: 999 }, { x: 0, y: 300 }] as const
    expect(withCorners(INITIAL_EDIT, SIZE, whole)).toEqual(INITIAL_EDIT)
  })

  it('원근과 미세 회전을 함께 써도 결과 크기는 펼친 이미지 전체를 담는다', () => {
    const edit = withAngle(withCorners(INITIAL_EDIT, PHOTO_SIZE, photographCorners(sheet, shots[0]!))!, 5)
    const flat = flattenedSize(PHOTO_SIZE, edit.corners)
    const frame = frameSize(PHOTO_SIZE, edit)
    expect(frame.width).toBeGreaterThan(flat.width)
    for (const p of edit.corners!) {
      const q = toResult(PHOTO_SIZE, edit, p)
      expect(q.x).toBeGreaterThan(-1)
      expect(q.y).toBeGreaterThan(-1)
    }
  })
})
