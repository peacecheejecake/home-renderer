import { bodyOutline, doorSwing, unitVector, wallHeight, wallOutline, wallSolids } from './geometry.ts'
import { bodyPoint, placementSolids, type Solid } from './parts.ts'
import { findEntity, type Kind, type Opening, type Placement, type Point, type Scene, type Wall } from './schema.ts'
import { openingSpan } from './topology.ts'

/**
 * 간격, 충돌, 문 열림 계산. 장면에서 매번 계산하며 저장하지 않는다.
 * 모든 판정은 평면의 볼록 다각형과 바닥에서의 높이 구간으로 된 기둥끼리 한다.
 * 배치는 부품(placementSolids) 하나하나가 기둥이고, 설비는 상자 하나, 벽은 문·창을 뺀 조각(wallSolids)이다.
 */

/**
 * 이만큼(mm)까지 겹친 것은 맞닿은 것으로 본다. 기울어진 두 물체의 위치를 정수로 반올림하면
 * 서로 1.41mm까지 파고들 수 있어서, 반올림 오차로 생긴 1mm 겹침이 충돌로 나오지 않게 한다.
 */
export const CONTACT_SLACK = 1.5

/**
 * 문·창 자리를 막는다고 보는 범위. 벽면에서 이만큼(mm) 안에 들어와 문·창의 폭과 높이를 가리면 알린다.
 * 벽에 바짝 붙이지 않고 조금 띄운 장도 창을 가리기 때문이다.
 */
export const OPENING_FRONT = 300

/** 배치의 한 면. 앞면을 보고 섰을 때의 왼쪽과 오른쪽이다(Solid의 -x가 왼쪽). */
export type BodyFace = 'back' | 'right' | 'front' | 'left'
export const BODY_FACES = ['back', 'right', 'front', 'left'] as const satisfies readonly BodyFace[]

/** 간격을 재거나 부딪히는 대상 */
export interface ClearanceTarget {
  kind: Extract<Kind, 'walls' | 'fixtures' | 'placements'>
  id: string
}

/**
 * 한 면에서 처음 닿는 것까지의 간격. 배치를 그 면의 방향으로 밀었을 때 처음 부딪히는 것이다.
 * 높이가 겹치지 않는 것은 건너뛴다. 문·창 자리는 벽으로 친다. 깔개는 벽만 보고, 다른 가구는 깔개를 보지 않는다.
 */
export interface Gap {
  face: BodyFace
  /** 간격(mm, 정수). 겹치면 overlap이 true이고 0이다. 닿는 것이 없으면 null이다. */
  distance: number | null
  /**
   * 이 면 쪽에서 겹친 것이 있다. 면을 가로지르거나, 부품과 겹치면서 부품의 앞쪽 절반까지 나온 것이다.
   * 그래서 같은 자리에 겹쳐 놓은 가구는 네 면 모두 겹침이고, 뒤의 벽을 파고든 가구의 앞면은 겹침이 아니다.
   * CONTACT_SLACK 이하로 겹친 것은 맞닿은 것(간격 0)이다.
   */
  overlap: boolean
  /** 닿는 대상. 없으면 null */
  target: ClearanceTarget | null
  /**
   * 재는 선의 양 끝(평면 좌표). from은 배치에서 먼저 닿는 부품의 면 위, to는 대상 위다.
   * 겹치면 두 점이 같고, 닿는 것이 없으면 둘 다 면의 가운데다.
   */
  from: Point
  to: Point
}

/**
 * 배치가 일으키는 문제의 종류. 모두 경고이며 배치를 막지 않는다.
 * - collision: 가구끼리, 또는 가구와 설비가 부딪힌다.
 * - wall: 가구가 벽을 파고든다. 문·창 자리는 벽이 아니다.
 * - void: 빈 공간이 낀 충돌(빈 공간과 가구·설비·벽·다른 빈 공간)
 * - door-swing: 여닫이문이 열리는 부채꼴을 침범한다.
 * - opening: 문·창·출입구 자리를 막는다. 여닫이문의 부채꼴을 침범한 배치는 door-swing으로만 알린다.
 */
export type ConflictKind = 'collision' | 'wall' | 'void' | 'door-swing' | 'opening'

export interface Conflict {
  kind: ConflictKind
  /** 문제를 일으킨 배치. 배치 둘이 부딪히면 장면에서 먼저 나온 것이다. */
  placementId: string
  /** 상대. 배치, 설비, 벽, 문·창 */
  target: { kind: Extract<Kind, 'walls' | 'fixtures' | 'placements' | 'openings'>; id: string }
}

// ---- 기둥 ----

interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

/** 평면에서 볼록 다각형이고 높이 구간을 가진 기둥 */
interface Prism {
  outline: Point[]
  bottom: number
  top: number
  bounds: Bounds
  /** 분리축 검사에 쓰는 축(단위 벡터). 나란한 변은 하나만 둔다. 높이와 외곽 상자로 걸러지지 않을 때만 만든다. */
  axes: () => Point[]
}

function boundsOf(points: readonly Point[]): Bounds {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
}

function axesOf(outline: readonly Point[]): Point[] {
  const axes: Point[] = []
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (length < 1e-9) return
    const axis = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length }
    if (!axes.some((o) => Math.abs(o.x * axis.y - o.y * axis.x) < 1e-9)) axes.push(axis)
  })
  return axes
}

/** 처음 부를 때 한 번만 계산한다. */
function lazy<T>(make: () => T): () => T {
  let value: T | undefined
  return () => (value ??= make())
}

function prism(outline: Point[], bottom: number, top: number): Prism {
  return { outline, bottom, top, bounds: boundsOf(outline), axes: lazy(() => axesOf(outline)) }
}

/**
 * 반지름이 r인 원을 오차 0.25mm 안에서 따라가는 꼭짓점 수. 4의 배수라 축 방향의 끝은 정확하다.
 * 지름 1m의 원탁은 100각형, 다리 굵기 5cm는 24각형이다.
 */
function circleSegments(radius: number): number {
  if (radius <= 0.5) return 8
  const step = Math.acos(Math.max(-1, 1 - 0.25 / radius))
  return Math.min(256, Math.max(8, Math.ceil(Math.PI / step / 4) * 4))
}

/** 부품의 평면 모양(배치 기준 좌표). 원기둥은 상자에 내접한 타원을 다각형으로 바꾼다. */
function solidLocalOutline(solid: Solid): Point[] {
  const { min, max } = solid
  if (solid.type === 'box') return [{ x: min.x, y: min.y }, { x: max.x, y: min.y }, { x: max.x, y: max.y }, { x: min.x, y: max.y }]
  const center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }
  const [rx, ry] = [(max.x - min.x) / 2, (max.y - min.y) / 2]
  const n = circleSegments(Math.max(rx, ry))
  return Array.from({ length: n }, (_, i) => {
    const angle = (2 * Math.PI * i) / n
    const [cos, sin] = i % (n / 4) === 0 ? [[1, 0, -1, 0][i / (n / 4)]!, [0, 1, 0, -1][i / (n / 4)]!] : [Math.cos(angle), Math.sin(angle)]
    return { x: center.x + rx * cos, y: center.y + ry * sin }
  })
}

/** 높이 구간이 CONTACT_SLACK보다 많이 겹친다. 맞닿은 것(벽걸이 장의 아랫면과 책상 윗면)은 겹치지 않는다. */
const heightsOverlap = (a: Pick<Prism, 'bottom' | 'top'>, b: Pick<Prism, 'bottom' | 'top'>) =>
  Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom) > CONTACT_SLACK

const boundsOverlap = (a: Bounds, b: Bounds) =>
  Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > CONTACT_SLACK &&
  Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > CONTACT_SLACK

/**
 * 두 볼록 다각형이 서로 파고든 깊이(분리축 정리). 떨어져 있으면 0 이하다.
 * limit을 넘지 않는 축을 찾으면 바로 멈춘다.
 */
function penetration(a: Prism, b: Prism, limit: number): number {
  let depth = Infinity
  for (const axis of [...a.axes(), ...b.axes()]) {
    let [minA, maxA, minB, maxB] = [Infinity, -Infinity, Infinity, -Infinity]
    for (const p of a.outline) {
      const t = p.x * axis.x + p.y * axis.y
      minA = Math.min(minA, t)
      maxA = Math.max(maxA, t)
    }
    for (const p of b.outline) {
      const t = p.x * axis.x + p.y * axis.y
      minB = Math.min(minB, t)
      maxB = Math.max(maxB, t)
    }
    depth = Math.min(depth, Math.min(maxA, maxB) - Math.max(minA, minB))
    if (depth <= limit) return depth
  }
  return depth
}

/** 두 기둥이 CONTACT_SLACK보다 깊이 겹친다. */
const prismsOverlap = (a: Prism, b: Prism) =>
  heightsOverlap(a, b) && boundsOverlap(a.bounds, b.bounds) && penetration(a, b, CONTACT_SLACK) > CONTACT_SLACK

// ---- 장면의 물체 ----

interface Shape {
  target: ClearanceTarget
  /** 전체 상자. 먼저 이것으로 거른다. */
  whole: Prism
  /** 부품. 전체 상자가 겹치면 이것끼리 다시 본다. 부품이 많은 가구가 흔하지 않도록 처음 부를 때 만든다. */
  parts: () => Prism[]
  rug: boolean
  void: boolean
}

type Body = Pick<Placement, 'position' | 'rotation' | 'size'>

const wholePrism = (body: Body) =>
  prism(bodyOutline(body), body.position.elevation, body.position.elevation + body.size.height)

function placementShape(scene: Scene, placement: Placement): Shape {
  const elevation = placement.position.elevation
  const version = placement.item.type === 'furniture'
    ? findEntity(scene, 'furnitureVersions', placement.item.variantVersionId)
    : undefined
  return {
    target: { kind: 'placements', id: placement.id },
    whole: wholePrism(placement),
    parts: lazy(() => placementSolids(scene, placement).solids.map((s) => prism(
      solidLocalOutline(s).map((p) => bodyPoint(placement, p)), elevation + s.min.z, elevation + s.max.z,
    ))),
    rug: version?.rug === true,
    void: placement.item.type === 'void',
  }
}

/** 충돌을 볼 때의 벽. 문·창 자리를 뺀 조각들이다. 높이를 알 수 없는 벽(층이 없음)은 빼고 null이다. */
function wallShape(scene: Scene, wall: Wall, openings: readonly Opening[]): Shape | null {
  const height = wallHeight(scene, wall)
  const outline = wallOutline(wall)
  if (height === undefined || outline.length === 0) return null
  return {
    target: { kind: 'walls', id: wall.id },
    whole: prism(outline, 0, height),
    parts: lazy(() => wallSolids(wall, height, openings).map((s) =>
      prism(wallOutline({ start: s.start, end: s.end, thickness: wall.thickness }), s.bottom, s.top))),
    rug: false,
    void: false,
  }
}

/** 두 물체가 부딪힌다. 전체 상자가 겹칠 때만, 상대의 전체 상자에 걸친 부품끼리 본다. */
function shapesCollide(a: Shape, b: Shape): boolean {
  if (!prismsOverlap(a.whole, b.whole)) return false
  const near = (parts: Prism[], other: Prism) =>
    parts.filter((p) => heightsOverlap(p, other) && boundsOverlap(p.bounds, other.bounds))
  const [mine, theirs] = [near(a.parts(), b.whole), near(b.parts(), a.whole)]
  return mine.some((p) => theirs.some((q) => prismsOverlap(p, q)))
}

/** 여닫이문이 열리는 부채꼴. 볼록 다각형이며 호 위의 꼭짓점은 정확히 원 위에 있다. */
function swingPrism(wall: Wall, opening: Opening): Prism | null {
  const swing = doorSwing(wall, opening)
  if (!swing) return null
  const { hinge, closed, open, radius, clockwise } = swing
  const start = Math.atan2(closed.y - hinge.y, closed.x - hinge.x)
  const turn = clockwise ? 1 : -1
  const n = Math.max(2, circleSegments(radius) / 4)
  const arc = Array.from({ length: n - 1 }, (_, i) => {
    const angle = start + (turn * (Math.PI / 2) * (i + 1)) / n
    return { x: hinge.x + radius * Math.cos(angle), y: hinge.y + radius * Math.sin(angle) }
  })
  return prism([hinge, closed, ...arc, open], opening.sillHeight, opening.sillHeight + opening.height)
}

/** 문·창 자리와 그 앞뒤로 OPENING_FRONT만큼의 범위 */
function openingZone(wall: Wall, opening: Opening): Prism | null {
  const { start, end } = openingSpan(wall, opening)
  const outline = wallOutline({ start, end, thickness: wall.thickness + 2 * OPENING_FRONT })
  if (outline.length === 0) return null
  return prism(outline, opening.sillHeight, opening.sillHeight + opening.height)
}

const touchesRegion = (shape: Shape, region: Prism) =>
  prismsOverlap(shape.whole, region) && shape.parts().some((p) => prismsOverlap(p, region))

// ---- 충돌과 문 ----

/**
 * 배치가 일으키는 충돌과 문·창 문제. 적어도 한쪽이 배치인 것만 찾는다(설비끼리, 설비와 벽은 보지 않는다).
 * 맞닿은 것과 CONTACT_SLACK 이하로 겹친 것은 충돌이 아니다. 높이가 겹치지 않는 것도 아니다.
 * 깔개는 가구·설비·빈 공간, 문·창과 부딪히지 않고 벽과만 부딪힌다.
 * only를 주면 그 배치가 낀 것만 찾는다. 끄는 동안 움직이는 배치만 볼 때 쓴다.
 * 같은 쌍은 한 번만 나온다. 순서는 층, 배치, 상대(배치, 설비, 벽, 문·창) 순서다.
 */
export function findConflicts(scene: Scene, only?: readonly string[]): Conflict[] {
  const conflicts: Conflict[] = []
  const focus = only ? new Set(only) : null
  const openings = Object.values(scene.openings)
  for (const levelId of Object.keys(scene.levels)) {
    const placements = Object.values(scene.placements).filter((p) => p.levelId === levelId)
    if (placements.length === 0) continue
    const shapes = placements.map((p) => placementShape(scene, p))
    const fixtures = Object.values(scene.fixtures).filter((f) => f.levelId === levelId)
      .map((f): Shape => {
        const whole = wholePrism(f)
        return { target: { kind: 'fixtures', id: f.id }, whole, parts: () => [whole], rug: false, void: false }
      })
    const walls = Object.values(scene.walls).filter((w) => w.levelId === levelId)
    const wallShapes = walls.map((w) => wallShape(scene, w, openings)).filter((s) => s !== null)
    const regions = openings.flatMap((opening) => {
      const wall = findEntity(scene, 'walls', opening.position.wallId)
      if (wall?.levelId !== levelId) return []
      return [{ opening, swing: swingPrism(wall, opening), zone: openingZone(wall, opening) }]
    })

    shapes.forEach((shape, i) => {
      const id = shape.target.id
      const report = (kind: ConflictKind, target: Conflict['target']) => conflicts.push({ kind, placementId: id, target })
      const focused = !focus || focus.has(id)
      const bodies = [...shapes.slice(i + 1), ...fixtures]
      for (const other of bodies) {
        if (!focused && !focus?.has(other.target.id)) continue
        if (shape.rug || other.rug) continue
        if (shapesCollide(shape, other)) report(shape.void || other.void ? 'void' : 'collision', other.target)
      }
      if (!focused) return
      for (const wall of wallShapes) {
        if (shapesCollide(shape, wall)) report(shape.void ? 'void' : 'wall', wall.target)
      }
      if (shape.rug) return
      for (const { opening, swing, zone } of regions) {
        const target = { kind: 'openings', id: opening.id } as const
        if (swing && touchesRegion(shape, swing)) report('door-swing', target)
        else if (zone && touchesRegion(shape, zone)) report('opening', target)
      }
    })
  }
  return conflicts
}

// ---- 간격 ----

/** 면마다 배치 기준 좌표(x, y)를 (면을 따라가는 u, 면 밖으로 나가는 v)로 바꾸는 방법 */
const FRAMES: Record<BodyFace, { swap: boolean; sign: 1 | -1 }> = {
  front: { swap: false, sign: 1 },
  back: { swap: false, sign: -1 },
  right: { swap: true, sign: 1 },
  left: { swap: true, sign: -1 },
}

interface Local { u: number; v: number }

const toFrame = (face: BodyFace, p: Point): Local => {
  const { swap, sign } = FRAMES[face]
  return swap ? { u: p.y, v: sign * p.x } : { u: p.x, v: sign * p.y }
}
const fromFrame = (face: BodyFace, { u, v }: Local): Point => {
  const { swap, sign } = FRAMES[face]
  return swap ? { x: sign * v, y: u } : { x: u, y: sign * v }
}

/** 평면 좌표를 배치 기준 좌표로. bodyPoint의 반대다. */
function localPoint({ position, rotation }: Body, p: Point): Point {
  const { x: cos, y: sin } = unitVector(rotation)
  const [dx, dy] = [p.x - position.x, p.y - position.y]
  return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos }
}

/**
 * 볼록 다각형에서 lo ≤ u ≤ hi인 부분의 v 범위와, 가장 작은 v가 나오는 u 구간의 가운데.
 * 그 띠에 걸치지 않으면 null.
 */
function clipStrip(points: readonly Local[], lo: number, hi: number) {
  const inside: Local[] = []
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]!
    if (p.u >= lo && p.u <= hi) inside.push(p)
    for (const at of [lo, hi]) {
      if ((p.u - at) * (q.u - at) < 0) inside.push({ u: at, v: p.v + ((at - p.u) / (q.u - p.u)) * (q.v - p.v) })
    }
  })
  if (inside.length === 0) return null
  const vs = inside.map((p) => p.v)
  const [min, max] = [Math.min(...vs), Math.max(...vs)]
  const nearest = inside.filter((p) => p.v <= min + 1e-6).map((p) => p.u)
  return { min, max, u: (Math.min(...nearest) + Math.max(...nearest)) / 2 }
}

export interface GapOptions {
  /** 간격을 재지 않을 배치와 설비의 id. 함께 옮기는 얹힌 가구 등 */
  ignore?: readonly string[]
}

/**
 * 배치의 네 면(뒤, 오른쪽, 앞, 왼쪽 순서)마다 처음 닿는 것까지의 간격.
 * 장면에 아직 없는 위치(끄는 중)도 잴 수 있도록 배치를 직접 받는다. 장면에 같은 id의 배치가 있으면 그것은 빼고 잰다.
 * 같은 층의 벽(문·창 자리 포함, 벽 높이까지), 설비, 다른 배치의 부품을 본다. 배치 자신도 부품마다 잰다.
 * 그래서 식탁 아래로 넣은 의자의 앞면은 상판에 걸리는 등받이나 다리에서 잰다.
 * 가구를 그 면의 방향으로 밀어 처음 닿는 거리이므로, 면의 폭 안에 일부만 걸친 것도 닿는다.
 * 폭의 양 끝에서 CONTACT_SLACK 안쪽만 보아 옆에 맞닿은 것은 앞뒤의 대상이 되지 않는다.
 */
export function placementGaps(scene: Scene, placement: Placement, options: GapOptions = {}): Gap[] {
  const ignore = new Set([placement.id, ...(options.ignore ?? [])])
  const subject = placementShape(scene, placement)
  const { solids } = placementSolids(scene, placement)
  const elevation = placement.position.elevation

  // 대상마다 전체 모양으로 먼저 거르고, 띠에 걸칠 수 있을 때만 부품을 펼친다.
  const shapes: Shape[] = []
  for (const wall of Object.values(scene.walls)) {
    if (wall.levelId !== placement.levelId) continue
    const height = wallHeight(scene, wall)
    const outline = wallOutline(wall)
    if (height === undefined || outline.length === 0) continue
    // 간격에서는 문·창 자리도 벽이다.
    const whole = prism(outline, 0, height)
    shapes.push({ target: { kind: 'walls', id: wall.id }, whole, parts: () => [whole], rug: false, void: false })
  }
  if (!subject.rug) {
    for (const fixture of Object.values(scene.fixtures)) {
      if (fixture.levelId !== placement.levelId || ignore.has(fixture.id)) continue
      const whole = wholePrism(fixture)
      shapes.push({ target: { kind: 'fixtures', id: fixture.id }, whole, parts: () => [whole], rug: false, void: false })
    }
    for (const other of Object.values(scene.placements)) {
      if (other.levelId !== placement.levelId || ignore.has(other.id)) continue
      const shape = placementShape(scene, other)
      if (!shape.rug) shapes.push(shape)
    }
  }
  /** 배치 기준 좌표로 옮긴 기둥. 면의 좌표는 필요할 때 만든다. */
  const localize = (p: Prism) => {
    const points = p.outline.map((q) => localPoint(placement, q))
    return { bottom: p.bottom, top: p.top, points, bounds: boundsOf(points), framed: new Map<BodyFace, Local[]>() }
  }
  type LocalPrism = ReturnType<typeof localize>
  const groups = shapes.map((shape) => ({
    target: shape.target,
    whole: localize(shape.whole),
    parts: lazy(() => shape.parts().map(localize)),
  }))
  /** 면의 좌표에서 u 범위와 가장 큰 v */
  const extent = (face: BodyFace, { bounds }: LocalPrism) => {
    const [a, b] = [toFrame(face, { x: bounds.minX, y: bounds.minY }), toFrame(face, { x: bounds.maxX, y: bounds.maxY })]
    return { lo: Math.min(a.u, b.u), hi: Math.max(a.u, b.u), v: Math.max(a.v, b.v), near: Math.min(a.v, b.v) }
  }

  return BODY_FACES.map((face): Gap => {
    let best: { distance: number; target: ClearanceTarget; u: number; from: number } | null = null
    let overlap: { target: ClearanceTarget; u: number; at: number } | null = null
    for (const solid of solids) {
      const [a, b] = [toFrame(face, solid.min), toFrame(face, solid.max)]
      const [left, right] = [Math.min(a.u, b.u), Math.max(a.u, b.u)]
      const [trail, lead] = [Math.min(a.v, b.v), Math.max(a.v, b.v)]
      // 이 부품의 가운데보다 앞쪽(면 쪽)으로 나와 있지 않은 것은 뒤나 반대쪽 면의 일이다.
      const reach = Math.max(trail + CONTACT_SLACK, (trail + lead) / 2)
      const span = { bottom: elevation + solid.min.z, top: elevation + solid.max.z }
      // 폭이 아주 좁은 부품(다리)은 가운데 선 하나로 잰다.
      const [lo, hi] = right - left > 2 * CONTACT_SLACK ? [left + CONTACT_SLACK, right - CONTACT_SLACK] : [(left + right) / 2, (left + right) / 2]
      const misses = (p: LocalPrism) => {
        const e = extent(face, p)
        // 이미 찾은 것보다 먼 것은 볼 필요가 없다. 그 앞에서 겹칠 수도 없다.
        return !heightsOverlap(span, p) || e.hi < lo || e.lo > hi || e.v <= reach ||
          (best !== null && e.near - lead >= best.distance)
      }
      for (const group of groups) {
        if (misses(group.whole)) continue
        for (const part of group.parts()) {
          if (misses(part)) continue
          let framed = part.framed.get(face)
          if (!framed) part.framed.set(face, (framed = part.points.map((p) => toFrame(face, p))))
          const range = clipStrip(framed, lo, hi)
          if (!range || range.max <= reach) continue
          // 이 부품과 겹친다. 앞면을 가로지르거나, 부품 안에 들어 있으면서 앞쪽 절반에 걸친 것이다.
          if (range.min < lead - CONTACT_SLACK) {
            overlap ??= { target: group.target, u: range.u, at: Math.min(lead, Math.max(trail, range.min)) }
            continue
          }
          const distance = Math.max(0, range.min - lead)
          if (!best || distance < best.distance) best = { distance, target: group.target, u: range.u, from: lead }
        }
      }
    }
    const plan = (u: number, v: number) => bodyPoint(placement, fromFrame(face, { u, v }))
    if (overlap) {
      const at = plan(overlap.u, overlap.at)
      return { face, distance: 0, overlap: true, target: overlap.target, from: at, to: { ...at } }
    }
    if (best) {
      return {
        face, distance: Math.round(best.distance), overlap: false, target: best.target,
        from: plan(best.u, best.from), to: plan(best.u, best.from + best.distance),
      }
    }
    const middle = faceMiddle(placement, face)
    return { face, distance: null, overlap: false, target: null, from: middle, to: { ...middle } }
  })
}

function faceMiddle(placement: Placement, face: BodyFace): Point {
  const { width, depth } = placement.size
  const local = { front: { x: 0, y: depth / 2 }, back: { x: 0, y: -depth / 2 }, right: { x: width / 2, y: 0 }, left: { x: -width / 2, y: 0 } }[face]
  return bodyPoint(placement, local)
}
