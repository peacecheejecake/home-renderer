import {
  bodyOutline, bodyPoint, distance, doorSwing, faceContains, findEntity, openingSpan, roomRegions, unitVector,
  wallHeight, type Face, type Point, type Scene, type Solid, type Wall,
} from '@home-renderer/scene-core'
import {
  bodyOf, commonOptions, emptyDrawing, lighten, missingNotice, sortedScene, type Body, type CommonOptions,
} from './common.ts'
import { INK, PAPER, chainDimensions } from './dimensions.ts'
import { mergeStraight, wallsAlong } from './plan.ts'
import { shapesBounds, type Drawing, type Notice, type Shape, type Stroke } from './shapes.ts'
import { TextLayout, withRef } from './text.ts'

/** 벽 앞에서 가구를 찾는 기본 깊이(mm) */
export const DEFAULT_ELEVATION_DEPTH = 1000

export interface ElevationOptions extends CommonOptions {
  roomId: string
  /** 바라볼 벽. 같은 면으로 이어진 벽 조각은 함께 그린다. */
  wallId: string
  /** 벽의 어느 면인지(벽의 start에서 end를 볼 때). 없으면 방에 닿은 면이 긴 쪽 */
  side?: 'left' | 'right'
  /** 벽면에서 이 거리(mm) 안에 걸친 가구를 그린다. 기본 1,000 */
  depth?: number
  /**
   * 벽면 근처의 평면 좌표. 고른 벽이 방에 떨어진 두 군데 이상으로 닿으면 이 점에 가까운 벽면을 그린다.
   * 평면도에서 누른 점이나 elevationWalls의 at을 넘긴다. 없으면 고른 벽이 가장 길게 닿은 벽면이다.
   */
  at?: Point
}

/** 방 안에서 바라볼 수 있는 벽면 하나. 같은 면으로 이어진 벽 조각을 묶는다. */
export interface ElevationWall {
  /** 대표 벽. 방에 닿은 길이가 가장 긴 조각이다. elevationDrawing의 wallId로 쓴다. */
  wallId: string
  side: 'left' | 'right'
  /** 이 면을 이루는 벽들 */
  wallIds: string[]
  /** 방에서 보이는 면의 길이(mm, 안목) */
  length: number
  /** 벽면 가운데의 평면 좌표. 같은 벽이 방에 두 군데 이상 닿을 때 어느 벽면인지 가린다. */
  at: Point
}

const WALL_FILL = '#f3f4f6'
const FIXTURE_FILL = '#e5e7eb'
const FURNITURE_FILL = '#d1d5db'
const MISSING_INK = '#b91c1c'
const TOLERANCE = 2

const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}

/** 벽면이 놓인 평면. n은 벽에서 방 쪽을 향하고, 평면 위의 점 p는 dot(p, n) = c다. */
interface Plane {
  n: Point
  c: number
  /** 방에 닿은 변마다: h = dot(p, r)로 잰 구간(r은 방에서 벽을 볼 때의 오른쪽)과 벽 id별로 닿은 길이 */
  edges: { span: [number, number]; walls: Map<string, number> }[]
  wallSide: Map<string, 'left' | 'right'>
}

/** 한 평면에서 이어진 벽면 하나 */
interface Surface {
  plane: Plane
  span: [number, number]
  walls: Map<string, number>
}

const rightOf = (n: Point): Point => ({ x: n.y, y: -n.x })

/** 방의 안쪽 면을 벽면의 평면별로 묶는다. */
function planesOf(face: Face, walls: readonly Wall[]): Plane[] {
  const planes: Plane[] = []
  for (const piece of face.inner) {
    for (const ring of [piece.outline, ...piece.holes]) {
      const points = mergeStraight(ring)
      for (let i = 0; i < points.length; i++) {
        const a = points[i]!
        const b = points[(i + 1) % points.length]!
        if (distance(a, b) < 1) continue
        const along = wallsAlong(walls, a, b)
        if (along.length === 0) continue
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        const first = along[0]!
        const v = unit(first.start, first.end)
        const left = { x: v.y, y: -v.x }
        const sign = Math.sign(dot(sub(middle, first.start), left)) || 1
        const n = { x: left.x * sign, y: left.y * sign }
        const c = dot(middle, n)
        let plane = planes.find((p) => dot(p.n, n) > 1 - 1e-6 && Math.abs(p.c - c) < TOLERANCE)
        if (!plane) {
          plane = { n, c, edges: [], wallSide: new Map() }
          planes.push(plane)
        }
        const r = rightOf(n)
        const [ha, hb] = [dot(a, r), dot(b, r)]
        const span: [number, number] = [Math.min(ha, hb), Math.max(ha, hb)]
        const touching = new Map<string, number>()
        for (const w of along) {
          const vw = unit(w.start, w.end)
          const side = dot({ x: vw.y, y: -vw.x }, n) > 0 ? 'left' : 'right'
          const [s, e] = [dot(w.start, r), dot(w.end, r)]
          touching.set(w.id, Math.max(0, Math.min(span[1], Math.max(s, e)) - Math.max(span[0], Math.min(s, e))))
          plane.wallSide.set(w.id, side)
        }
        plane.edges.push({ span, walls: touching })
      }
    }
  }
  return planes
}

/**
 * 평면마다 변을 이어 붙인 벽면들. 틈이 TOLERANCE 이하면 이어진 것으로 본다.
 * 같은 평면이어도 떨어져 있으면(ㄷ자 방의 양쪽 끝 등) 다른 벽면이다.
 */
function surfacesOf(planes: readonly Plane[]): Surface[] {
  return planes.flatMap((plane) => {
    const edges = [...plane.edges].sort((a, b) => a.span[0] - b.span[0])
    const out: Surface[] = []
    for (const edge of edges) {
      const last = out.at(-1)
      if (last && edge.span[0] <= last.span[1] + TOLERANCE) {
        last.span[1] = Math.max(last.span[1], edge.span[1])
      } else {
        out.push({ plane, span: [...edge.span], walls: new Map() })
      }
      const target = out.at(-1)!
      for (const [id, length] of edge.walls) target.walls.set(id, (target.walls.get(id) ?? 0) + length)
    }
    return out
  })
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const longest = (walls: Map<string, number>) => [...walls].sort((a, b) => b[1] - a[1] || byId(a[0], b[0]))[0]![0]

/** 벽면의 가운데 점(평면 좌표) */
function middleOf(surface: Surface): Point {
  const { n, c } = surface.plane
  const r = rightOf(n)
  const h = (surface.span[0] + surface.span[1]) / 2
  return { x: r.x * h + n.x * c, y: r.y * h + n.y * c }
}

function surfacesIn(scene: Scene, roomId: string) {
  const room = findEntity(scene, 'rooms', roomId)
  if (!room) return null
  const face = roomRegions(scene, room.levelId).regions.get(roomId)
  if (!face) return { room, face: null, surfaces: [] }
  const walls = Object.values(scene.walls).filter((w) => w.levelId === room.levelId && distance(w.start, w.end) > 0)
  return { room, face, surfaces: surfacesOf(planesOf(face, walls)) }
}

/**
 * 방 안에서 입면도로 볼 수 있는 벽면들. 방이 없거나 닫히지 않았으면 빈 목록이다.
 * 항목의 wallId, side, at을 그대로 elevationDrawing에 넘기면 그 벽면을 그린다.
 */
export function elevationWalls(input: Scene, roomId: string): ElevationWall[] {
  const found = surfacesIn(sortedScene(input), roomId)
  if (!found) return []
  return found.surfaces.map((surface) => {
    const wallId = longest(surface.walls)
    return {
      wallId, side: surface.plane.wallSide.get(wallId)!, wallIds: [...surface.walls.keys()].sort(byId),
      length: surface.span[1] - surface.span[0], at: middleOf(surface),
    }
  })
}

/** 부품이 평면 방향 d로 차지하는 구간 */
function extent(body: Body, solid: Solid, d: Point): [number, number] {
  const { min, max } = solid
  const { position, rotation } = body.entity
  if (solid.type === 'box') {
    const values = [
      { x: min.x, y: min.y }, { x: max.x, y: min.y }, { x: max.x, y: max.y }, { x: min.x, y: max.y },
    ].map((p) => dot(bodyPoint(body.entity, p), d))
    return [Math.min(...values), Math.max(...values)]
  }
  // 세운 원기둥(타원기둥)은 방향 d로 본 반지름이 두 반지름을 그 방향으로 합친 길이다.
  const center = bodyPoint({ position, rotation }, { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 })
  const { x: cos, y: sin } = unitVector(rotation)
  const local = { x: d.x * cos + d.y * sin, y: -d.x * sin + d.y * cos }
  const half = Math.hypot(((max.x - min.x) / 2) * local.x, ((max.y - min.y) / 2) * local.y)
  const middle = dot(center, d)
  return [middle - half, middle + half]
}

/**
 * 입면도. 방 안에서 벽을 정면으로 바라본 모습을 원근 없이 그린다. 왼쪽과 오른쪽은 방 안에 선 사람의 좌우다.
 * 같은 면으로 이어진 벽 조각은 한 벽으로 그리고, 다른 방에 닿은 구간은 뺀다.
 * 벽면에서 depth 안에 걸친 가구와 설비를 그리며, 벽에서 가까운(보는 사람에게서 먼) 것부터 그려 앞의 것이 뒤를 가린다.
 * 치수는 벽 안쪽 면 기준이고 높이는 바닥에서 잰다.
 */
export function elevationDrawing(input: Scene, options: ElevationOptions): Drawing {
  const { names, dimensions, scale, measure } = commonOptions(options)
  const depth = options.depth ?? DEFAULT_ELEVATION_DEPTH
  if (!Number.isFinite(depth) || depth < 0) throw new RangeError('깊이는 0 이상이어야 합니다')
  const scene = sortedScene(input)
  const room = findEntity(scene, 'rooms', options.roomId)
  if (!room) {
    return emptyDrawing('elevation', '입면도', scale, [{ code: 'ROOM_NOT_FOUND', id: options.roomId, message: '방을 찾을 수 없습니다' }])
  }
  const title = `${room.name || '방'} 입면도`
  const chosen = findEntity(scene, 'walls', options.wallId)
  if (!chosen || chosen.levelId !== room.levelId) {
    return emptyDrawing('elevation', title, scale, [{ code: 'WALL_NOT_FOUND', id: options.wallId, message: '이 방의 층에서 벽을 찾을 수 없습니다' }])
  }
  const found = surfacesIn(scene, room.id)!
  const face = found.face
  if (!face) {
    return emptyDrawing('elevation', title, scale, [{
      code: 'ROOM_NOT_CLOSED', id: room.id, message: `${room.name || '방'}을 둘러싼 벽이 끊겨 있어 벽면을 구할 수 없습니다`,
    }])
  }
  const levelWalls = Object.values(scene.walls).filter((w) => w.levelId === room.levelId && distance(w.start, w.end) > 0)
  // 고른 벽이 닿은 벽면 가운데 at에 가장 가까운 것, at이 없으면 고른 벽이 가장 길게 닿은 것
  const near = (s: Surface) => {
    if (!options.at) return 0
    const h = dot(options.at, rightOf(s.plane.n))
    const along = Math.max(0, s.span[0] - h, h - s.span[1])
    return Math.hypot(along, dot(options.at, s.plane.n) - s.plane.c)
  }
  const surface = found.surfaces
    .filter((s) => (s.walls.get(chosen.id) ?? 0) > 0 && (!options.side || s.plane.wallSide.get(chosen.id) === options.side))
    .sort((a, b) => near(a) - near(b) || b.walls.get(chosen.id)! - a.walls.get(chosen.id)!)[0]
  if (!surface) {
    return emptyDrawing('elevation', title, scale, [{ code: 'WALL_NOT_IN_ROOM', id: chosen.id, message: '고른 벽이 이 방에 닿지 않습니다' }])
  }

  const { n, c } = surface.plane
  const r = rightOf(n)
  const [h0, h1] = surface.span
  const width = h1 - h0
  const x = (h: number) => h - h0

  const level = findEntity(scene, 'levels', room.levelId)
  const heightOf = (w: Wall) => wallHeight(scene, w) ?? level?.ceilingHeight ?? 2400
  // 같은 평면에 있는 벽: 나란하고, 방 쪽 면이 평면 위에 있다.
  const planeWalls = levelWalls.flatMap((w) => {
    const v = unit(w.start, w.end)
    if (Math.abs(dot(v, n)) > 1e-3) return []
    if (Math.abs(dot(w.start, n) + w.thickness / 2 - c) > TOLERANCE) return []
    const [s, e] = [dot(w.start, r), dot(w.end, r)]
    const [a, b] = [Math.max(h0, Math.min(s, e)), Math.min(h1, Math.max(s, e))]
    return b - a >= 1 ? [{ wall: w, a, b, height: heightOf(w) }] : []
  })

  const thin: Stroke = { color: INK, width: PAPER.thin * scale }
  const medium: Stroke = { color: INK, width: PAPER.medium * scale }
  const hairline: Stroke = { color: INK, width: PAPER.hairline * scale }
  const shapes: Shape[] = []
  const notices: Notice[] = []
  const rect = (left: number, right: number, bottom: number, top: number): Point[] =>
    // -0은 JSON을 거치면 0이 되어 같은 도면이 달라 보이므로 0으로 둔다.
    [{ x: left, y: -top + 0 }, { x: right, y: -top + 0 }, { x: right, y: -bottom + 0 }, { x: left, y: -bottom + 0 }]

  for (const { wall, a, b, height } of planeWalls) {
    shapes.push({ ref: { kind: 'walls', id: wall.id }, type: 'polygon', layer: 'wall', outline: rect(x(a), x(b), 0, height), holes: [], fill: WALL_FILL, stroke: medium })
  }
  const ceiling = level?.ceilingHeight
  if (ceiling !== undefined && planeWalls.some((w) => w.height !== ceiling)) {
    shapes.push({ type: 'line', layer: 'ceiling', points: [{ x: 0, y: -ceiling }, { x: width, y: -ceiling }], stroke: { ...thin, dash: [4 * scale, 2 * scale] } })
  }

  // 문·창
  const openingRanges: [number, number][] = []
  const openingHeights: { right: number; sill: number; top: number }[] = []
  for (const { wall, height } of planeWalls) {
    for (const opening of Object.values(scene.openings)) {
      if (opening.position.wallId !== wall.id) continue
      const span = openingSpan(wall, opening)
      const [s, e] = [dot(span.start, r), dot(span.end, r)]
      const [a, b] = [Math.max(h0, Math.min(s, e)), Math.min(h1, Math.max(s, e))]
      if (b - a < 1) continue
      const top = Math.min(opening.sillHeight + opening.height, height)
      if (top <= opening.sillHeight) continue
      const [left, right] = [x(a), x(b)]
      openingRanges.push([left, right])
      openingHeights.push({ right, sill: opening.sillHeight, top })
      const outline = rect(left, right, opening.sillHeight, top)
      const passage = opening.kind === 'passage'
      shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'polygon', layer: 'opening', outline, holes: [], fill: '#ffffff', stroke: passage ? { ...thin, dash: [3 * scale, 2 * scale] } : thin })
      const middle = (left + right) / 2
      if (opening.kind === 'window') {
        const inset = Math.min(right - left, top - opening.sillHeight) * 0.06
        shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'polygon', layer: 'opening', outline: rect(left + inset, right - inset, opening.sillHeight + inset, top - inset), holes: [], stroke: hairline })
        shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', points: [{ x: middle, y: -(top - inset) }, { x: middle, y: -(opening.sillHeight + inset) }], stroke: hairline })
      } else if (opening.kind === 'sliding-door') {
        shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', points: [{ x: middle, y: -top }, { x: middle, y: -opening.sillHeight + 0 }], stroke: hairline })
      } else if (opening.kind === 'door' && doorSwing(wall, opening)) {
        // 경첩 쪽을 꼭짓점으로 하는 점선 삼각형이 입면도의 여닫이 표시다.
        const hinge = opening.swing!.hinge === 'start' ? s : e
        const hingeX = Math.abs(x(hinge) - left) < Math.abs(x(hinge) - right) ? left : right
        const latchX = hingeX === left ? right : left
        shapes.push({
          ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', stroke: { ...hairline, dash: [1.5 * scale, 1 * scale] },
          points: [{ x: latchX, y: -opening.sillHeight + 0 }, { x: hingeX, y: -(opening.sillHeight + top) / 2 }, { x: latchX, y: -top }],
        })
      }
    }
  }

  // 가구와 설비
  const inside = (p: Point) => faceContains(face, p)
  const bodies: Body[] = [
    ...Object.values(scene.fixtures).filter((f) => f.levelId === room.levelId).map((f) => bodyOf(scene, 'fixtures', f)),
    ...Object.values(scene.placements).filter((p) => p.levelId === room.levelId).map((p) => bodyOf(scene, 'placements', p)),
  ].filter((body) => {
    if (!inside(body.entity.position)) return false
    const outline = bodyOutline(body.entity)
    const ds = outline.map((p) => dot(p, n) - c)
    const hs = outline.map((p) => dot(p, r))
    return Math.max(...ds) >= -TOLERANCE && Math.min(...ds) <= depth
      && Math.max(...hs) > h0 && Math.min(...hs) < h1
  })
  if (!bodies.some((b) => b.kind === 'placements')) {
    notices.push({ code: 'NO_FURNITURE', message: `이 벽에서 ${depth}mm 안에 놓인 가구가 없습니다` })
  }
  for (const body of bodies) if (body.missing) notices.push(missingNotice(body))

  interface Projected { body: Body; index: number; left: number; right: number; bottom: number; top: number; near: number }
  const projected: Projected[] = bodies.flatMap((body) => body.solids.map((solid, index) => {
    const [ha, hb] = extent(body, solid, r)
    const [da, db] = extent(body, solid, n)
    const elevation = body.entity.position.elevation
    return {
      body, index, left: x(ha), right: x(hb), bottom: elevation + solid.min.z, top: elevation + solid.max.z,
      near: (da + db) / 2 - c,
    }
  }))
  // 보는 사람은 방 쪽에 있으므로 벽에서 가까운 부품부터 그린다.
  projected.sort((a, b) => a.near - b.near || (a.body.entity.id < b.body.entity.id ? -1 : a.body.entity.id > b.body.entity.id ? 1 : a.index - b.index))
  for (const p of projected) {
    const outline = rect(p.left, p.right, p.bottom, p.top)
    const { body } = p
    const ref = { kind: body.kind, id: body.entity.id }
    if (body.void) {
      shapes.push({ ref, type: 'polygon', layer: 'furniture', outline, holes: [], stroke: { ...thin, dash: [3 * scale, 2 * scale] } })
    } else if (body.missing) {
      shapes.push({ ref, type: 'polygon', layer: 'furniture', outline, holes: [], fill: '#ffffff', stroke: { color: MISSING_INK, width: thin.width, dash: [2 * scale, 1.5 * scale] } })
    } else {
      const color = body.solids[p.index]!.color ?? body.color
      shapes.push({
        ref, type: 'polygon', layer: body.kind === 'fixtures' ? 'fixture' : 'furniture', outline, holes: [], stroke: thin,
        fill: body.kind === 'fixtures' ? FIXTURE_FILL : color ? lighten(color, 0.6) : FURNITURE_FILL,
      })
    }
  }
  shapes.push({ type: 'line', layer: 'wall', points: [{ x: 0, y: 0 }, { x: width, y: 0 }], stroke: { color: INK, width: PAPER.thick * scale } })

  // 물체별 상자: 이름과 높이 치수의 자리
  const boxes = bodies.map((body) => {
    const own = projected.filter((p) => p.body === body)
    return {
      body,
      left: Math.min(...own.map((p) => p.left)), right: Math.max(...own.map((p) => p.right)),
      bottom: Math.min(...own.map((p) => p.bottom)), top: Math.max(...own.map((p) => p.top)),
    }
  })

  const layout = new TextLayout(measure)
  const gap = PAPER.dimensionGap * scale
  if (dimensions) {
    const base = { scale, layout, measure }
    const down = { origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 }, out: { x: 0, y: 1 }, ...base }
    const furniture = merge(boxes.filter((b) => !b.body.rug)
      .map((b) => [Math.max(0, b.left), Math.min(width, b.right)] as [number, number]).filter(([a, b]) => b - a >= 1))
    // 전체와 같은 한 구간뿐인 줄은 전체 치수와 겹치므로 넣지 않는다.
    const split = (ranges: [number, number][]) => ranges.flat().some((t) => t >= 1 && t <= width - 1)
    const rows = [
      ...(split(furniture) ? [[0, ...furniture.flat(), width]] : []),
      ...(split(merge(openingRanges)) ? [[0, ...merge(openingRanges).flat(), width]] : []),
      [0, width],
    ]
    // 바깥 줄의 보조선이 안쪽 줄을 지나므로 바깥 줄부터 넣어 안쪽 글자가 보조선을 피하게 한다.
    for (let i = rows.length - 1; i >= 0; i--) {
      shapes.push(...chainDimensions({ ...down, breaks: rows[i]!, offset: gap * (i + 1) }))
    }

    const up = { dir: { x: 0, y: -1 }, ...base }
    const leftHeight = planeWalls.find((w) => w.a <= h0 + TOLERANCE)?.height ?? Math.max(...planeWalls.map((w) => w.height))
    shapes.push(...chainDimensions({ ...up, origin: { x: 0, y: 0 }, out: { x: -1, y: 0 }, breaks: [0, leftHeight], offset: gap }))
    if (ceiling !== undefined && ceiling !== leftHeight) {
      shapes.push(...chainDimensions({ ...up, origin: { x: 0, y: 0 }, out: { x: -1, y: 0 }, breaks: [0, ceiling], offset: gap * 2 }))
    }
    openingHeights.sort((a, b) => a.right - b.right)
    openingHeights.forEach((o, i) => {
      shapes.push(...chainDimensions({
        ...up, origin: { x: o.right, y: 0 }, out: { x: 1, y: 0 },
        breaks: [0, o.sill, o.top], offset: width - o.right + gap * (i + 1),
      }))
    })
    for (const b of boxes) {
      if (b.body.rug) continue
      shapes.push(...chainDimensions({
        ...up, origin: { x: b.right, y: 0 }, out: { x: 1, y: 0 }, breaks: [0, b.bottom, b.top], offset: gap * 0.4,
      }))
    }
  }
  if (names) {
    for (const b of boxes) {
      const { name } = b.body.entity
      if (!name || b.body.rug) continue
      const size = PAPER.nameText * 0.85 * scale
      const at = { x: (b.left + b.right) / 2, y: -(b.bottom + b.top) / 2 }
      shapes.push(withRef({ kind: b.body.kind, id: b.body.entity.id }, layout.place({
        text: name, layer: 'name', color: INK, size, spots: [{ at, angle: 0 }],
        away: (step) => ({ at: { x: at.x, y: at.y - step * size * 1.4 }, angle: 0, leader: [at, { x: at.x, y: at.y - step * size * 1.4 + size * 0.6 }] }),
      })))
    }
  }
  if (dimensions) {
    const bounds = shapesBounds(shapes)!
    const size = PAPER.noteText * scale
    const text = '치수: 벽 안쪽 면(안목) 기준, 높이는 바닥에서, 단위 mm'
    const textWidth = measure(text, size)
    shapes.push({ type: 'text', layer: 'note', text, size, width: textWidth, angle: 0, color: INK, at: { x: bounds.minX + textWidth / 2, y: bounds.maxY + size * 1.6 } })
  }
  return { kind: 'elevation', title, scale, shapes, bounds: shapesBounds(shapes), notices }
}

/** 겹치는 구간을 합친다. */
function merge(ranges: readonly [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const [a, b] of sorted) {
    const last = out.at(-1)
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}
