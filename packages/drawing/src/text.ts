import type { ElementRef, Point } from '@home-renderer/scene-core'
import { textCorners, type Bounds, type Layer, type TextShape } from './shapes.ts'

/**
 * 글자 폭을 재는 함수. 도형 목록은 캔버스 없이 Node에서도 만들어야 하므로 기본값은 어림셈이다.
 * PDF처럼 글꼴을 직접 다루는 쪽은 실제 글꼴로 재는 함수를 넘길 수 있다.
 */
export type MeasureText = (text: string, size: number) => number

/**
 * 한글·한자·전각 문자는 글자 크기만큼, 그 밖의 문자는 0.62배로 잡는다.
 * 흔한 산세리프 글꼴보다 조금 넉넉해서, 그리는 쪽이 이 폭 안으로 그리면 글자가 줄어들지 않는다.
 */
export const estimateTextWidth: MeasureText = (text, size) => {
  let units = 0
  for (const char of text) {
    const code = char.codePointAt(0)!
    if (char === ' ') units += 0.32
    else if (code < 0x1100) units += 0.62
    else units += 1
  }
  return units * size
}

/** 글자를 원래 크기에서 이 비율까지 줄여 본다. 더 작으면 읽기 어려워 대신 빼낸다. */
const SHRINK = [1, 0.85, 0.7] as const

export interface TextRequest {
  text: string
  layer: Layer
  color: string
  size: number
  /** 앞에 있는 자리부터 시도한다. fits가 있으면 그 조건도 맞아야 한다. */
  spots: { at: Point; angle: number; fits?: (width: number) => boolean }[]
  /**
   * 모든 자리가 막혔을 때 쓰는 자리. step은 1부터 늘어나고 뒤로 갈수록 멀다.
   * leader는 원래 자리에서 글자까지 잇는 선이다.
   */
  away: (step: number, width: number, size: number) => { at: Point; angle: number; leader: Point[] }
}

const overlaps = (a: Bounds, b: Bounds) => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY

function boxOf(t: Pick<TextShape, 'at' | 'width' | 'size' | 'angle'>): Bounds {
  const corners = textCorners(t)
  return {
    minX: Math.min(...corners.map((p) => p.x)), minY: Math.min(...corners.map((p) => p.y)),
    maxX: Math.max(...corners.map((p) => p.x)), maxY: Math.max(...corners.map((p) => p.y)),
  }
}

/** 빼낸 글자를 이보다 멀리 보내지 않는다. 그 전에 반드시 빈자리가 나온다. */
const MAX_STEPS = 200

/**
 * 글자끼리 겹치지 않게 자리를 정한다. 먼저 넣은 글자가 자리를 차지하므로 중요한 글자를 먼저 넣는다.
 * 겹침은 회전한 글자 상자를 감싸는 축 정렬 상자로 본다. 조금 보수적이지만 겹치는 일은 없다.
 */
export class TextLayout {
  private readonly boxes: Bounds[] = []
  private readonly measure: MeasureText
  constructor(measure: MeasureText) {
    this.measure = measure
  }

  /** 이미 자리를 정한 글자처럼 막아 둘 영역 */
  block(box: Bounds) {
    this.boxes.push(box)
  }

  place(request: TextRequest): TextShape {
    const make = (at: Point, angle: number, size: number, leader?: Point[]): TextShape => ({
      type: 'text', layer: request.layer, text: request.text, at, size,
      width: this.measure(request.text, size), angle, color: request.color,
      ...(leader && { leader }),
    })
    const free = (t: TextShape) => {
      const box = boxOf(t)
      return !this.boxes.some((b) => overlaps(b, box))
    }
    for (const factor of SHRINK) {
      for (const spot of request.spots) {
        const t = make(spot.at, spot.angle, request.size * factor)
        if ((!spot.fits || spot.fits(t.width)) && free(t)) return this.keep(t)
      }
    }
    const width = this.measure(request.text, request.size)
    let last: TextShape | null = null
    for (let step = 1; step <= MAX_STEPS; step++) {
      const { at, angle, leader } = request.away(step, width, request.size)
      last = make(at, angle, request.size, leader)
      if (free(last)) break
    }
    return this.keep(last!)
  }

  private keep(t: TextShape): TextShape {
    this.boxes.push(boxOf(t))
    return t
  }
}

/** 선의 방향에 맞춘 읽기 쉬운 글자 각도. 거꾸로 읽히지 않게 -90 이상 90 미만으로 맞춘다. */
export function readableAngle(from: Point, to: Point): number {
  let angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI
  // 부동소수 오차로 89.999...가 나와도 세로 글자는 한 방향(-90)으로 읽히게 한다.
  angle = Math.round(angle * 1e6) / 1e6
  if (angle >= 90) angle -= 180
  if (angle < -90) angle += 180
  return angle + 0
}

/** 글자에 그 글자가 가리키는 요소를 붙인다. */
export const withRef = (ref: ElementRef, text: TextShape): TextShape => ({ ref, ...text })
