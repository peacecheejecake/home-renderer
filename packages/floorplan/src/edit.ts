import { distance, type Point } from '@home-renderer/scene-core'
import {
  compose, rotation, scaling, transform, translation, unitSquareToQuad, type Matrix, type Quad,
} from './matrix.ts'
import { fitWithin, MAX_SIDE } from './limits.ts'

export interface Size { width: number; height: number }
export interface Rect extends Size { x: number; y: number }

/**
 * 원본에 차례로 적용하는 보정: 원근(corners), 미세 회전(angle), 자르기(crop), 90도 회전(quarterTurns).
 * 90도 회전이 마지막이라 나머지 값은 방향을 돌려도 바뀌지 않는다.
 */
export interface ImageEdit {
  /** 반듯한 직사각형이 될 네 점. 원본의 픽셀 좌표이고 null이면 원근을 보정하지 않는다. */
  corners: Quad | null
  /** 시계 방향 각도. -MAX_ANGLE 이상 MAX_ANGLE 이하 */
  angle: number
  /** 미세 회전까지 마친 이미지의 중심을 원점으로 하는 영역. null이면 자르지 않는다. */
  crop: Rect | null
  /** 시계 방향 90도 회전 횟수 */
  quarterTurns: 0 | 1 | 2 | 3
}

export const INITIAL_EDIT: ImageEdit = { corners: null, angle: 0, crop: null, quarterTurns: 0 }
export const MAX_ANGLE = 45

export const imageCorners = ({ width, height }: Size): Quad =>
  [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]

/** 볼록하고 납작하지 않은 사각형만 직사각형으로 펼 수 있다. */
export function isUsableQuad(quad: Quad, source: Size): boolean {
  const shortest = Math.max(source.width, source.height) / 50
  return quad.every((corner, i) => {
    const previous = quad[(i + 3) % 4]!
    const next = quad[(i + 1) % 4]!
    const [a, b] = [distance(previous, corner), distance(corner, next)]
    if (a < shortest || b < shortest) return false
    const cross = (corner.x - previous.x) * (next.y - corner.y) - (corner.y - previous.y) * (next.x - corner.x)
    // 세 점이 한 줄에 가까워지면(약 3도 이내) 한쪽이 끝없이 늘어난다
    return cross / (a * b) > 0.05
  })
}

/** 네 점을 바꾼다. 쓸 수 없는 모양이면 null이다. 펼친 크기가 달라지므로 자르기 영역은 지운다. */
export function withCorners(edit: ImageEdit, source: Size, corners: Quad): ImageEdit | null {
  const inside = corners.map((p) => ({
    x: Math.min(source.width, Math.max(0, p.x)),
    y: Math.min(source.height, Math.max(0, p.y)),
  })) as unknown as Quad
  if (!isUsableQuad(inside, source)) return null
  const whole = imageCorners(source).every((p, i) => distance(p, inside[i]!) < 0.5)
  return { ...edit, corners: whole ? null : inside, crop: null }
}

/** 미세 회전을 바꾼다. 자르기 영역의 중심은 이미지의 같은 지점을 따라간다. */
export function withAngle(edit: ImageEdit, angle: number): ImageEdit {
  const next = Math.min(MAX_ANGLE, Math.max(-MAX_ANGLE, angle))
  if (!edit.crop) return { ...edit, angle: next }
  const { x, y, width, height } = edit.crop
  const center = transform(rotation(next - edit.angle), { x: x + width / 2, y: y + height / 2 })
  return { ...edit, angle: next, crop: { x: center.x - width / 2, y: center.y - height / 2, width, height } }
}

export const rotateQuarter = (edit: ImageEdit, turns: 1 | -1): ImageEdit =>
  ({ ...edit, quarterTurns: ((edit.quarterTurns + turns + 4) % 4) as ImageEdit['quarterTurns'] })

/**
 * 사진 속 네 점이 실제로 어떤 비율의 직사각형인지 구한다 (Zhang & He, Whiteboard scanning).
 * 변의 길이만 재면 멀어지는 쪽이 짧아져 가로와 세로의 축척이 달라지는데, 평면도 배경은 축척이 하나뿐이다.
 * 렌즈의 중심이 이미지의 중심이라고 본다.
 */
function trueRatio([tl, tr, br, bl]: Quad, source: Size): number {
  type Vector = readonly [number, number, number]
  const vector = (p: Point): Vector => [p.x - source.width / 2, p.y - source.height / 2, 1]
  const triple = (a: Vector, b: Vector, c: Vector) =>
    (a[1] * b[2] - a[2] * b[1]) * c[0] + (a[2] * b[0] - a[0] * b[2]) * c[1] + (a[0] * b[1] - a[1] * b[0]) * c[2]
  const [m1, m2, m3, m4] = [vector(tl), vector(tr), vector(bl), vector(br)]
  const k2 = triple(m1, m4, m3) / triple(m2, m4, m3)
  const k3 = triple(m1, m4, m2) / triple(m3, m4, m2)
  const across = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 - 1] as const
  const down = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 - 1] as const

  // 한 방향으로만 기울면 초점 거리를 구할 수 없다. 이때는 휴대폰 기본 카메라(환산 약 27mm)로 본다.
  const long = Math.max(source.width, source.height)
  let focal = long * 0.75
  if (Math.abs(across[2]) > 0.05 && Math.abs(down[2]) > 0.05) {
    const estimated = Math.sqrt(-(across[0] * down[0] + across[1] * down[1]) / (across[2] * down[2]))
    if (estimated > long * 0.4 && estimated < long * 4) focal = estimated
  }
  const length = (v: readonly [number, number, number]) => Math.hypot(v[0] / focal, v[1] / focal, v[2])
  return length(across) / length(down)
}

/** 원근을 편 이미지의 크기. 원본보다 흐려지지 않게 긴 쪽 변에 맞춘다. */
export function flattenedSize(source: Size, corners: Quad | null): Size {
  if (!corners) return source
  const [tl, tr, br, bl] = corners
  const ratio = trueRatio(corners, source)
  const width = Math.max(distance(tl, tr), distance(bl, br), Math.max(distance(tl, bl), distance(tr, br)) * ratio)
  return fitWithin(width, width / ratio, MAX_SIDE)
}

/** 원근과 미세 회전을 마친 이미지를 모두 담는 크기. 자르기 영역은 이 안에 있다. */
export function frameSize(source: Size, { corners, angle }: Pick<ImageEdit, 'corners' | 'angle'>): Size {
  const flat = flattenedSize(source, corners)
  if (angle === 0) return flat
  const radians = (Math.abs(angle) * Math.PI) / 180
  const [c, s] = [Math.cos(radians), Math.sin(radians)]
  return { width: Math.ceil(flat.width * c + flat.height * s), height: Math.ceil(flat.width * s + flat.height * c) }
}

/** 실제로 자를 영역. 왼쪽 위가 원점인 정수 픽셀이며 항상 frame 안에 있고 1픽셀 이상이다. */
export function resolveCrop(frame: Size, crop: Rect | null): Rect {
  if (!crop) return { x: 0, y: 0, ...frame }
  const axis = (start: number, length: number, limit: number) => {
    const from = Math.min(limit - 1, Math.max(0, Math.round(limit / 2 + start)))
    const to = Math.min(limit, Math.max(from + 1, Math.round(limit / 2 + start + length)))
    return [from, to - from] as const
  }
  const [x, width] = axis(crop.x, crop.width, frame.width)
  const [y, height] = axis(crop.y, crop.height, frame.height)
  return { x, y, width, height }
}

/** 왼쪽 위가 원점인 영역으로 자른다. 전체를 고르면 자르지 않은 것과 같다. */
export function withCrop(edit: ImageEdit, source: Size, rect: Rect): ImageEdit {
  const frame = frameSize(source, edit)
  const crop = { ...rect, x: rect.x - frame.width / 2, y: rect.y - frame.height / 2 }
  const { x, y, width, height } = resolveCrop(frame, crop)
  const whole = x === 0 && y === 0 && width === frame.width && height === frame.height
  return { ...edit, crop: whole ? null : crop }
}

/** 끄는 손잡이의 방향. 가로와 세로가 각각 -1(왼쪽·위), 0, 1(오른쪽·아래)이고 (0, 0)은 영역 전체를 옮긴다. */
export interface Direction { x: -1 | 0 | 1; y: -1 | 0 | 1 }

/** 영역을 delta만큼 끈 결과. frame을 벗어나지 않고 minimum보다 작아지지 않는다. */
export function dragRect(rect: Rect, { x: dx, y: dy }: Direction, delta: Point, frame: Size, minimum: number): Rect {
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
  const moves = dx === 0 && dy === 0
  const axis = (start: number, length: number, limit: number, side: number, by: number) => {
    if (moves) return [clamp(start + by, 0, limit - length), length] as const
    const least = Math.min(minimum, length)
    if (side < 0) {
      const from = clamp(start + by, 0, start + length - least)
      return [from, start + length - from] as const
    }
    if (side > 0) return [start, clamp(length + by, least, limit - start)] as const
    return [start, length] as const
  }
  const [x, width] = axis(rect.x, rect.width, frame.width, dx, delta.x)
  const [y, height] = axis(rect.y, rect.height, frame.height, dy, delta.y)
  return { x, y, width, height }
}

/** 크기가 size인 이미지를 시계 방향으로 90도씩 돌린 좌표를 돌리기 전 좌표로 바꾼다. */
function undoQuarterTurns(turns: ImageEdit['quarterTurns'], { width, height }: Size): Matrix {
  switch (turns) {
    case 0: return [1, 0, 0, 0, 1, 0, 0, 0, 1]
    case 1: return [0, 1, 0, -1, 0, height, 0, 0, 1]
    case 2: return [-1, 0, width, 0, -1, height, 0, 0, 1]
    case 3: return [0, -1, width, 1, 0, 0, 0, 0, 1]
  }
}

export interface RenderPlan extends Size {
  /** 결과의 픽셀 좌표를 원본의 픽셀 좌표로 바꾼다. */
  toSource: Matrix
  /** 결과의 픽셀 좌표를 원근을 편 직사각형 안의 비율(0~1)로 바꾼다. 미세 회전으로 생긴 귀퉁이는 이 밖이다. */
  toUnit: Matrix
  /** 결과의 픽셀 좌표를 frameSize 안의 좌표로 바꾼다. */
  toFrame: Matrix
}

/**
 * 보정 전체를 변환 하나로 합친다. 단계마다 새로 그리면 그때마다 흐려지고 캔버스도 더 필요하다.
 * 좌표는 픽셀의 중심이 아니라 모서리 기준이다.
 */
export function planRender(source: Size, edit: ImageEdit, maxSide: number): RenderPlan {
  const flat = flattenedSize(source, edit.corners)
  const frame = frameSize(source, edit)
  const crop = resolveCrop(frame, edit.crop)
  const sideways = edit.quarterTurns % 2 === 1
  const turned = sideways ? { width: crop.height, height: crop.width } : { width: crop.width, height: crop.height }
  const { width, height } = fitWithin(turned.width, turned.height, maxSide)

  const toFrame = compose(
    translation(crop.x, crop.y),
    undoQuarterTurns(edit.quarterTurns, crop),
    scaling(turned.width / width, turned.height / height),
  )
  const toFlat = edit.angle === 0 ? toFrame : compose(
    translation(flat.width / 2, flat.height / 2),
    rotation(-edit.angle),
    translation(-frame.width / 2, -frame.height / 2),
    toFrame,
  )
  const toUnit = compose(scaling(1 / flat.width, 1 / flat.height), toFlat)
  return {
    width, height, toFrame, toUnit, toSource: edit.corners ? compose(unitSquareToQuad(edit.corners), toUnit) : toFlat,
  }
}
