import type { Point } from '@home-renderer/scene-core'
import type { DimensionShape, Stroke } from './shapes.ts'
import type { MeasureText, TextLayout } from './text.ts'
import { readableAngle } from './text.ts'

/** 종이 위의 크기(mm). 만들 때 축척을 곱해 실제 mm로 바꾼다. */
export const PAPER = {
  nameText: 2.5,
  dimensionText: 2,
  noteText: 2,
  /** 물체에서 첫 치수선까지, 치수선과 치수선 사이 */
  dimensionGap: 7,
  tick: 1.6,
  thick: 0.5,
  medium: 0.3,
  thin: 0.18,
  hairline: 0.1,
} as const

export const INK = '#1f2937'
export const DIM_INK = '#374151'

/** 정수 mm로 반올림한 위치. 이어진 치수의 합이 전체와 같도록 끝점을 반올림하고 그 차이를 치수로 쓴다. */
const roundTo = (t: number) => Math.round(t) + 0

export interface ChainInput {
  /** 재는 선 위의 기준점. 각 구간의 끝은 origin + dir × t다. */
  origin: Point
  /** 재는 방향의 단위 벡터 */
  dir: Point
  /** 치수선을 내놓을 쪽의 단위 벡터. dir과 직각이다. */
  out: Point
  /** 구간의 경계. 오름차순이며 처음과 끝이 전체 범위다. */
  breaks: number[]
  /** 재는 선에서 치수선까지의 거리 */
  offset: number
  scale: number
  layout: TextLayout
  measure: MeasureText
}

const at = (p: Point, v: Point, t: number): Point => ({ x: p.x + v.x * t, y: p.y + v.y * t })

/**
 * 이어진 치수. 경계를 기준점에서 잰 정수 mm로 반올림하고 이웃한 경계의 차이를 치수로 쓰므로,
 * 표시한 값을 모두 더하면 전체 길이를 반올림한 값과 같다. 반올림해서 0이 되는 구간은 뺀다.
 */
export function chainDimensions(input: ChainInput): DimensionShape[] {
  const { origin, dir, out, offset, scale, layout, measure } = input
  const sorted = [...input.breaks].sort((a, b) => a - b)
  const first = sorted[0]
  if (first === undefined) return []
  const marks: { t: number; r: number }[] = []
  for (const t of sorted) {
    const r = roundTo(t - first)
    if (marks.length > 0 && marks.at(-1)!.r === r) continue
    marks.push({ t, r })
  }
  // 마지막 경계는 전체의 끝이므로 반올림이 같아 빠진 경우에도 끝점으로 남긴다.
  const last = sorted.at(-1)!
  if (marks.at(-1)!.t !== last) marks[marks.length - 1] = { t: last, r: marks.at(-1)!.r }

  const stroke: Stroke = { color: DIM_INK, width: PAPER.hairline * scale }
  const size = PAPER.dimensionText * scale
  const lift = size * 0.8
  // 보조선 위에 글자가 얹히지 않게 먼저 막아 둔다. 바깥 줄의 보조선은 안쪽 줄을 지나므로 바깥 줄부터 넣는다.
  const reach = offset + PAPER.tick * scale * 0.6
  const half = stroke.width * 2
  for (const { t } of marks) {
    const p = at(origin, dir, t)
    const q = at(p, out, reach)
    layout.block({
      minX: Math.min(p.x, q.x) - half, minY: Math.min(p.y, q.y) - half,
      maxX: Math.max(p.x, q.x) + half, maxY: Math.max(p.y, q.y) + half,
    })
  }
  const shapes: DimensionShape[] = []
  for (let i = 1; i < marks.length; i++) {
    const [a, b] = [marks[i - 1]!, marks[i]!]
    const value = b.r - a.r
    const from = at(origin, dir, a.t)
    const to = at(origin, dir, b.t)
    const start = at(from, out, offset)
    const end = at(to, out, offset)
    const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
    const length = b.t - a.t
    const angle = readableAngle(start, end)
    const label = String(value)
    const width = measure(label, size)
    const text = layout.place({
      text: label, layer: 'dimension', color: INK, size,
      spots: [
        { at: at(middle, out, lift), angle, fits: (w) => w + size * 0.5 <= length },
        // 구간이 좁으면 이어진 치수의 바깥 끝 너머로 빼낸다. 가운데 구간에서 옆으로 빼면 옆 구간의 값처럼 읽히므로
        // 가운데 구간은 지시선을 달아 바깥쪽으로 뺀다.
        ...(i === marks.length - 1 ? [{ at: at(at(end, dir, width / 2 + size * 0.9), out, lift), angle }] : []),
        ...(i === 1 ? [{ at: at(at(start, dir, -(width / 2 + size * 0.9)), out, lift), angle }] : []),
      ],
      away: (step) => ({
        at: at(middle, out, lift + step * size * 1.4),
        angle,
        leader: [middle, at(middle, out, lift + step * size * 1.4 - size * 0.6)],
      }),
    })
    shapes.push({ type: 'dimension', layer: 'dimension', value, from, to, start, end, text, stroke, tick: PAPER.tick * scale })
  }
  return shapes
}
