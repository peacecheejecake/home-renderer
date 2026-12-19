import { distance, distanceToSegment, type Point } from '@home-renderer/scene-core'

/**
 * 벽 초안 보정(계획 M4 2.6의 3번 '보정'). 좌표는 평면 좌표(mm)이고 계산 중에는 정수가 아닐 수 있다.
 * 끝에서 정수로 반올림한다. 축에 나란한 벽은 축 좌표를 먼저 정수로 맞춰 두므로 반올림해도 모서리가 어긋나지 않는다.
 */
export interface DraftWall {
  start: Point
  end: Point
  /** mm 정수 */
  thickness: number
  confidence: number
  /** 이 벽을 이룬 응답 벽의 순서 */
  sources: number[]
}

export interface WallOptions {
  /** 수평·수직에서 이 각도(도) 안이면 바로 세운다. 이보다 기운 벽은 실제로 기울어진 것으로 보고 둔다. 기본 3 */
  readonly straightenDegrees?: number
  /** 축 좌표가 이만큼(mm) 안인 나란한 벽은 한 줄로 맞춘다. 기본 100 */
  readonly alignMm?: number
  /** 끝점을 다른 벽이나 끝점에 붙이는 거리(mm). 기본 200 */
  readonly mergeMm?: number
  /** 보정 뒤 이보다 짧은 벽은 버린다(mm). 기본 100 */
  readonly minLengthMm?: number
}

/** 치수 사슬에서 얻은 경계. axis가 x면 세로 벽의 x를 value로 맞춘다. */
export interface AxisGuide {
  readonly axis: 'x' | 'y'
  readonly value: number
}

const DEFAULTS = { straightenDegrees: 3, alignMm: 100, mergeMm: 200, minLengthMm: 100 }
/** 이보다 작은 각도로 만나는 두 벽은 나란한 것으로 보고 교점을 쓰지 않는다. */
const PARALLEL_SIN = Math.sin((15 * Math.PI) / 180)

type Orientation = 'h' | 'v' | 'tilted'
const orientation = (w: DraftWall): Orientation =>
  w.start.y === w.end.y ? 'h' : w.start.x === w.end.x ? 'v' : 'tilted'

export interface WallFixResult {
  walls: DraftWall[]
  /** 너무 짧아 버린 벽을 이룬 응답 벽의 순서 */
  dropped: number[]
}

/** 바로 세우기 → 한 줄 맞추기 → 치수 경계 맞추기 → 끝점 붙이기 → 반올림 → 겹친 벽 합치기 → 짧은 벽 버리기 */
export function fixWalls(input: readonly DraftWall[], guides: readonly AxisGuide[], options: WallOptions = {}): WallFixResult {
  const o = { ...DEFAULTS, ...dropUndefined(options) }
  let walls = input.map((w) => straighten(clone(w), o.straightenDegrees))
  alignAxes(walls, o.alignMm)
  applyGuides(walls, guides, o.mergeMm)
  snapEnds(walls, o.mergeMm, o.minLengthMm)
  joinCollinearEnds(walls, o.mergeMm)
  for (const w of walls) {
    w.start = round(w.start)
    w.end = round(w.end)
  }
  walls = mergeOverlaps(walls)
  const dropped: number[] = []
  const kept = walls.filter((w) => {
    if (distance(w.start, w.end) >= o.minLengthMm) return true
    dropped.push(...w.sources)
    return false
  })
  return { walls: kept, dropped: dropped.sort((a, b) => a - b) }
}

const dropUndefined = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>
const clone = (w: DraftWall): DraftWall => ({ ...w, start: { ...w.start }, end: { ...w.end }, sources: [...w.sources] })
const round = (p: Point): Point => ({ x: Math.round(p.x) + 0, y: Math.round(p.y) + 0 })

function straighten(w: DraftWall, degrees: number): DraftWall {
  const angle = (Math.abs(Math.atan2(w.end.y - w.start.y, w.end.x - w.start.x)) * 180) / Math.PI
  const fromHorizontal = Math.min(angle, 180 - angle)
  if (fromHorizontal <= degrees) {
    const y = (w.start.y + w.end.y) / 2
    w.start.y = y
    w.end.y = y
  } else if (Math.abs(angle - 90) <= degrees) {
    const x = (w.start.x + w.end.x) / 2
    w.start.x = x
    w.end.x = x
  }
  return w
}

/** 나란한 벽의 축 좌표를 무리마다 길이로 가중한 평균으로 맞추고 정수로 반올림한다. */
function alignAxes(walls: DraftWall[], tolerance: number) {
  for (const [kind, axis] of [['h', 'y'], ['v', 'x']] as const) {
    const list = walls.filter((w) => orientation(w) === kind).sort((a, b) => a.start[axis] - b.start[axis])
    let group: DraftWall[] = []
    const flush = () => {
      if (group.length === 0) return
      const weight = group.reduce((s, w) => s + distance(w.start, w.end), 0)
      const value = Math.round(group.reduce((s, w) => s + w.start[axis] * distance(w.start, w.end), 0) / weight)
      for (const w of group) { w.start[axis] = value; w.end[axis] = value }
      group = []
    }
    for (const w of list) {
      if (group.length > 0 && w.start[axis] - group[0]!.start[axis] > tolerance) flush()
      group.push(w)
    }
    flush()
  }
}

/** 치수 경계 가까이 있는 축에 나란한 벽을 그 경계로 옮긴다. 가장 가까운 경계 하나만 쓴다. */
function applyGuides(walls: DraftWall[], guides: readonly AxisGuide[], tolerance: number) {
  for (const w of walls) {
    const kind = orientation(w)
    if (kind === 'tilted') continue
    const axis = kind === 'v' ? 'x' : 'y'
    const near = guides
      .filter((g) => g.axis === axis && Math.abs(g.value - w.start[axis]) <= tolerance)
      .sort((a, b) => Math.abs(a.value - w.start[axis]) - Math.abs(b.value - w.start[axis]))[0]
    if (!near) continue
    const value = Math.round(near.value)
    w.start[axis] = value
    w.end[axis] = value
  }
}

/** 두 직선의 교점. 거의 나란하면 null */
function intersection(a: DraftWall, b: DraftWall): Point | null {
  const ax = a.end.x - a.start.x
  const ay = a.end.y - a.start.y
  const bx = b.end.x - b.start.x
  const by = b.end.y - b.start.y
  const cross = ax * by - ay * bx
  if (Math.abs(cross) <= PARALLEL_SIN * Math.hypot(ax, ay) * Math.hypot(bx, by)) return null
  const t = ((b.start.x - a.start.x) * by - (b.start.y - a.start.y) * bx) / cross
  // 축에 나란한 두 벽의 교점은 계산 오차 없이 축 좌표 그대로다.
  if (orientation(a) === 'h' && orientation(b) === 'v') return { x: b.start.x, y: a.start.y }
  if (orientation(a) === 'v' && orientation(b) === 'h') return { x: a.start.x, y: b.start.y }
  return { x: a.start.x + t * ax, y: a.start.y + t * ay }
}

/** 벽 위 위치(start가 0, end가 1) */
function along(w: DraftWall, p: Point): number {
  const dx = w.end.x - w.start.x
  const dy = w.end.y - w.start.y
  return ((p.x - w.start.x) * dx + (p.y - w.start.y) * dy) / (dx * dx + dy * dy)
}

/**
 * 끝점을 가까운 다른 벽과의 교점으로 옮긴다. 모서리(ㄱ), 맞닿음(ㅜ), 모자람, 삐져나옴을 한 규칙으로 다룬다.
 * 교점은 끝점에서 tolerance 안이고, 상대 벽(을 tolerance만큼 늘인 것) 위여야 한다.
 * 두 번 돌려 한쪽이 옮긴 뒤에야 가까워지는 끝점도 붙인다.
 */
function snapEnds(walls: DraftWall[], tolerance: number, minLength: number) {
  for (let pass = 0; pass < 2; pass++) {
    for (const w of walls) {
      for (const end of ['start', 'end'] as const) {
        const p = w[end]
        const q = w[end === 'start' ? 'end' : 'start']
        let best: { point: Point; gap: number } | null = null
        for (const other of walls) {
          if (other === w) continue
          const x = intersection(w, other)
          if (!x) continue
          const gap = distance(p, x)
          if (gap > tolerance || (best && gap >= best.gap)) continue
          const length = distance(other.start, other.end)
          const t = along(other, x)
          if (t < -tolerance / length || t > 1 + tolerance / length) continue
          // 벽이 뒤집히거나 너무 짧아지는 쪽으로는 옮기지 않는다.
          if ((x.x - q.x) * (p.x - q.x) + (x.y - q.y) * (p.y - q.y) <= 0 || distance(q, x) < minLength) continue
          best = { point: x, gap }
        }
        if (best) w[end] = best.point
      }
    }
  }
}

/** 한 줄에 놓인 두 벽의 끝점이 tolerance 안이고 다른 벽에 닿지 않았으면 가운데에서 잇는다. */
function joinCollinearEnds(walls: DraftWall[], tolerance: number) {
  const touches = (p: Point, self: DraftWall) => walls.some((o) => o !== self && distanceToSegment(p, o) <= 1)
  for (const a of walls) {
    for (const b of walls) {
      if (a === b) continue
      for (const ea of ['start', 'end'] as const) {
        for (const eb of ['start', 'end'] as const) {
          const p = a[ea]
          const q = b[eb]
          const gap = distance(p, q)
          if (gap === 0 || gap > tolerance || touches(p, a) || touches(q, b)) continue
          if (intersection(a, b) !== null || distanceToLine(q, a) > 1) continue
          const middle = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
          a[ea] = middle
          b[eb] = { ...middle }
        }
      }
    }
  }
}

function distanceToLine(p: Point, w: DraftWall): number {
  const dx = w.end.x - w.start.x
  const dy = w.end.y - w.start.y
  return Math.abs((p.x - w.start.x) * dy - (p.y - w.start.y) * dx) / Math.hypot(dx, dy)
}

/** 같은 줄에서 겹친 축에 나란한 벽을 하나로 합친다(같은 벽을 두 번 읽은 경우). */
function mergeOverlaps(walls: DraftWall[]): DraftWall[] {
  const result: DraftWall[] = walls.filter((w) => orientation(w) === 'tilted')
  for (const [kind, axis, other] of [['h', 'y', 'x'], ['v', 'x', 'y']] as const) {
    const lines = new Map<number, DraftWall[]>()
    for (const w of walls.filter((x) => orientation(x) === kind)) {
      lines.set(w.start[axis], [...(lines.get(w.start[axis]) ?? []), w])
    }
    for (const line of lines.values()) {
      const spans = line
        .map((w) => ({ w, from: Math.min(w.start[other], w.end[other]), to: Math.max(w.start[other], w.end[other]) }))
        .sort((a, b) => a.from - b.from)
      let current: (typeof spans)[number] | null = null
      for (const span of spans) {
        if (current && span.from < current.to) {
          current.to = Math.max(current.to, span.to)
          current.w.thickness = Math.max(current.w.thickness, span.w.thickness)
          current.w.confidence = Math.max(current.w.confidence, span.w.confidence)
          current.w.sources.push(...span.w.sources)
          continue
        }
        if (current) result.push(spanWall(current, axis, other))
        current = { ...span }
      }
      if (current) result.push(spanWall(current, axis, other))
    }
  }
  return result.sort((a, b) => Math.min(...a.sources) - Math.min(...b.sources))
}

function spanWall(span: { w: DraftWall; from: number; to: number }, axis: 'x' | 'y', other: 'x' | 'y'): DraftWall {
  const { w, from, to } = span
  const forward = w.start[other] <= w.end[other]
  const at = (v: number) => (axis === 'y' ? { x: v, y: w.start.y } : { x: w.start.x, y: v })
  return { ...w, start: at(forward ? from : to), end: at(forward ? to : from), sources: [...w.sources].sort((a, b) => a - b) }
}
