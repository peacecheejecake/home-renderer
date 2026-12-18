import { containsPoint, type Piece, type Point } from '@home-renderer/scene-core'
import { boundsOf, type PlanViewport, type ScreenSize } from './camera.ts'
import type { Plan, PlanRoom } from './plan.ts'

export const FONT_FAMILY = 'system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'

export interface LabelLine {
  text: string
  size: number
  bold: boolean
}

/** 글자를 놓을 수 있는 자리. 배율과 무관하므로 확대해도 글자가 옮겨 다니지 않는다. */
export interface Spot {
  lines: LabelLine[]
  /** 여백을 포함한 글자 상자의 크기(px) */
  box: ScreenSize
  point: Point
  /** 글자 상자가 딱 들어맞을 때 1px에 해당하는 길이(mm) */
  fit: number
}

export interface LabelSource {
  key: string
  roomId: string | null
  /** 자리에서 아래로 띄우는 거리(px). 닫히지 않은 방의 표시 아래에 이름을 둘 때 쓴다. */
  drop?: number
  /** 앞에 있는 것을 먼저 쓴다. */
  spots: Spot[]
}

export interface PlacedLabel {
  key: string
  roomId: string | null
  lines: LabelLine[]
  /** 글자 자리의 평면 좌표와 화면에서의 중심 */
  point: Point
  center: Point
  /** 글자 상자의 크기(px). 줄어든 비율이 반영되어 있다. */
  box: ScreenSize
  /** lines의 글자 크기에 곱할 비율 */
  shrink: number
}

/** 이보다 작아지면 읽기 어려우므로 줄이지 않고 숨긴다. */
const MIN_SHRINK = 0.82
const PADDING = 4
const LINE_HEIGHT = 1.3

let context: CanvasRenderingContext2D | null | undefined
const widths = new Map<string, number>()

function textWidth({ text, size, bold }: LabelLine): number {
  if (context === undefined) {
    context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  }
  // 화면이 없는 환경에서는 한글 한 글자를 글자 크기만큼으로 넉넉히 잡는다.
  if (!context) return [...text].reduce((sum, c) => sum + (c < '\u0100' ? 0.7 : 1), 0) * size
  const font = `${bold ? 600 : 400} ${size}px ${FONT_FAMILY}`
  const key = `${font}|${text}`
  let width = widths.get(key)
  if (width === undefined) {
    context.font = font
    width = context.measureText(text).width
    if (widths.size > 2000) widths.clear()
    widths.set(key, width)
  }
  return width
}

function measure(lines: LabelLine[]): ScreenSize {
  return {
    width: Math.max(...lines.map(textWidth)) + 2 * PADDING,
    height: lines.reduce((sum, l) => sum + l.size * LINE_HEIGHT, 0) + 2 * PADDING,
  }
}

/** 원점과 선분 사이의 체비쇼프 거리(가로와 세로 중 먼 쪽) */
function boxDistance(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  let best = Infinity
  // 최솟값은 양 끝, 가로나 세로가 0인 곳, 둘이 같아지는 곳 중 하나에 있다.
  for (const t of [0, 1, -ax / dx, -ay / dy, (ay - ax) / (dx - dy), -(ax + ay) / (dx + dy)]) {
    if (t >= 0 && t <= 1) best = Math.min(best, Math.max(Math.abs(ax + t * dx), Math.abs(ay + t * dy)))
  }
  return best
}

/** center에 둔 box 비율의 상자가 다각형에 닿을 때까지 커질 수 있는 크기. 1px에 해당하는 길이(mm)다. */
function clearBox(loop: readonly Point[], center: Point, box: ScreenSize): number {
  if (containsPoint(loop, center)) return 0
  const relative = loop.map((p) => ({ x: (2 * (p.x - center.x)) / box.width, y: (2 * (p.y - center.y)) / box.height }))
  return Math.min(...relative.map((b, i) => {
    const a = relative.at(i - 1)!
    return boxDistance(a.x, a.y, b.x, b.y)
  }))
}

/**
 * 다각형 안에서 box와 같은 비율의 상자가 가장 크게 들어가는 자리를 찾는다. obstacles와는 겹치지 않는다.
 * 상자가 정사각형이 되도록 좌표를 줄인 뒤, 가장 깊은 점을 사분할로 좁혀 간다.
 */
export function largestBox(
  { outline, holes }: Piece, obstacles: readonly Point[][], box: ScreenSize,
): { point: Point; fit: number } | null {
  const squash = (loop: readonly Point[]) =>
    loop.map((p) => ({ x: (2 * p.x) / box.width, y: (2 * p.y) / box.height }))
  const shape = squash(outline)
  const blocked = [...holes, ...obstacles].map(squash)
  const loops = [shape, ...blocked]
  const depth = (x: number, y: number) => {
    let nearest = Infinity
    for (const loop of loops) {
      let a = loop.at(-1)!
      for (const b of loop) {
        nearest = Math.min(nearest, boxDistance(a.x - x, a.y - y, b.x - x, b.y - y))
        a = b
      }
    }
    const inside = containsPoint(shape, { x, y }) && !blocked.some((loop) => containsPoint(loop, { x, y }))
    return inside ? nearest : -nearest
  }

  const xs = shape.map((p) => p.x)
  const ys = shape.map((p) => p.y)
  const [left, right, up, down] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const half = Math.min(right - left, down - up) / 2
  if (!(half > 0)) return null
  const cell = (x: number, y: number, radius: number) => ({ x, y, radius, depth: depth(x, y) })
  let best = cell((left + right) / 2, (up + down) / 2, 0)
  const precision = half / 25
  let queue = [] as (typeof best)[]
  for (let x = left + half; x < right + half; x += 2 * half) {
    for (let y = up + half; y < down + half; y += 2 * half) queue.push(cell(x, y, half))
  }
  // 사각형처럼 가운데가 이미 가장 깊은 모양은 더 찾지 않는다.
  if (best.depth >= half - precision) queue = []
  while (queue.length > 0) {
    const next: typeof queue = []
    for (const c of queue) if (c.depth > best.depth + precision) best = c
    for (const c of queue) {
      if (c.depth + c.radius <= best.depth + precision) continue
      const r = c.radius / 2
      for (const [sx, sy] of [[-r, -r], [r, -r], [r, r], [-r, r]] as const) next.push(cell(c.x + sx, c.y + sy, r))
    }
    queue = next
  }
  if (best.depth <= 0) return null
  return { point: { x: (best.x * box.width) / 2, y: (best.y * box.height) / 2 }, fit: best.depth }
}

function spotIn(pieces: readonly Piece[], obstacles: readonly Point[][], lines: LabelLine[]): Spot | null {
  const box = measure(lines)
  let best: Spot | null = null
  for (const piece of pieces) {
    const room = boundsOf(piece.outline)!
    const inside = obstacles.filter((outline) => {
      const o = boundsOf(outline)!
      return o.minX < room.maxX && o.maxX > room.minX && o.minY < room.maxY && o.maxY > room.minY
    })
    const found = largestBox(piece, inside, box)
    if (found && (!best || found.fit > best.fit)) best = { lines, box, ...found }
  }
  return best
}

export const formatArea = (mm2: number) => `${(mm2 / 1e6).toFixed(1)} m²`

export interface LabelOptions {
  /** 글자 크기(px) */
  size: number
  area: boolean
  bodies: boolean
}

const BODY_KINDS = new Set(['fixtures', 'placements', 'furnitureVersions'])

/**
 * 끄는 동안의 미리보기가 설비·가구만 바꾸는지. 그렇다면 방 이름표 자리는 다시 구하지 않는다.
 * 방 이름표는 물체를 피해 자리를 찾느라 가장 비싸고(가구 100개에서 한 프레임을 넘는다, M2-7 리뷰 측정),
 * 끄는 동안 잠깐 겹쳐도 놓은 뒤 다시 구하면 된다.
 */
export function onlyBodiesChange(changes: readonly { kind: string }[] | undefined): boolean {
  return changes !== undefined && changes.length > 0 && changes.every((c) => BODY_KINDS.has(c.kind))
}

/** 글자마다 놓을 자리를 구한다. 배율이 바뀌어도 다시 계산할 필요가 없다. */
export function labelSources(plan: Plan, { size, area, bodies }: LabelOptions): LabelSource[] {
  const name = (text: string): LabelLine => ({ text, size, bold: true })
  const outlines = plan.stack.map((item) => item.outline)

  const groups = new Map<object, PlanRoom[]>()
  for (const r of plan.rooms) if (r.face) groups.set(r.face, [...(groups.get(r.face) ?? []), r])
  const rooms = [...groups.values()].map((group): LabelSource => {
    const { room, face } = group[0]!
    const title = group.map((r) => r.room.name).filter(Boolean).join(' · ')
    const areaLine: LabelLine = { text: formatArea(face!.area), size: size - 1, bold: false }
    const short = title ? [name(title)] : area ? [areaLine] : []
    const full = title && area ? [name(title), areaLine] : short
    // 가구를 피한 자리를 먼저 쓰고, 좁으면 가구 위에, 그래도 좁으면 이름만 쓴다.
    const spots = short.length === 0 ? [] : [
      spotIn(face!.inner, outlines, full), spotIn(face!.inner, [], full),
      spotIn(face!.inner, outlines, short), spotIn(face!.inner, [], short),
    ]
    return { key: `room:${room.id}`, roomId: room.id, spots: spots.filter((s) => s !== null) }
  })
  // 닫히지 않은 방은 영역이 없으므로 기준점에 이름을 붙인다.
  for (const { room, face } of plan.rooms) {
    if (face || !room.name) continue
    const lines = [name(room.name)]
    const box = measure(lines)
    const drop = 18
    // 기준점의 표시와 그 아래 이름을 함께 담는 상자가 벽에 닿지 않는 배율에서만 보인다.
    const around = { width: box.width, height: 2 * drop + box.height }
    const fit = Math.min(...plan.walls.flatMap((w) => w.pieces.map((piece) => clearBox(piece, room.anchor, around))))
    rooms.push({ key: `room:${room.id}`, roomId: room.id, drop, spots: [{ lines, box, point: room.anchor, fit }] })
  }
  return bodies ? [...rooms, ...bodyLabelSources(plan, size)] : rooms
}

/**
 * 설비와 가구의 이름표 자리. 물체 하나의 윤곽만 보므로 물체가 많아도 가볍다.
 * 방 이름표(labelSources의 bodies: false)는 가구를 피해 자리를 찾느라 무거워, 끄는 동안 다시 구하지 않을 때 이것만 따로 구한다.
 */
export function bodyLabelSources(plan: Plan, size: number): LabelSource[] {
  return plan.stack.toReversed().flatMap((item): LabelSource[] => {
    if (item.kind === 'openings' || !item.entity.name) return []
    const spot = spotIn([{ outline: item.outline, holes: [] }], [], [
      { text: item.entity.name, size: size - 2, bold: false },
    ])
    return spot ? [{ key: `${item.kind}:${item.entity.id}`, roomId: null, spots: [spot] }] : []
  })
}

const overlaps = (a: PlacedLabel, b: PlacedLabel) =>
  Math.abs(a.center.x - b.center.x) * 2 < a.box.width + b.box.width &&
  Math.abs(a.center.y - b.center.y) * 2 < a.box.height + b.box.height

/** 현재 배율에서 읽을 수 있는 크기로 들어가는 글자만 놓는다. 서로 겹치면 앞의 것만 남긴다. */
export function placeLabels(sources: readonly LabelSource[], view: PlanViewport): PlacedLabel[] {
  const placed: PlacedLabel[] = []
  for (const { key, roomId, drop = 0, spots } of sources) {
    const shrinkOf = (spot: Spot) => Math.min(1, spot.fit * view.scale)
    // drop은 글자와 함께 줄지 않으므로 줄인 글자를 쓰지 않는다.
    const spot = spots.find((s) => shrinkOf(s) >= (drop > 0 ? 1 : MIN_SHRINK))
    if (!spot) continue
    const shrink = shrinkOf(spot)
    const { x, y } = view.toScreen(spot.point)
    const label: PlacedLabel = {
      key, roomId, lines: spot.lines, shrink, point: spot.point, center: { x, y: y + drop },
      box: { width: spot.box.width * shrink, height: spot.box.height * shrink },
    }
    if (!placed.some((other) => overlaps(label, other))) placed.push(label)
  }
  return placed
}
