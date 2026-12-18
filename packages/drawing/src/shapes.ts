import type { ElementRef, Point } from '@home-renderer/scene-core'

/**
 * 장면에서 만든 도면. 캔버스, PDF, MCP가 같은 목록을 그린다.
 * 좌표와 길이는 모두 실제 mm다(종이 위의 mm가 아니다). x는 오른쪽, y는 아래쪽이다.
 * 평면도는 장면의 평면 좌표 그대로이고, 입면도는 x가 바라본 벽면의 왼쪽 끝에서 오른쪽으로 잰 거리,
 * y가 바닥에서 잰 높이의 음수다(위로 갈수록 작다).
 * 글자 크기와 선 굵기는 만들 때 정한 축척(scale)으로 종이 위의 크기를 실제 mm로 바꾼 값이다.
 * 1:50으로 만든 도면을 1:50으로 찍으면 글자가 정한 크기로 나온다.
 */
export interface Drawing {
  kind: 'plan' | 'elevation'
  /** 화면과 파일 이름에 쓸 이름. 도형으로 그리지는 않는다. */
  title: string
  /** 글자 크기와 선 굵기를 맞춘 축척의 분모 */
  scale: number
  /** 그릴 순서대로. 뒤의 것이 앞의 것을 덮는다. */
  shapes: Shape[]
  /** 모든 도형을 담는 범위. 도형이 없으면 null */
  bounds: Bounds | null
  /** 그리지 못했거나 빠진 것과 그 이유 */
  notices: Notice[]
}

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export type NoticeCode =
  /** 층이나 벽이 하나도 없다 */
  | 'EMPTY_SCENE'
  | 'LEVEL_NOT_FOUND'
  | 'ROOM_NOT_FOUND'
  /** 벽이 끊겨 방의 영역을 구할 수 없다 */
  | 'ROOM_NOT_CLOSED'
  | 'WALL_NOT_FOUND'
  /** 고른 벽이 고른 방에 닿지 않는다 */
  | 'WALL_NOT_IN_ROOM'
  /** 입면도의 벽 앞에 가구가 없다 */
  | 'NO_FURNITURE'
  /** 가구 사본이 없어 상자로 그렸다 */
  | 'MISSING_VERSION'

export interface Notice {
  code: NoticeCode
  message: string
  /** 관련 요소의 id */
  id?: string
}

/** 도형의 쓰임. 그리는 쪽이 골라 숨기거나 MCP가 요약할 때 쓴다. */
export type Layer =
  | 'floor' | 'wall' | 'opening' | 'divider' | 'fixture' | 'furniture' | 'ceiling'
  | 'name' | 'dimension' | 'note'

export interface Stroke {
  color: string
  /** 선 굵기(실제 mm) */
  width: number
  /** 점선의 선과 빈칸 길이(실제 mm) */
  dash?: number[]
}

export interface LineShape {
  /** 이 도형이 나타내는 장면의 요소 */
  ref?: ElementRef
  type: 'line'
  layer: Layer
  /** 이어진 선. 점이 둘 이상이다. */
  points: Point[]
  stroke: Stroke
}

export interface PolygonShape {
  /** 이 도형이 나타내는 장면의 요소 */
  ref?: ElementRef
  type: 'polygon'
  layer: Layer
  outline: Point[]
  holes: Point[][]
  fill?: string
  stroke?: Stroke
}

/** 원의 일부. center에서 from 쪽에서 to 쪽까지 돈다. */
export interface ArcShape {
  /** 이 도형이 나타내는 장면의 요소 */
  ref?: ElementRef
  type: 'arc'
  layer: Layer
  center: Point
  radius: number
  from: Point
  to: Point
  /** 화면에서 시계 방향으로 도는지 */
  clockwise: boolean
  stroke: Stroke
}

/**
 * 한 줄 글자. at은 글자 상자의 가운데다. 그리는 쪽은 width를 넘지 않게 그려야 겹치지 않는다.
 * 실제 글꼴로 그리는 일은 그리는 쪽(캔버스, PDF)이 맡는다.
 */
export interface TextShape {
  /** 이 도형이 나타내는 장면의 요소 */
  ref?: ElementRef
  type: 'text'
  layer: Layer
  text: string
  at: Point
  /** 글자 높이(실제 mm) */
  size: number
  /** 배치를 정할 때 잰 글자 폭(실제 mm) */
  width: number
  /** 화면에서 시계 방향의 각도(도). 아래에서 위로 읽는 세로 글자는 -90이다. */
  angle: number
  color: string
  /** 글자를 원래 자리에서 빼냈을 때 원래 자리에서 글자까지 잇는 선 */
  leader?: Point[]
}

/**
 * 치수 하나. 실제 선은 dimensionLines로 구한다.
 * value는 표시하는 정수 mm다. 이어진 치수들의 합이 전체 치수와 같도록 끝점을 반올림해 나눈다.
 */
export interface DimensionShape {
  type: 'dimension'
  layer: 'dimension'
  value: number
  /** 재는 물체 위의 두 점. 보조선이 여기서 시작한다. */
  from: Point
  to: Point
  /** 치수선의 두 끝 */
  start: Point
  end: Point
  text: TextShape
  stroke: Stroke
  /** 끝 표시(사선)의 길이 */
  tick: number
}

export type Shape = LineShape | PolygonShape | ArcShape | TextShape | DimensionShape

const along = (a: Point, b: Point) => {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}

/** 치수의 보조선, 치수선, 끝 표시. 캔버스와 PDF가 같은 선을 그린다. */
export function dimensionLines(d: DimensionShape): Point[][] {
  const u = along(d.start, d.end)
  const lines: Point[][] = []
  const overshoot = d.tick * 0.6
  for (const [object, end] of [[d.from, d.start], [d.to, d.end]] as const) {
    const length = Math.hypot(end.x - object.x, end.y - object.y)
    if (length < 1e-6) continue
    const v = along(object, end)
    // 물체에 바로 붙이지 않고 조금 띄운다. 띄울 거리가 없을 만큼 가까우면 붙인다.
    const gap = Math.min(d.tick * 0.4, length / 2)
    lines.push([
      { x: object.x + v.x * gap, y: object.y + v.y * gap },
      { x: end.x + v.x * overshoot, y: end.y + v.y * overshoot },
    ])
  }
  lines.push([
    { x: d.start.x - u.x * overshoot, y: d.start.y - u.y * overshoot },
    { x: d.end.x + u.x * overshoot, y: d.end.y + u.y * overshoot },
  ])
  // 끝 표시는 치수선에 45도로 기운 짧은 사선이다.
  const half = d.tick / 2
  const slash = { x: (u.x - u.y) * Math.SQRT1_2 * half, y: (u.y + u.x) * Math.SQRT1_2 * half }
  for (const p of [d.start, d.end]) {
    lines.push([{ x: p.x - slash.x, y: p.y - slash.y }, { x: p.x + slash.x, y: p.y + slash.y }])
  }
  return lines
}

/** 글자 상자의 네 모서리. 회전을 반영한다. */
export function textCorners(t: Pick<TextShape, 'at' | 'width' | 'size' | 'angle'>): Point[] {
  const radians = (t.angle * Math.PI) / 180
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)]
  const w = t.width / 2
  const h = (t.size * TEXT_BOX) / 2
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({
    x: t.at.x + x! * cos - y! * sin,
    y: t.at.y + x! * sin + y! * cos,
  }))
}

/** 글자 상자의 높이를 글자 크기의 몇 배로 잡는지. 위아래 여백을 포함한다. */
export const TEXT_BOX = 1.3

const ARC_STEPS = 16

/** 호 위의 점들. 범위 계산과 다각형 근사에 쓴다. */
export function arcPoints(a: Pick<ArcShape, 'center' | 'radius' | 'from' | 'to' | 'clockwise'>, steps = ARC_STEPS): Point[] {
  const start = Math.atan2(a.from.y - a.center.y, a.from.x - a.center.x)
  let sweep = Math.atan2(a.to.y - a.center.y, a.to.x - a.center.x) - start
  // 화면 좌표(y가 아래)에서 각도가 커지는 쪽이 시계 방향이다.
  if (a.clockwise && sweep < 0) sweep += 2 * Math.PI
  if (!a.clockwise && sweep > 0) sweep -= 2 * Math.PI
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = start + (sweep * i) / steps
    return { x: a.center.x + a.radius * Math.cos(angle), y: a.center.y + a.radius * Math.sin(angle) }
  })
}

/** 도형 하나가 차지하는 점들 */
function shapePoints(shape: Shape): Point[] {
  switch (shape.type) {
    case 'line': return shape.points
    case 'polygon': return shape.outline
    case 'arc': return arcPoints(shape)
    case 'text': return [...textCorners(shape), ...(shape.leader ?? [])]
    case 'dimension': return [...dimensionLines(shape).flat(), ...shapePoints(shape.text)]
  }
}

export function boundsOf(points: readonly Point[]): Bounds | null {
  if (points.length === 0) return null
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const { x, y } of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

export const shapesBounds = (shapes: readonly Shape[]): Bounds | null => boundsOf(shapes.flatMap(shapePoints))
