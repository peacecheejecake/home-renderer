import {
  distance, distanceToSegment, doorSwing, faceContains, findEntity, levelOutlines, openingOutline, openingSpan,
  placementGaps, roomRegions, wallOutline, type Face, type Placement, type Point, type Room, type Scene, type Wall,
} from '@home-renderer/scene-core'
import {
  bodyOf, commonOptions, emptyDrawing, lighten, missingNotice, solidFootprint, sortedScene, type Body,
  type CommonOptions,
} from './common.ts'
import { DIM_INK, INK, PAPER, chainDimensions } from './dimensions.ts'
import { boundsOf, shapesBounds, type DimensionShape, type Drawing, type Notice, type Shape } from './shapes.ts'
import { TextLayout, readableAngle, withRef, type MeasureText } from './text.ts'

export interface PlanOptions extends CommonOptions {
  /** 그릴 층. 없으면 roomId의 층, 그것도 없으면 id가 가장 앞인 층 */
  levelId?: string
  /** 방 하나만 그릴 때 그 방. 없으면 층 전체 */
  roomId?: string
  /**
   * 방 하나를 그릴 때 가구(빈 공간 포함)와 벽·가구·설비 사이의 간격 치수를 넣는지. 기본은 넣지 않는다.
   * dimensions가 꺼져 있거나 층 전체를 그릴 때는 넣지 않는다.
   */
  gaps?: boolean
}

const WALL_FILL = '#4b5563'
const FLOOR_FILL = '#f8fafc'
const FIXTURE_FILL = '#e5e7eb'
const FURNITURE_FILL = '#d1d5db'
const MISSING_INK = '#b91c1c'

const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}
const mix = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/**
 * 평면도. 층 전체나 방 하나를 그린다.
 * 방 하나일 때는 방을 둘러싼 벽을 자르지 않고 통째로 그리고, 그 벽의 문·창도 모두 그린다.
 * 가구와 설비는 중심이 방 안에 있는 것만 넣으므로 옆방의 것이 들어오지 않는다.
 * 치수는 방 하나일 때 벽 안쪽 면(안목) 기준으로 문·창에서 나누어 재고, 층 전체일 때는 벽 바깥 면의 전체 범위를 잰다.
 */
export function planDrawing(input: Scene, options: PlanOptions = {}): Drawing {
  const { names, dimensions, scale, measure } = commonOptions(options)
  const scene = sortedScene(input)
  const notices: Notice[] = []

  let room: Room | undefined
  let levelId: string | undefined
  if (options.roomId !== undefined) {
    room = findEntity(scene, 'rooms', options.roomId)
    if (!room) {
      return emptyDrawing('plan', '평면도', scale, [{ code: 'ROOM_NOT_FOUND', id: options.roomId, message: '방을 찾을 수 없습니다' }])
    }
    levelId = room.levelId
  } else if (options.levelId !== undefined) {
    if (!findEntity(scene, 'levels', options.levelId)) {
      return emptyDrawing('plan', '평면도', scale, [{ code: 'LEVEL_NOT_FOUND', id: options.levelId, message: '층을 찾을 수 없습니다' }])
    }
    levelId = options.levelId
  } else {
    levelId = Object.keys(scene.levels)[0]
  }
  const title = room ? `${room.name || '방'} 평면도` : `${(levelId && findEntity(scene, 'levels', levelId)?.name) || ''} 평면도`.trim()
  if (levelId === undefined) {
    return emptyDrawing('plan', title, scale, [{ code: 'EMPTY_SCENE', message: '층이 없어 그릴 것이 없습니다' }])
  }

  const levelWalls = Object.values(scene.walls).filter((w) => w.levelId === levelId && distance(w.start, w.end) > 0)
  const regions = roomRegions(scene, levelId)
  let face: Face | null = null
  if (room) {
    face = regions.regions.get(room.id) ?? null
    if (!face) {
      return emptyDrawing('plan', title, scale, [{
        code: 'ROOM_NOT_CLOSED', id: room.id,
        message: `${room.name || '방'}을 둘러싼 벽이 끊겨 있어 방의 영역을 구할 수 없습니다`,
      }])
    }
  }
  const inside = (p: Point) => !face || faceContains(face, p)
  const walls = face
    ? levelWalls.filter((w) => face.boundaryIds.includes(w.id) || strictlyInside(face, w.start) || strictlyInside(face, w.end))
    : levelWalls
  const shown = face ? shownParts(face, walls, scene) : null
  const dividers = Object.values(scene.dividers)
    .filter((d) => d.levelId === levelId && (!face || face.boundaryIds.includes(d.id)))
  const rooms = room ? [room] : Object.values(scene.rooms).filter((r) => r.levelId === levelId)
  const bodies: Body[] = [
    ...Object.values(scene.fixtures).filter((f) => f.levelId === levelId && inside(f.position))
      .map((f) => bodyOf(scene, 'fixtures', f)),
    ...Object.values(scene.placements).filter((p) => p.levelId === levelId && inside(p.position))
      .map((p) => bodyOf(scene, 'placements', p)),
  ]
  if (levelWalls.length === 0 && bodies.length === 0) {
    return emptyDrawing('plan', title, scale, [{ code: 'EMPTY_SCENE', message: '벽과 가구가 없어 그릴 것이 없습니다' }])
  }

  const thin = { color: INK, width: PAPER.thin * scale }
  const hairline = { color: INK, width: PAPER.hairline * scale }
  const shapes: Shape[] = []

  // 바닥
  for (const r of rooms) {
    const region = regions.regions.get(r.id)
    if (!region) {
      notices.push({ code: 'ROOM_NOT_CLOSED', id: r.id, message: `${r.name || '방'}을 둘러싼 벽이 끊겨 있어 바닥을 그리지 못했습니다` })
      continue
    }
    for (const piece of region.inner) {
      shapes.push({ ref: { kind: 'rooms', id: r.id }, type: 'polygon', layer: 'floor', outline: piece.outline, holes: piece.holes, fill: r.floorColor ? lighten(r.floorColor, 0.75) : FLOOR_FILL })
    }
  }

  // 설비와 가구. 높이 있는 부품이 낮은 부품을 덮는다.
  const parts = bodies.flatMap((body) => body.solids.map((solid, index) => ({ body, solid, index })))
  const top = (p: (typeof parts)[number]) => p.body.entity.position.elevation + p.solid.max.z
  parts.sort((a, b) => top(a) - top(b) || (a.body.entity.id < b.body.entity.id ? -1 : a.body.entity.id > b.body.entity.id ? 1 : a.index - b.index))
  for (const body of bodies) if (body.missing) notices.push(missingNotice(body))
  for (const { body, solid } of parts) {
    const outline = solidFootprint(body.entity, solid)
    const ref = { kind: body.kind, id: body.entity.id }
    if (body.void) {
      shapes.push({ ref, type: 'polygon', layer: 'furniture', outline, holes: [], stroke: { ...thin, dash: [3 * scale, 2 * scale] } })
    } else if (body.missing) {
      shapes.push({ ref, type: 'polygon', layer: 'furniture', outline, holes: [], fill: '#ffffff', stroke: { color: MISSING_INK, width: thin.width, dash: [2 * scale, 1.5 * scale] } })
    } else {
      const color = solid.color ?? body.color
      shapes.push({
        ref, type: 'polygon', layer: body.kind === 'fixtures' ? 'fixture' : 'furniture', outline, holes: [],
        fill: body.kind === 'fixtures' ? FIXTURE_FILL : color ? lighten(color, 0.6) : FURNITURE_FILL, stroke: thin,
      })
    }
  }

  // 벽. 가구가 벽에 파고들어도 벽이 덮는다.
  const { corners } = levelOutlines(scene, levelId)
  for (const wall of walls) {
    const ranges = shown ? shown.ranges.get(wall.id) ?? [] : null
    const pieces = ranges
      ? [
        ...ranges.map(([from, to]) => wallOutline({ ...wall, start: alongWall(wall, from), end: alongWall(wall, to) })),
        ...corners.filter((c) => c.wallId === wall.id && ranges.some(([from, to]) => {
          const t = projectOnWall(wall, centroid(c.outline))
          return t >= from - TOLERANCE && t <= to + TOLERANCE
        })).map((c) => c.outline),
      ]
      : [wallOutline(wall), ...corners.filter((c) => c.wallId === wall.id).map((c) => c.outline)]
    for (const outline of pieces) {
      if (outline.length > 0) shapes.push({ ref: { kind: 'walls', id: wall.id }, type: 'polygon', layer: 'wall', outline, holes: [], fill: WALL_FILL })
    }
  }

  // 문·창
  for (const opening of Object.values(scene.openings)) {
    const wall = findEntity(scene, 'walls', opening.position.wallId)
    if (!wall || wall.levelId !== levelId || (shown && !shown.openings.has(opening.id))) continue
    const outline = openingOutline(wall, opening)
    if (outline.length < 4) continue
    const [ls, le, re, rs] = outline as [Point, Point, Point, Point]
    shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'polygon', layer: 'opening', outline, holes: [], fill: '#ffffff' })
    shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', points: [ls, rs], stroke: hairline })
    shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', points: [le, re], stroke: hairline })
    if (opening.kind === 'window') {
      for (const t of [0.4, 0.6]) shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', points: [mix(ls, rs, t), mix(le, re, t)], stroke: hairline })
    } else if (opening.kind === 'sliding-door') {
      shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', points: [mix(ls, rs, 0.35), mix(mix(ls, rs, 0.35), mix(le, re, 0.35), 0.6)], stroke: thin })
      shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', points: [mix(mix(ls, rs, 0.65), mix(le, re, 0.65), 0.4), mix(le, re, 0.65)], stroke: thin })
    } else if (opening.kind === 'door') {
      const swing = doorSwing(wall, opening)
      if (swing) {
        shapes.push({ ref: { kind: 'openings', id: opening.id }, type: 'line', layer: 'opening', points: [swing.hinge, swing.open], stroke: thin })
        shapes.push({
          ref: { kind: 'openings', id: opening.id }, type: 'arc', layer: 'opening', center: swing.hinge, radius: swing.radius, from: swing.closed, to: swing.open,
          clockwise: swing.clockwise, stroke: { ...hairline, dash: [1.5 * scale, 1 * scale] },
        })
      }
    }
  }

  for (const d of dividers) {
    shapes.push({ ref: { kind: 'dividers', id: d.id }, type: 'line', layer: 'divider', points: [d.start, d.end], stroke: { ...thin, dash: [4 * scale, 2 * scale] } })
  }

  const layout = new TextLayout(measure)
  const nameSize = PAPER.nameText * scale
  if (names) {
    for (const r of rooms) {
      if (!r.name) continue
      const at = r.anchor
      const region = regions.regions.get(r.id)
      const rings = region ? region.inner.flatMap((p) => [p.outline, ...p.holes]) : []
      // 방 폭에 들어가면 가로로, 좁고 긴 방이면 세로로 쓴다. 둘 다 안 되면 줄이고, 그래도 안 되면 빼낸다.
      const room = (axis: 'x' | 'y') => (width: number) => !region || width + nameSize * 0.6 <= chordAt(rings, at, axis)
      shapes.push(withRef({ kind: 'rooms', id: r.id }, layout.place({
        text: r.name, layer: 'name', color: INK, size: nameSize,
        spots: [{ at, angle: 0, fits: room('x') }, { at, angle: -90, fits: room('y') }],
        away: (step) => ({ at: { x: at.x, y: at.y + step * nameSize * 1.4 }, angle: 0, leader: [at, { x: at.x, y: at.y + step * nameSize * 1.4 - nameSize * 0.6 }] }),
      })))
    }
  }
  if (dimensions) {
    if (face) shapes.push(...roomDimensions(face, walls, scene, scale, layout, measure))
    else shapes.push(...levelDimensions(levelWalls, scale, layout, measure))
    if (face && options.gaps) {
      const placements = bodies.filter((b) => b.kind === 'placements').map((b) => b.entity as Placement)
      shapes.push(...gapDimensions(scene, face, placements, scale, layout, measure))
    }
  }
  if (names) {
    for (const body of bodies) {
      const { name, position } = body.entity
      if (!name || body.rug) continue
      const at = { x: position.x, y: position.y }
      const size = PAPER.nameText * 0.85 * scale
      shapes.push(withRef({ kind: body.kind, id: body.entity.id }, layout.place({
        text: name, layer: 'name', color: INK, size, spots: [{ at, angle: 0 }],
        away: (step) => ({ at: { x: at.x, y: at.y - step * size * 1.4 }, angle: 0, leader: [at, { x: at.x, y: at.y - step * size * 1.4 + size * 0.6 }] }),
      })))
    }
  }
  if (dimensions && levelWalls.length > 0) {
    const bounds = shapesBounds(shapes)!
    const size = PAPER.noteText * scale
    const text = face ? '치수: 벽 안쪽 면(안목) 기준, 단위 mm' : '치수: 벽 바깥 면 기준 전체 범위, 단위 mm'
    const width = measure(text, size)
    shapes.push({
      type: 'text', layer: 'note', text, size, width, angle: 0, color: INK,
      at: { x: bounds.minX + width / 2, y: bounds.maxY + size * 1.6 },
    })
  }
  return { kind: 'plan', title, scale, shapes, bounds: shapesBounds(shapes), notices }
}

const TOLERANCE = 1

/** 벽의 start에서 중심선을 따라 t만큼 간 점 */
function alongWall(wall: Wall, t: number): Point {
  return mix(wall.start, wall.end, t / (distance(wall.start, wall.end) || 1))
}
/** 영역의 테두리 위가 아니라 안에 있는지. 둘러싼 벽의 끝은 테두리 위에 있다. */
const strictlyInside = (face: Face, p: Point) => faceContains(face, p)
  && [face.outline, ...face.holes].every((ring) => ring.every((a, i) =>
    distanceToSegment(p, { start: a, end: ring[(i + 1) % ring.length]! }) > TOLERANCE))
const projectOnWall = (wall: Wall, p: Point) => dot(sub(p, wall.start), unit(wall.start, wall.end))
const centroid = (points: readonly Point[]): Point => ({
  x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
})

function mergeRanges(ranges: [number, number][]): [number, number][] {
  const out: [number, number][] = []
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1)
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

/**
 * 방 하나만 그릴 때 벽마다 그릴 구간(벽의 start에서 잰 거리)과 그릴 문·창.
 * 방을 둘러싼 벽은 방의 안쪽 면에 닿은 구간에 이어진 벽의 두께만큼 더해 모서리까지 그리고,
 * 그 구간에 걸친 문·창은 잘리지 않게 문·창의 끝까지 늘린다. 다른 방에만 닿은 구간과 그 문·창은 그리지 않는다.
 * 방 안에 끝이 있는 벽(가벽 등)은 통째로 그린다.
 */
function shownParts(face: Face, walls: readonly Wall[], scene: Scene) {
  const reach = Math.max(0, ...walls.map((w) => w.thickness))
  const touched = new Map<string, [number, number][]>()
  for (const piece of face.inner) {
    for (const ring of [piece.outline, ...piece.holes]) {
      const points = mergeStraight(ring)
      for (let i = 0; i < points.length; i++) {
        const a = points[i]!
        const b = points[(i + 1) % points.length]!
        if (distance(a, b) < 1) continue
        for (const wall of wallsAlong(walls, a, b)) {
          const [ta, tb] = [projectOnWall(wall, a), projectOnWall(wall, b)]
          touched.set(wall.id, [...(touched.get(wall.id) ?? []), [Math.min(ta, tb), Math.max(ta, tb)]])
        }
      }
    }
  }
  const ranges = new Map<string, [number, number][]>()
  const openings = new Set<string>()
  for (const wall of walls) {
    const length = distance(wall.start, wall.end)
    if (strictlyInside(face, wall.start) || strictlyInside(face, wall.end)) {
      ranges.set(wall.id, [[0, length]])
      for (const o of Object.values(scene.openings)) if (o.position.wallId === wall.id) openings.add(o.id)
      continue
    }
    const faces = touched.get(wall.id)
    if (!faces) continue
    const wanted: [number, number][] = faces.map(([a, b]) => [a - reach, b + reach])
    for (const o of Object.values(scene.openings)) {
      if (o.position.wallId !== wall.id) continue
      const { offset, width } = openingSpan(wall, o)
      if (faces.some(([a, b]) => Math.min(b, offset + width) - Math.max(a, offset) > 0)) {
        openings.add(o.id)
        wanted.push([offset, offset + width])
      }
    }
    const clipped = mergeRanges(wanted)
      .map(([a, b]): [number, number] => [Math.max(0, a), Math.min(length, b)])
      .filter(([a, b]) => b - a > 0)
    ranges.set(wall.id, clipped)
  }
  return { ranges, openings }
}

/** p를 지나 axis 방향으로 그은 선이 고리들 안에서 p를 포함하는 구간의 길이. p가 밖이면 0 */
export function chordAt(rings: readonly Point[][], p: Point, axis: 'x' | 'y'): number {
  const other = axis === 'x' ? 'y' : 'x'
  const hits: number[] = []
  for (const ring of rings) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!
      if ((a[other] > p[other]) !== (b[other] > p[other])) {
        hits.push(a[axis] + ((b[axis] - a[axis]) * (p[other] - a[other])) / (b[other] - a[other]))
      }
    })
  }
  hits.sort((m, n) => m - n)
  for (let i = 1; i < hits.length; i += 2) {
    if (hits[i - 1]! <= p[axis] && p[axis] <= hits[i]!) return hits[i]! - hits[i - 1]!
  }
  return 0
}

/** 고리에서 일직선으로 이어진 꼭짓점을 빼 변을 합친다. */
export function mergeStraight(ring: readonly Point[]): Point[] {
  const out = ring.filter((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length]!
    const next = ring[(i + 1) % ring.length]!
    const a = sub(p, prev)
    const b = sub(next, p)
    const la = Math.hypot(a.x, a.y)
    const lb = Math.hypot(b.x, b.y)
    if (la < 1e-6 || lb < 1e-6) return false
    return Math.abs(cross(a, b)) / (la * lb) > 1e-6 || dot(a, b) < 0
  })
  return out.length >= 3 ? out : [...ring]
}

/** 벽 면에서 중심선까지 거리를 이만큼 봐준다. 바닥 다각형은 실수 좌표이고 벽 좌표는 정수다. */
const FACE_TOLERANCE = 2

/** 변 a→b가 놓인 벽면의 벽들. 나란하고, 중심선에서 두께의 절반만큼 떨어져 있고, 길이 방향으로 겹치는 벽이다. */
export function wallsAlong(walls: readonly Wall[], a: Point, b: Point): Wall[] {
  const u = unit(a, b)
  const length = distance(a, b)
  const middle = mix(a, b, 0.5)
  return walls.filter((w) => {
    const v = unit(w.start, w.end)
    if (Math.abs(cross(u, v)) > 1e-3) return false
    const normal = { x: v.y, y: -v.x }
    if (Math.abs(Math.abs(dot(sub(middle, w.start), normal)) - w.thickness / 2) > FACE_TOLERANCE) return false
    const [s, e] = [dot(sub(w.start, a), u), dot(sub(w.end, a), u)]
    return Math.max(s, e) > FACE_TOLERANCE && Math.min(s, e) < length - FACE_TOLERANCE
  })
}

/** 방의 안쪽 면마다 문·창에서 나눈 이어진 치수와 전체 치수 */
function roomDimensions(
  face: Face, walls: readonly Wall[], scene: Scene, scale: number, layout: TextLayout, measure: (t: string, s: number) => number,
) {
  const gap = PAPER.dimensionGap * scale
  const shapes: Shape[] = []
  for (const piece of face.inner) {
    for (const ring of [piece.outline, ...piece.holes]) {
      const points = mergeStraight(ring)
      for (let i = 0; i < points.length; i++) {
        const a = points[i]!
        const b = points[(i + 1) % points.length]!
        const length = distance(a, b)
        if (length < 1) continue
        const along = wallsAlong(walls, a, b)
        if (along.length === 0) continue
        const u = unit(a, b)
        const normal = { x: u.y, y: -u.x }
        const wall = along[0]!
        const side = Math.sign(dot(sub(wall.start, mix(a, b, 0.5)), normal)) || 1
        const out = { x: normal.x * side, y: normal.y * side }
        const breaks = [0, length]
        for (const w of along) {
          for (const opening of Object.values(scene.openings)) {
            if (opening.position.wallId !== w.id) continue
            const span = openingSpan(w, opening)
            for (const p of [span.start, span.end]) {
              const t = dot(sub(p, a), u)
              if (t > 0.5 && t < length - 0.5) breaks.push(t)
            }
          }
        }
        const thickness = Math.max(...along.map((w) => w.thickness))
        const base = { origin: a, dir: u, out, scale, layout, measure }
        // 바깥 줄(전체)의 보조선이 안쪽 줄을 지나므로 바깥 줄부터 넣어 안쪽 글자가 보조선을 피하게 한다.
        if (breaks.length > 2) shapes.push(...chainDimensions({ ...base, breaks: [0, length], offset: thickness + 2 * gap }))
        shapes.push(...chainDimensions({ ...base, breaks, offset: thickness + gap }))
      }
    }
  }
  return shapes
}

/** 층 전체의 가로·세로 범위 */
function levelDimensions(walls: readonly Wall[], scale: number, layout: TextLayout, measure: (t: string, s: number) => number) {
  const bounds = boundsOf(walls.flatMap((w) => wallOutline(w)))
  if (!bounds) return []
  const gap = PAPER.dimensionGap * scale
  const origin = { x: bounds.minX, y: bounds.minY }
  const base = { origin, scale, layout, measure, offset: gap }
  return [
    ...chainDimensions({ ...base, dir: { x: 1, y: 0 }, out: { x: 0, y: -1 }, breaks: [0, bounds.maxX - bounds.minX] }),
    ...chainDimensions({ ...base, dir: { x: 0, y: 1 }, out: { x: -1, y: 0 }, breaks: [0, bounds.maxY - bounds.minY] }),
  ]
}

/** 영역 안이거나 테두리에서 FACE_TOLERANCE 안에 있는지. 벽면 위의 점은 테두리 위에 있다. */
const withinFace = (face: Face, p: Point) => faceContains(face, p)
  || [face.outline, ...face.holes].some((ring) => ring.some((a, i) =>
    distanceToSegment(p, { start: a, end: ring[(i + 1) % ring.length]! }) <= FACE_TOLERANCE))

/**
 * 가구마다 네 면에서 처음 닿는 것까지의 간격 치수. 닿는 것이 없거나 맞닿았거나 겹친 면은 넣지 않는다.
 * 가벽이나 트인 곳 너머 다른 방의 것까지 잰 간격은 이 방의 도면에서 읽기 어려워 뺀다.
 * 두 가구가 서로를 재면 같은 선이 두 번 나오므로 하나만 남긴다.
 */
function gapDimensions(
  scene: Scene, face: Face, placements: readonly Placement[], scale: number, layout: TextLayout, measure: MeasureText,
) {
  const shapes: DimensionShape[] = []
  const seen = new Set<string>()
  const size = PAPER.dimensionText * scale
  const stroke = { color: DIM_INK, width: PAPER.hairline * scale }
  const key = (a: Point, b: Point) => [a, b].map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).sort().join('|')
  for (const placement of placements) {
    for (const gap of placementGaps(scene, placement)) {
      if (gap.distance === null || gap.distance <= 0 || gap.overlap || !gap.target) continue
      if (!withinFace(face, gap.to) || !withinFace(face, mix(gap.from, gap.to, 0.5))) continue
      const id = key(gap.from, gap.to)
      if (seen.has(id)) continue
      seen.add(id)
      const { from, to } = gap
      const length = distance(from, to)
      const u = unit(from, to)
      const side = { x: u.y, y: -u.x }
      const middle = mix(from, to, 0.5)
      const label = String(gap.distance)
      const width = measure(label, size)
      const angle = readableAngle(from, to)
      const lift = size * 0.8
      const shift = (p: Point, v: Point, t: number) => ({ x: p.x + v.x * t, y: p.y + v.y * t })
      const text = layout.place({
        text: label, layer: 'dimension', color: INK, size,
        spots: [
          { at: shift(middle, side, lift), angle, fits: (w) => w + size * 0.5 <= length },
          { at: shift(middle, side, -lift), angle, fits: (w) => w + size * 0.5 <= length },
          // 간격이 좁으면 대상 쪽 끝 너머에 쓴다.
          { at: shift(shift(to, u, width / 2 + size * 0.9), side, lift), angle },
          { at: shift(shift(from, u, -(width / 2 + size * 0.9)), side, lift), angle },
        ],
        away: (step) => ({
          at: shift(middle, side, lift + step * size * 1.4),
          angle,
          leader: [middle, shift(middle, side, lift + step * size * 1.4 - size * 0.6)],
        }),
      })
      shapes.push({
        type: 'dimension', layer: 'dimension', value: gap.distance, from, to, start: from, end: to, text, stroke,
        tick: PAPER.tick * scale,
      })
    }
  }
  return shapes
}
