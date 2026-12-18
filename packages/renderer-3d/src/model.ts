import {
  bodyOutline, containsPoint, distance, doorSwing, findEntity, interiorPoint, levelTopology, openingSpan, placementSolids,
  roomRegions, roomsInView, wallHeight,
  wallOutline, wallSides, wallSolids,
  type ElementRef, type Face, type Fixture, type FurnitureVersion, type Opening, type Placement, type Point, type RoomInView,
  type RoomRegions, type Scene, type Solid, type Wall, type WallCorner, type WallSides,
} from '@home-renderer/scene-core'
import {
  DEFAULT_COLORS, DOOR_LEAF, FIXTURES, FRAME, FURNITURE, GLASS, MISSING, THRESHOLD, VOID, WALL_CUT, frontOf,
} from './colors.ts'
import { MeshBuilder, toMeters, type MeshData } from './mesh.ts'
import { walkBlockers, type Blocker } from './walker.ts'

/** 화면에 그릴 요소 하나. 내용이 같으면 같은 객체를 다시 써서 바뀐 요소만 새로 만든다. */
export interface Item {
  key: string
  /** 눌렀을 때 선택되는 요소. 방을 지정하지 않은 바닥처럼 고를 것이 없으면 null */
  ref: ElementRef | null
  /** ref 말고도 선택되었을 때 이 그림을 강조하는 방의 id. 한 영역에 방이 여럿 지정된 경우다. */
  alsoRooms: string[]
  opaque: MeshData | null
  translucent: MeshData | null
  /**
   * 있으면 opaque와 translucent는 이 자리를 원점으로 한 좌표이고, 그릴 때 이 자리로 옮기고 돌린다.
   * 가구를 옮기거나 돌려도 기하를 다시 만들지 않기 위해서다. 없으면 층 바닥 기준의 좌표다.
   */
  pose: Pose | null
  look: 'surface' | 'ceiling' | 'glass' | 'void' | 'missing' | 'guide'
}

/** 배치의 바닥면 중심의 자리(mm)와 평면에서의 회전(도). 장면의 position, rotation과 같다. */
export interface Pose {
  x: number
  y: number
  elevation: number
  rotation: number
}

/**
 * 자리를 Three.js 변환으로 바꾼다. 평면의 x, y는 3D의 X, Z이고, 위에서 볼 때 시계 방향인 평면 회전은
 * Y축으로는 반대 방향이다(schema.ts 상단 주석).
 */
export function poseTransform(pose: Pose): { position: [number, number, number]; rotationY: number } {
  return {
    position: [toMeters(pose.x), toMeters(pose.elevation), toMeters(pose.y)],
    rotationY: (-pose.rotation * Math.PI) / 180 + 0,
  }
}

export interface Bounds {
  min: Point
  max: Point
  height: number
}

export interface LevelModel {
  elevation: number
  items: Item[]
  /** 층의 벽, 설비, 배치를 모두 포함하는 범위. 아무것도 없으면 null */
  bounds: Bounds | null
  blockers: Blocker[]
  faces: Face[]
}

const item = (ref: ElementRef | null, parts: Partial<Item>): Item => ({
  key: ref ? `${ref.kind}:${ref.id}` : '', ref, alsoRooms: [], opaque: null, translucent: null, pose: null, look: 'surface',
  ...parts,
})

export function buildLevelModel(scene: Scene, levelId: string): LevelModel {
  const level = findEntity(scene, 'levels', levelId)
  if (!level) return { elevation: 0, items: [], bounds: null, blockers: [], faces: [] }
  const onLevel = <T extends { levelId: string }>(table: Record<string, T>) =>
    Object.values(table).filter((e) => e.levelId === levelId)

  const walls = onLevel(scene.walls)
  const openings = Object.values(scene.openings)
  const { corners, faces } = levelTopology(scene, levelId)
  const regions = roomRegions(scene, levelId)
  const sides = wallSides(scene, levelId, regions)
  const inView = roomsInView(scene, levelId, regions)
  const bodies = [...onLevel(scene.fixtures), ...onLevel(scene.placements)]

  const masses = walls.flatMap((wall): Mass[] => {
    const height = wallHeight(scene, wall)!
    return [
      ...wallSolids(wall, height, openings)
        .map((s) => ({ outline: wallOutline({ ...s, thickness: wall.thickness }), bottom: s.bottom, top: s.top })),
      ...corners.filter((c) => c.wallId === wall.id).map((c) => ({ outline: c.outline, bottom: 0, top: height })),
    ]
  })

  const items: Item[] = [...floorsAndCeilings(scene, regions, inView, level.ceilingHeight)]
  if (walls.length > 0) items.push({ ...item(null, { opaque: thresholds(walls) }), key: 'thresholds' })
  for (const wall of walls) {
    const height = wallHeight(scene, wall)!
    const own = openings.filter((o) => o.position.wallId === wall.id)
    const colorOf = (roomId: string | null) =>
      (roomId !== null && findEntity(scene, 'rooms', roomId)?.wallColor) || DEFAULT_COLORS.wall
    const mesh = new MeshBuilder()
    addWall(mesh, wall, height, height >= level.ceilingHeight, own, sides.get(wall.id)!, masses, colorOf)
    for (const corner of corners.filter((c) => c.wallId === wall.id)) {
      addCorner(mesh, corner, height, height >= level.ceilingHeight, masses, (p, direction) => colorOf(inView(p, { direction, height })))
    }
    items.push(item({ kind: 'walls', id: wall.id }, { opaque: mesh.build() }))
    for (const opening of own) {
      const parts = openingParts(wall, height, opening)
      if (parts) items.push(item({ kind: 'openings', id: opening.id }, { ...parts, look: 'glass' }))
    }
  }
  for (const fixture of onLevel(scene.fixtures)) items.push(fixtureItem(fixture))
  for (const placement of onLevel(scene.placements)) items.push(placementItem(scene, placement))
  for (const { id, start, end } of onLevel(scene.dividers)) {
    const mesh = new MeshBuilder()
    const outline = wallOutline({ start, end, thickness: 40 })
    if (outline.length > 0) mesh.flat(outline, [], 8, 'up', '#ffffff')
    items.push(item({ kind: 'dividers', id }, { opaque: mesh.build(), look: 'guide' }))
  }

  const points = [...walls.flatMap(wallOutline), ...bodies.flatMap(bodyOutline)]
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const extreme = (values: number[], pick: (a: number, b: number) => number) => values.reduce((a, b) => pick(a, b))
  return {
    elevation: level.elevation,
    items,
    bounds: points.length === 0 ? null : {
      min: { x: extreme(xs, Math.min), y: extreme(ys, Math.min) },
      max: { x: extreme(xs, Math.max), y: extreme(ys, Math.max) },
      height: level.ceilingHeight,
    },
    blockers: walkBlockers(scene, levelId, corners),
    faces,
  }
}

/**
 * 바닥과 천장은 벽 중심선까지 깐다. 벽을 뺀 안쪽(inner)만 깔면 문이 있는 자리의 바닥이 빈다.
 * 한 영역에 방이 여럿 지정되어 있으면 벽과 같이 처음 것의 색을 쓴다.
 */
function floorsAndCeilings(
  scene: Scene, regions: RoomRegions, inView: RoomInView, ceilingHeight: number,
): Item[] {
  const roomsOf = new Map<Face, string[]>(regions.unassigned.map((f) => [f, []]))
  for (const [roomId, face] of regions.regions) {
    if (face) roomsOf.set(face, [...(roomsOf.get(face) ?? []), roomId])
  }
  return [...roomsOf].flatMap(([face, [first, ...alsoRooms]], i) => {
    // 나란히 붙은 두 벽 사이에 끼어 빈자리가 없는 영역도 낮은 벽 위로 천장이 보인다.
    const middle = first === undefined && face.inner.length === 0 ? interiorPoint(face) : null
    const roomId = first ?? (middle && inView(middle))
    const room = roomId ? findEntity(scene, 'rooms', roomId) : undefined
    const ref: ElementRef | null = room ? { kind: 'rooms', id: room.id } : null
    const name = first ?? `unassigned-${i}`
    const floor = new MeshBuilder()
    floor.flat(face.outline, face.holes, 0, 'up', room?.floorColor ?? DEFAULT_COLORS.floor)
    const ceiling = new MeshBuilder()
    ceiling.flat(face.outline, face.holes, ceilingHeight, 'down', room?.ceilingColor ?? DEFAULT_COLORS.ceiling)
    return [
      { ...item(ref, { opaque: floor.build(), alsoRooms }), key: `floor:${name}` },
      { ...item(ref, { opaque: ceiling.build(), alsoRooms, look: 'ceiling' }), key: `ceiling:${name}` },
    ]
  })
}

/** 바깥으로 난 문은 벽 두께의 절반에 바닥이 없다. 그 자리가 뚫려 보이지 않게 조금 낮춰 깐다. */
function thresholds(walls: Wall[]): MeshData {
  const mesh = new MeshBuilder()
  for (const wall of walls) {
    const outline = wallOutline(wall)
    if (outline.length > 0) mesh.flat(outline, [], -10, 'up', THRESHOLD)
  }
  return mesh.build()
}

/** 벽이 실제로 차지하는 기둥. 높이는 바닥에서 잰다. */
interface Mass {
  outline: Point[]
  bottom: number
  top: number
}

/**
 * 변 a→b의 바깥쪽이 다른 벽에 파묻히지 않고 드러나는 높이 구간.
 * 파묻힌 면까지 그리면 윗변이 벽의 단면과 같은 높이라서 어두운 단면 위에 밝은 실금으로 비친다.
 */
function exposed(masses: readonly Mass[], a: Point, b: Point, bottom: number, top: number): [number, number][] {
  const length = distance(a, b)
  if (length === 0) return []
  // 변의 양 끝에서는 이웃한 조각이 뾰족해지므로 아주 가까이(0.1mm)에서 본다.
  const away = 0.1 / length
  const probes = [0.02, 0.5, 0.98].map((t) => ({
    x: a.x + t * (b.x - a.x) + (b.y - a.y) * away, y: a.y + t * (b.y - a.y) - (b.x - a.x) * away,
  }))
  let ranges: [number, number][] = [[bottom, top]]
  for (const mass of masses) {
    if (!probes.every((p) => containsPoint(mass.outline, p))) continue
    ranges = ranges.flatMap(([from, to]): [number, number][] => [
      [from, Math.min(to, mass.bottom)], [Math.max(from, mass.top), to],
    ])
    ranges = ranges.filter(([from, to]) => to > from)
  }
  return ranges
}

/**
 * 벽의 왼쪽 절반과 오른쪽 절반을 각각 마주 보는 방의 색으로 칠한다.
 * 문·창이 뚫린 안쪽 면과 벽의 끝면도 중심선에서 색이 바뀐다.
 * 다른 벽에 묻힌 옆면은 잘라내지 않는다. 소프트웨어 렌더링에서는 단면에 1px 실금이 비칠 수 있으나
 * 실제 그래픽 장치에서는 거의 보이지 않고, 잘라내도 모두 없어지지는 않는다.
 */
function addWall(
  mesh: MeshBuilder, wall: Wall, height: number, reachesCeiling: boolean, openings: Opening[], sides: WallSides,
  masses: readonly Mass[], colorOf: (roomId: string | null) => string,
) {
  const length = distance(wall.start, wall.end)
  if (length === 0) return
  const dir = { x: (wall.end.x - wall.start.x) / length, y: (wall.end.y - wall.start.y) / length }
  /** 중심선의 t에서 옆으로 across만큼(오른쪽이 양수) 떨어진 점 */
  const at = (t: number, across: number): Point => ({
    x: wall.start.x + t * dir.x - across * dir.y, y: wall.start.y + t * dir.y + across * dir.x,
  })
  const half = wall.thickness / 2

  const solids = wallSolids(wall, height, openings)
  if (reachesCeiling) {
    // 단면은 문·창 위에서 나누지 않고 이어 그린다. 중심선의 점을 넣어 모서리 조각과 꼭짓점을 맞춘다.
    // 꼭짓점이 어긋난 이음매에서는 뒤가 실금처럼 비친다.
    const runs: { from: number; to: number }[] = []
    for (const { offset, width, top } of solids) {
      const last = runs.at(-1)
      if (top < height) continue
      if (last && offset - last.to < 1e-6) last.to = offset + width
      else runs.push({ from: offset, to: offset + width })
    }
    for (const { from, to } of runs) {
      const outline = [at(from, -half), at(to, -half), at(to, 0), at(to, half), at(from, half), at(from, 0)]
      mesh.flat(outline, [], height, 'up', WALL_CUT)
    }
  }
  for (const solid of solids) {
    const { bottom, top } = solid
    const begin = solid.offset
    const finish = solid.offset + solid.width
    for (const side of ['left', 'right'] as const) {
      const pieces = sides[side]
        .map((s) => ({
          from: Math.max(begin, s.offset), to: Math.min(finish, s.offset + s.width), color: colorOf(s.roomId),
        }))
        .filter((p) => p.to > p.from)
      // signedArea가 양수인 방향: 왼쪽 면은 start에서 end로, 오른쪽 면은 end에서 start로 돈다.
      const outer = side === 'left' ? -half : half
      const order = (a: number, b: number) => (side === 'left' ? [a, b] : [b, a]) as [number, number]
      for (const { from, to, color } of pieces) {
        const [a, b] = order(from, to)
        const strip = [at(a, outer), at(b, outer), at(b, 0), at(a, 0)]
        mesh.wall(strip[0]!, strip[1]!, bottom, top, color)
        if (top < height || !reachesCeiling) mesh.flat(strip, [], top, 'up', color)
        if (bottom > 0) mesh.flat(strip, [], bottom, 'down', color)
      }
      const [first, last] = order(begin, finish)
      const [firstPiece, lastPiece] = side === 'left' ? [pieces[0], pieces.at(-1)] : [pieces.at(-1), pieces[0]]
      const cap = (from: Point, to: Point, color: string) => {
        for (const [low, high] of exposed(masses, from, to, bottom, top)) mesh.wall(from, to, low, high, color)
      }
      if (firstPiece) cap(at(first, 0), at(first, outer), firstPiece.color)
      if (lastPiece) cap(at(last, outer), at(last, 0), lastPiece.color)
    }
  }
}

/** 높이가 다른 벽이 만나면 낮은 벽 위로 조각의 안쪽 변도 드러나므로 모든 변을 세운다. */
function addCorner(
  mesh: MeshBuilder, { outline }: WallCorner, height: number, reachesCeiling: boolean, masses: readonly Mass[],
  colorAt: (p: Point, outward: Point) => string,
) {
  const colors = outline.map((a, i) => {
    const b = outline[(i + 1) % outline.length]!
    const length = distance(a, b) || 1
    // 변의 가운데에서 바깥으로 1mm 떨어진 곳의 방
    const outward = { x: (b.y - a.y) / length, y: -(b.x - a.x) / length }
    return colorAt({ x: (a.x + b.x) / 2 + outward.x, y: (a.y + b.y) / 2 + outward.y }, outward)
  })
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!
    for (const [low, high] of exposed(masses, a, b, 0, height)) mesh.wall(a, b, low, high, colors[i]!)
  })
  mesh.flat(outline, [], height, 'up', reachesCeiling ? WALL_CUT : colors[0]!)
}

/** 문틀은 벽면에서 이만큼 튀어나온다. 벽면과 겹치면 깜박이고, 튀어나와야 위에서도 문·창이 보인다. */
const FRAME_LIP = 10

function openingParts(wall: Wall, height: number, opening: Opening): Pick<Item, 'opaque' | 'translucent'> | null {
  const length = distance(wall.start, wall.end)
  const span = openingSpan(wall, opening)
  const from = Math.max(0, span.offset)
  const to = Math.min(length, span.offset + span.width)
  const bottom = opening.sillHeight
  const top = Math.min(height, opening.sillHeight + opening.height)
  if (length === 0 || from >= to || bottom >= top) return null

  const at = (t: number): Point => ({
    x: wall.start.x + (t * (wall.end.x - wall.start.x)) / length,
    y: wall.start.y + (t * (wall.end.y - wall.start.y)) / length,
  })
  const slab = (a: number, b: number, thickness: number) => wallOutline({ start: at(a), end: at(b), thickness })
  const bar = Math.min(45, (to - from) / 5, (top - bottom) / 5)
  const frame = wall.thickness + FRAME_LIP * 2
  const inside = { from: from + bar, to: to - bar, top: top - bar }
  const middle = (from + to) / 2

  const opaque = new MeshBuilder()
  opaque.prism(slab(from, inside.from, frame), bottom, top, FRAME)
  opaque.prism(slab(inside.to, to, frame), bottom, top, FRAME)
  opaque.prism(slab(inside.from, inside.to, frame), inside.top, top, FRAME)
  const hasSill = opening.kind === 'window' || bottom > 0
  if (hasSill) opaque.prism(slab(inside.from, inside.to, frame), bottom, bottom + bar, FRAME)
  const floor = hasSill ? bottom + bar : bottom + 10

  if (opening.kind === 'window') {
    opaque.prism(slab(middle - bar / 2, middle + bar / 2, 40), floor, inside.top, FRAME)
    const glass = new MeshBuilder()
    glass.prism(slab(inside.from, middle - bar / 2, 10), floor, inside.top, GLASS)
    glass.prism(slab(middle + bar / 2, inside.to, 10), floor, inside.top, GLASS)
    return { opaque: opaque.build(), translucent: glass.build() }
  }
  if (opening.kind === 'sliding-door') {
    // 두 짝을 start 쪽에 겹쳐 열어 둔 모습
    for (const shift of [-20, 20]) {
      const move = (p: Point): Point => ({
        x: p.x - (shift * (wall.end.y - wall.start.y)) / length, y: p.y + (shift * (wall.end.x - wall.start.x)) / length,
      })
      opaque.prism(slab(inside.from, middle, 30).map(move), floor, inside.top, DOOR_LEAF)
    }
  }
  if (opening.kind === 'door') {
    const leaf = openLeaf(wall, opening, bar) ?? slab(inside.from, inside.to, 35)
    opaque.prism(leaf, floor, inside.top, DOOR_LEAF)
  }
  return { opaque: opaque.build(), translucent: null }
}

/** 90도로 열린 문짝. 문틀 안쪽에 맞춰 조금 짧게 그린다. 열림 방향이 없으면 null */
function openLeaf(wall: Wall, opening: Opening, bar: number): Point[] | null {
  const swing = doorSwing(wall, opening)
  if (!swing) return null
  const { hinge, closed, open, radius } = swing
  const inset = bar + 18
  const reach = Math.max(1, radius - bar * 2)
  const start = {
    x: hinge.x + ((closed.x - hinge.x) / radius) * inset, y: hinge.y + ((closed.y - hinge.y) / radius) * inset,
  }
  const end = {
    x: start.x + ((open.x - hinge.x) / radius) * reach, y: start.y + ((open.y - hinge.y) / radius) * reach,
  }
  return wallOutline({ start, end, thickness: 35 })
}

/** bodyOutline에서 앞면은 셋째와 넷째 점 사이의 변이다. */
const FRONT_EDGE = 2

function fixtureItem(fixture: Fixture): Item {
  const colors = FIXTURES[fixture.kind]
  const mesh = new MeshBuilder()
  const { elevation } = fixture.position
  mesh.prism(bodyOutline(fixture), elevation, elevation + fixture.size.height, colors.body, { [FRONT_EDGE]: colors.front })
  return item({ kind: 'fixtures', id: fixture.id }, {
    ...(fixture.kind === 'shower-partition' ? { translucent: mesh.build() } : { opaque: mesh.build() }),
    look: 'glass',
  })
}

type Shape = Pick<Item, 'opaque' | 'translucent' | 'look'>

/**
 * 사본은 같은 id로 내용이 바뀌지 않으므로(schema.ts) 사본과 크기가 같으면 같은 모양이다.
 * 같은 사본을 여러 번 놓거나 가구를 옮길 때 부품을 다시 펼치지 않고 같은 MeshData를 돌려준다.
 * 사본 객체가 장면에서 사라지면 함께 사라진다.
 */
const byVersion = new WeakMap<FurnitureVersion, Map<string, Shape>>()
/** 빈 공간과 사본이 없는 가구는 크기만으로 모양이 정해진다. 크기가 아주 많아지면 비운다. */
const bySize = new Map<string, Shape>()
const BY_SIZE_LIMIT = 500

function cached(table: Map<string, Shape>, key: string, make: () => Shape): Shape {
  let shape = table.get(key)
  if (!shape) {
    if (table === bySize && table.size >= BY_SIZE_LIMIT) table.clear()
    shape = make()
    table.set(key, shape)
  }
  return shape
}

function placementItem(scene: Scene, placement: Placement): Item {
  const { position, rotation, size } = placement
  const sizeKey = `${size.width}x${size.depth}x${size.height}`
  const version = placement.item.type === 'furniture'
    ? findEntity(scene, 'furnitureVersions', placement.item.variantVersionId)
    : undefined
  const solids = () => placementSolids(scene, placement).solids
  let shape: Shape
  if (placement.item.type === 'void') {
    shape = cached(bySize, `void:${sizeKey}`, () => ({ translucent: solidsMesh(solids(), VOID, false), opaque: null, look: 'void' }))
  } else if (!version) {
    shape = cached(bySize, `missing:${sizeKey}`, () => ({ opaque: solidsMesh(solids(), MISSING.body, true), translucent: null, look: 'missing' }))
  } else {
    let table = byVersion.get(version)
    if (!table) byVersion.set(version, table = new Map())
    shape = cached(table, sizeKey, () => ({
      opaque: solidsMesh(solids(), version.color ?? FURNITURE, true), translucent: null, look: 'surface',
    }))
  }
  return item({ kind: 'placements', id: placement.id }, {
    ...shape, pose: { x: position.x, y: position.y, elevation: position.elevation, rotation },
  })
}

/** 원기둥의 옆면을 이만큼의 평면으로 나눈다. 둥근 모서리는 그리지 않으므로(계획 2.5) 적당히 각져도 된다. */
const CYLINDER_SIDES = 24

/**
 * 부품을 배치의 바닥면 중심이 원점인 좌표로 그린다. 상자는 앞면(+y)을 조금 어둡게 칠해 놓인 방향을 알린다.
 * 외곽선은 bodyOutline과 같은 방향으로 돈다.
 */
function solidsMesh(solids: readonly Solid[], color: string, shadeFront: boolean): MeshData {
  const mesh = new MeshBuilder()
  for (const { type, min, max, color: own } of solids) {
    const body = own ?? color
    if (type === 'box') {
      const outline = [{ x: min.x, y: min.y }, { x: max.x, y: min.y }, { x: max.x, y: max.y }, { x: min.x, y: max.y }]
      mesh.prism(outline, min.z, max.z, body, shadeFront ? { [FRONT_EDGE]: frontOf(body) } : {})
    } else {
      const center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }
      const radius = { x: (max.x - min.x) / 2, y: (max.y - min.y) / 2 }
      const outline = Array.from({ length: CYLINDER_SIDES }, (_, i) => {
        const angle = (i / CYLINDER_SIDES) * 2 * Math.PI
        return { x: center.x + radius.x * Math.cos(angle), y: center.y + radius.y * Math.sin(angle) }
      })
      mesh.prism(outline, min.z, max.z, body)
    }
  }
  return mesh.build()
}

/** 내용이 그대로인 요소는 이전 객체를 돌려줘 화면의 기하를 다시 만들지 않게 한다. */
export function reuseItems(previous: readonly Item[], next: Item[]): Item[] {
  const old = new Map(previous.map((i) => [i.key, i]))
  return next.map((i) => {
    const before = old.get(i.key)
    if (!before) return i
    const opaque = sameMesh(before.opaque, i.opaque) ? before.opaque : i.opaque
    const translucent = sameMesh(before.translucent, i.translucent) ? before.translucent : i.translucent
    const same =
      opaque === before.opaque && translucent === before.translucent && i.look === before.look &&
      samePose(i.pose, before.pose) &&
      i.ref?.kind === before.ref?.kind && i.ref?.id === before.ref?.id &&
      i.alsoRooms.join('|') === before.alsoRooms.join('|')
    return same ? before : { ...i, opaque, translucent }
  })
}

const samePose = (a: Pose | null, b: Pose | null) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.elevation === b.elevation && a.rotation === b.rotation)

function sameMesh(a: MeshData | null, b: MeshData | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (['positions', 'normals', 'colors'] as const).every(
    (k) => a[k].length === b[k].length && a[k].every((v, i) => v === b[k][i]),
  )
}

/** 놓기 전에 미리 보여줄 가구나 빈 공간. 바닥면 중심이 원점인 기하이고 자리는 그릴 때 정한다. */
export function draftItem(
  scene: Scene, levelId: string,
  item: { type: 'furniture'; version: FurnitureVersion } | { type: 'void'; size: Placement['size']; name?: string | undefined },
): Item {
  const version = item.type === 'furniture' ? item.version : null
  // 사본이 아직 장면에 없을 수 있으므로 넣은 셈 치고 모양을 만든다.
  const withVersion = version ? { ...scene, furnitureVersions: { ...scene.furnitureVersions, [version.id]: version } } : scene
  const placement: Placement = {
    id: 'draft', levelId, name: '', position: { x: 0, y: 0, elevation: 0 }, rotation: 0,
    size: version ? version.size : (item as { size: Placement['size'] }).size,
    item: version ? { type: 'furniture', variantVersionId: version.id } : { type: 'void' },
  }
  return { ...placementItem(withVersion, placement), ref: null, key: 'draft' }
}

/**
 * 밖에서 받은 임시 자리의 그림. 장면에 그 물체가 없거나 다른 층이면 null이다.
 * 크기를 함께 받으면(빈 공간의 크기를 바꾸는 중) 그 크기로, 높이와 바닥에서의 높이는 장면의 값으로 그린다.
 */
export function ghostItem(
  scene: Scene, levelId: string,
  ghost: { kind: 'fixtures' | 'placements'; id: string; position: Point; rotation: number; size?: { width: number; depth: number } | undefined },
): Item | null {
  const body = findEntity(scene, ghost.kind, ghost.id)
  if (!body || body.levelId !== levelId) return null
  const moved = {
    position: { ...body.position, x: ghost.position.x, y: ghost.position.y },
    rotation: ghost.rotation,
    size: { ...body.size, ...(ghost.size && { width: ghost.size.width, depth: ghost.size.depth }) },
  }
  if (!(moved.size.width > 0 && moved.size.depth > 0)) return null
  const made = ghost.kind === 'placements'
    ? placementItem(scene, { ...(body as Placement), ...moved })
    : fixtureItem({ ...(body as Fixture), ...moved })
  return { ...made, ref: null, key: `ghost:${ghost.kind}:${ghost.id}` }
}
