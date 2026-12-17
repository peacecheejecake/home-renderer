import { applyChanges, isUserOwned, type Change } from './changes.ts'
import { createId } from './ids.ts'
import {
  entitySchemas, findEntity, kinds, type EntityOf, type Kind, type Point, type Scene,
} from './schema.ts'
import {
  TOLERANCE, distance, distanceToSegment, faceContains, interiorPoint, levelTopology, openingSpan,
  roomRegions, roundPoint, type Face,
} from './topology.ts'

/**
 * 편집 명령은 장면을 바꾸지 않고 변경 목록만 돌려준다.
 * 호출한 쪽에서 applyChanges로 적용하거나 공유 문서에 전달한다.
 */

export class SceneError extends Error {
  readonly code: 'NOT_FOUND' | 'INVALID'
  constructor(code: 'NOT_FOUND' | 'INVALID', message: string) {
    super(message)
    this.name = 'SceneError'
    this.code = code
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type NewEntity<K extends Kind> = DistributiveOmit<EntityOf<K>, 'id'> & { id?: string }
/** 벽과 경계선의 start, end는 이어진 선과 방이 함께 따라와야 하므로 moveCorner와 moveLine으로만 바꾼다. */
type FixedField<K extends Kind> = 'id' | 'provenance' | (K extends LineKind ? End : never)
export type EntityPatch<K extends Kind> = {
  [F in Exclude<keyof EntityOf<K>, FixedField<K>>]?: EntityOf<K>[F] | undefined
}
export type LineKind = 'walls' | 'dividers'
type End = 'start' | 'end'
export interface EditOrigin {
  source: 'user' | 'document' | 'ai'
  confidence?: number
}

export function getEntity<K extends Kind>(scene: Scene, kind: K, id: string): EntityOf<K> {
  const entity = findEntity(scene, kind, id)
  if (!entity) throw new SceneError('NOT_FOUND', `${kind}에 ${id}가 없습니다`)
  return entity
}

function check<K extends Kind>(kind: K, value: unknown): EntityOf<K> {
  const result = entitySchemas[kind].safeParse(value)
  if (!result.success) throw new SceneError('INVALID', `${kind}: ${result.error.message}`)
  const entity = result.data
  if ('start' in entity && distance(entity.start, entity.end) === 0) {
    throw new SceneError('INVALID', `${kind}: 길이가 0입니다`)
  }
  return entity as EntityOf<K>
}

function checkReferences(scene: Scene, entity: EntityOf<Kind>) {
  if ('levelId' in entity) getEntity(scene, 'levels', entity.levelId)
  if ('sillHeight' in entity) getEntity(scene, 'walls', entity.position.wallId)
  if ('roomId' in entity) getEntity(scene, 'rooms', entity.roomId)
}

export function addEntity<K extends Kind>(scene: Scene, kind: K, input: NewEntity<K>): Change[] {
  const entity = check(kind, { ...input, id: input.id ?? createId() })
  if (kinds.some((k) => Object.hasOwn(scene[k], entity.id))) {
    throw new SceneError('INVALID', `${entity.id}가 이미 있습니다`)
  }
  checkReferences(scene, entity)
  return [{ type: 'put', kind, entity }]
}

/**
 * 값이 undefined인 필드는 지운다.
 * 사용자가 정하거나 일부러 비운 값은 ai나 document 출처의 수정으로 덮어쓰지 않는다.
 * 명령을 만든 뒤 적용하기 전에 사용자가 고친 값은 applyChanges가 지킨다.
 */
export function updateEntity<K extends Kind>(
  scene: Scene, kind: K, id: string, patch: EntityPatch<K>, origin: EditOrigin = { source: 'user' },
): Change[] {
  const fixed = ['id', 'provenance', ...(kind === 'walls' || kind === 'dividers' ? ['start', 'end'] : [])]
  for (const field of Object.keys(patch)) {
    if (fixed.includes(field) || !Object.hasOwn(entitySchemas[kind].shape, field)) {
      throw new SceneError('INVALID', `${kind}.${field}: updateEntity로 바꿀 수 없는 필드입니다`)
    }
  }
  return editFields(scene, kind, id, patch, origin)
}

/** 값과 출처를 함께 바꾼다. */
function editFields(
  scene: Scene, kind: Kind, id: string, patch: object, origin: EditOrigin = { source: 'user' },
): Change[] {
  const current = getEntity(scene, kind, id)
  const set: Record<string, unknown> = {}
  const unset: string[] = []
  for (const [field, value] of Object.entries(patch)) {
    if (origin.source !== 'user' && isUserOwned(current, field)) continue
    if (value === undefined) unset.push(field)
    else set[field] = value
    if (origin.source === 'user' && value !== undefined) unset.push(`provenance.${field}`)
    else set[`provenance.${field}`] = { ...origin }
  }
  return patchFields(scene, kind, id, set, unset, origin.source)
}

/** 검사를 거친 patch를 만든다. 출처 기록은 set과 unset에 적힌 대로만 바뀐다. */
function patchFields(
  scene: Scene, kind: Kind, id: string, set: Record<string, unknown>, unset: string[] = [],
  source: EditOrigin['source'] = 'user',
): Change[] {
  if (Object.keys(set).length === 0 && unset.length === 0) return []
  const change: Change = {
    type: 'patch', kind, id, set, unset, ...(source !== 'user' && { origin: source }),
  }
  const next = check(kind, getEntity(applyChanges(scene, [change]), kind, id))
  checkReferences(scene, next)
  // 호출한 쪽이 넘긴 객체를 나중에 바꿔도 영향이 없도록 검사를 거친 사본을 쓴다.
  const copy = next as Record<string, unknown>
  for (const field of Object.keys(set)) if (Object.hasOwn(copy, field)) set[field] = copy[field]
  return [change]
}

/** 벽을 지우면 그 벽의 문·창도, 방을 지우면 그 방의 사진도, 층을 지우면 그 층의 모든 요소도 함께 지운다. */
export function removeEntity(scene: Scene, kind: Kind, id: string): Change[] {
  getEntity(scene, kind, id)
  const changes: Change[] = []
  if (kind === 'walls') {
    for (const opening of Object.values(scene.openings)) {
      if (opening.position.wallId === id) changes.push({ type: 'remove', kind: 'openings', id: opening.id })
    }
  }
  if (kind === 'rooms') {
    for (const photo of Object.values(scene.photos)) {
      if (photo.roomId === id) changes.push({ type: 'remove', kind: 'photos', id: photo.id })
    }
  }
  if (kind === 'levels') {
    for (const child of ['walls', 'dividers', 'rooms', 'fixtures', 'placements'] as const) {
      for (const entity of Object.values(scene[child])) {
        if (entity.levelId === id) changes.push(...removeEntity(scene, child, entity.id))
      }
    }
  }
  return [...changes, { type: 'remove', kind, id }]
}

interface Line {
  kind: LineKind
  id: string
  start: Point
  end: Point
}

const linesOf = (scene: Scene, levelId: string): Line[] =>
  (['walls', 'dividers'] as const).flatMap((kind) =>
    Object.values(scene[kind])
      .filter((line) => line.levelId === levelId)
      .map(({ id, start, end }) => ({ kind, id, start, end })),
  )

const near = (a: Point, b: Point) => distance(a, b) <= TOLERANCE

/** line을 길게 늘인 선이 host와 만나는 점. host 밖에서 만나거나 평행하면 null. */
function crossing(line: Pick<Line, End>, host: Pick<Line, End>): Point | null {
  const ax = line.end.x - line.start.x
  const ay = line.end.y - line.start.y
  const bx = host.end.x - host.start.x
  const by = host.end.y - host.start.y
  const cross = ax * by - ay * bx
  if (cross === 0) return null
  const u = ((host.start.x - line.start.x) * ay - (host.start.y - line.start.y) * ax) / cross
  if (u < 0 || u > 1) return null
  return roundPoint({ x: host.start.x + u * bx, y: host.start.y + u * by })
}

function nearestOn(p: Point, host: Pick<Line, End>): Point {
  const dx = host.end.x - host.start.x
  const dy = host.end.y - host.start.y
  const t = ((p.x - host.start.x) * dx + (p.y - host.start.y) * dy) / (dx * dx + dy * dy || 1)
  const c = Math.max(0, Math.min(1, t))
  return roundPoint({ x: host.start.x + c * dx, y: host.start.y + c * dy })
}

/**
 * 한 모서리를 옮긴다. 그 점에서 만나거나, 움직인 벽의 중간에 닿아 있던 벽도 따라온다.
 * only를 주면 그 종류의 선만 움직인다. 벽 모서리에 닿은 경계선의 끝을 벽은 두고 옮길 때 쓴다.
 */
export function moveCorner(
  scene: Scene, levelId: string, from: Point, to: Point, only?: LineKind,
): Change[] {
  return moveNodes(scene, levelId, [{ from, to }], (line) => !only || line.kind === only)
}

/**
 * 벽이나 경계선을 평행 이동한다. 이어진 선은 늘어나거나 줄어든다.
 * 끝이 다른 선의 중간에 닿아 있으면 그 선을 따라 미끄러진다.
 * 닿아 있던 선의 끝을 지나칠 만큼 멀리 옮기면 그 선에서 떨어진다. 의도한 동작이며,
 * 열린 끝은 validateScene이 알려준다.
 * 경계선은 가상의 선이므로 벽을 끌고 가지 않는다. 벽 모서리에 닿아 있어도 벽을 따라 미끄러진다.
 */
export function moveLine(scene: Scene, kind: LineKind, id: string, delta: Point): Change[] {
  const line = getEntity(scene, kind, id)
  const shift = (p: Point) => ({ x: p.x + delta.x, y: p.y + delta.y })
  const moved = { start: shift(line.start), end: shift(line.end) }
  const others = linesOf(scene, line.levelId).filter((l) => l.id !== id)
  const stays = (other: Line) => kind === 'dividers' && other.kind === 'walls'
  const target = (end: End) => {
    const p = line[end]
    for (const host of others) {
      const joined = near(host.start, p) || near(host.end, p)
      if ((joined && !stays(host)) || distanceToSegment(p, host) > TOLERANCE) continue
      const point = crossing(moved, host)
      if (point) return point
    }
    return moved[end]
  }
  const moves = [
    { from: line.start, to: target('start') },
    { from: line.end, to: target('end') },
  ]
  return moveNodes(scene, line.levelId, moves, (l) => !stays(l))
}

function moveNodes(
  scene: Scene, levelId: string, moves: { from: Point; to: Point }[],
  movable: (line: Line) => boolean = () => true,
): Change[] {
  const lines = linesOf(scene, levelId)
    .filter(movable)
    .map((original) => ({ original, current: { ...original } }))
  const moved = new Map<(typeof lines)[number], Set<End>>()
  const queue: typeof lines = []
  const moveNode = (from: Point, to: Point) => {
    for (const line of lines) {
      for (const end of ['start', 'end'] as const) {
        if (moved.get(line)?.has(end) || !near(line.original[end], from)) continue
        line.current[end] = to
        moved.set(line, (moved.get(line) ?? new Set()).add(end))
        queue.push(line)
      }
    }
  }
  for (const { from, to } of moves) moveNode(from, to)
  // 움직인 선의 중간에 닿아 있던 끝점을 새 위치로 옮긴다. 각 끝점은 한 번만 움직이므로 반드시 끝난다.
  while (queue.length > 0) {
    const host = queue.shift()!
    for (const line of lines) {
      if (line === host) continue
      for (const end of ['start', 'end'] as const) {
        const p = line.original[end]
        if (moved.get(line)?.has(end)) continue
        if (distanceToSegment(p, host.original) > TOLERANCE) continue
        if (distanceToSegment(p, host.current) <= TOLERANCE) continue
        moveNode(p, crossing(line.original, host.current) ?? nearestOn(p, host.current))
      }
    }
  }

  const changes: Change[] = []
  for (const [{ original, current }, ends] of moved) {
    const { kind, id } = original
    const patch: { start?: Point; end?: Point } = {}
    for (const end of ends) if (distance(original[end], current[end]) > 0) patch[end] = current[end]
    if (!patch.start && !patch.end) continue
    changes.push(...editFields(scene, kind, id, patch))
    if (kind === 'walls') changes.push(...followOpenings(scene, original, current))
  }
  return [...changes, ...followRooms(scene, applyChanges(scene, changes), levelId)]
}

/**
 * 벽을 늘이거나 옆으로 옮길 때는 문·창을 고치지 않는다. 그래야 문·창을 옮기는 동시 편집과 부딪치지 않는다.
 * 다음 두 경우에만 좌표를 고친다.
 * - 벽 전체가 길이 방향으로도 움직였다: 덜 움직인 끝만큼 함께 옮긴다.
 * - 벽이 기울었는데 좌표가 중심선에서 떨어져 있다: 그대로 투영하면 위치가 튀므로 먼저 중심선 위로 옮긴다.
 */
function followOpenings(scene: Scene, before: Line, after: Line): Change[] {
  const dx = before.end.x - before.start.x
  const dy = before.end.y - before.start.y
  const [less, more] = (['start', 'end'] as const)
    .map((end) => {
      const delta = { x: after[end].x - before[end].x, y: after[end].y - before[end].y }
      return { delta, along: delta.x * dx + delta.y * dy }
    })
    .sort((a, b) => Math.abs(a.along) - Math.abs(b.along)) as [Shift, Shift]
  const shift = less.along * more.along > 0 ? less.delta : { x: 0, y: 0 }
  const tilted = dx * (after.end.y - after.start.y) !== dy * (after.end.x - after.start.x)

  return Object.values(scene.openings).flatMap((opening) => {
    const { wallId, x, y } = opening.position
    if (wallId !== before.id) return []
    const { center } = openingSpan(before, opening)
    const base = tilted && distance(center, { x, y }) > TOLERANCE ? roundPoint(center) : { x, y }
    const position = { wallId, x: base.x + shift.x, y: base.y + shift.y }
    if (position.x === x && position.y === y) return []
    return patchFields(scene, 'openings', opening.id, { position })
  })
}
interface Shift {
  delta: Point
  along: number
}

/**
 * 벽이 방의 기준점을 넘어가도 방이 같은 영역을 계속 가리키게 한다.
 * 이동 전후의 영역을 바깥 테두리로 짝지은 뒤, 기준점이 다른 영역의 것이 됐을 때만 옮긴다.
 */
function followRooms(before: Scene, after: Scene, levelId: string): Change[] {
  const oldFaces = levelTopology(before, levelId).faces
  const newFaces = levelTopology(after, levelId).faces
  const pairs = oldFaces
    .flatMap((old) => {
      const ids = new Set(old.outlineIds)
      const inside = interiorPoint(old)
      return newFaces.map((face) => {
        const shared = face.outlineIds.filter((id) => ids.has(id)).length
        const score = shared / (ids.size + face.outlineIds.length - shared)
        const tie = inside && faceContains(face, inside) ? 1e-3 : 0
        return { old, face, score: score && score + tie }
      })
    })
    .filter((pair) => pair.score > 0)
    .sort((a, b) => b.score - a.score)
  const matched = new Map<Face, Face>()
  const claimed = new Set<Face>()
  for (const { old, face } of pairs) {
    if (matched.has(old) || claimed.has(face)) continue
    matched.set(old, face)
    claimed.add(face)
  }

  const changes: Change[] = []
  for (const room of Object.values(before.rooms)) {
    if (room.levelId !== levelId) continue
    const old = oldFaces.find((f) => faceContains(f, room.anchor))
    const match = old && matched.get(old)
    const current = newFaces.find((f) => faceContains(f, room.anchor))
    if (!match || current === match || (current && !claimed.has(current))) continue
    const anchor = interiorPoint(match)
    if (anchor) changes.push(...patchFields(before, 'rooms', room.id, { anchor }))
  }
  return changes
}

/** 벽을 start에서 offset만큼 떨어진 곳에서 나눈다. 앞부분이 기존 id를 유지한다. */
export function splitWall(scene: Scene, wallId: string, offset: number, newId = createId()): Change[] {
  const wall = getEntity(scene, 'walls', wallId)
  const total = distance(wall.start, wall.end)
  const point = roundPoint({
    x: wall.start.x + ((wall.end.x - wall.start.x) * offset) / total,
    y: wall.start.y + ((wall.end.y - wall.start.y) * offset) / total,
  })
  if (!(offset > 0 && offset < total) || near(point, wall.start) || near(point, wall.end)) {
    throw new SceneError('INVALID', '나눌 위치가 벽 끝이거나 벽 밖입니다')
  }
  const { start: _, ...provenance } = wall.provenance ?? {}
  const { provenance: __, ...rest } = wall
  const changes = addEntity(scene, 'walls', {
    ...rest, id: newId, start: point,
    ...(Object.keys(provenance).length > 0 && { provenance }),
  })
  const withNew = applyChanges(scene, changes)
  changes.push(...editFields(withNew, 'walls', wallId, { end: point }))

  const cut = distance(wall.start, point)
  for (const opening of Object.values(scene.openings)) {
    const { position } = opening
    if (position.wallId !== wallId) continue
    // 기울어진 벽에서는 좌표 반올림만큼 어긋날 수 있다.
    const span = openingSpan(wall, opening)
    if (span.offset + span.width <= cut + TOLERANCE / 2) continue
    if (span.offset < cut - TOLERANCE / 2) {
      throw new SceneError('INVALID', '문이나 창이 있는 위치에서는 벽을 나눌 수 없습니다')
    }
    changes.push(...updateEntity(withNew, 'openings', opening.id, {
      position: { ...position, wallId: newId },
    }))
  }

  // 기울어진 벽은 나눈 점을 반올림하면서 살짝 꺾인다. 중간에 닿아 있던 벽이 떨어지면 다시 붙인다.
  const halves = [{ start: wall.start, end: point }, { start: point, end: wall.end }]
  for (const line of linesOf(scene, wall.levelId)) {
    if (line.id === wallId) continue
    const patch: { start?: Point; end?: Point } = {}
    for (const end of ['start', 'end'] as const) {
      const p = line[end]
      if (distanceToSegment(p, wall) > TOLERANCE) continue
      const [closest] = halves.toSorted((a, b) => distanceToSegment(p, a) - distanceToSegment(p, b))
      if (distanceToSegment(p, closest!) > TOLERANCE) patch[end] = nearestOn(p, closest!)
    }
    if (patch.start || patch.end) changes.push(...editFields(scene, line.kind, line.id, patch))
  }
  return changes
}

/** 방이 지정되지 않은 닫힌 영역마다 방을 만든다. 기존 방은 건드리지 않는다. */
export function detectRooms(scene: Scene, levelId: string): Change[] {
  getEntity(scene, 'levels', levelId)
  return addRooms(scene, levelId, roomRegions(scene, levelId).unassigned)
}

function addRooms(scene: Scene, levelId: string, faces: readonly Face[]): Change[] {
  const names = new Set(Object.values(scene.rooms).map((r) => r.name))
  let number = 0
  return faces.flatMap((face) => {
    const anchor = interiorPoint(face)
    if (!anchor) return []
    do number += 1
    while (names.has(`방 ${number}`))
    return addEntity(scene, 'rooms', { levelId, name: `방 ${number}`, type: 'other', anchor })
  })
}

/**
 * 선을 그리거나 옮기는 변경에, 그 결과로 달라지는 방을 이어 붙인 목록을 돌려준다.
 * - 새로 닫힌 영역에는 방을 만든다. 전부터 방이 없던 영역은 사용자가 비워 둔 것이므로 그대로 둔다.
 * - 방의 기준점 위로 선이 지나가면 어느 쪽 방인지 알 수 없으므로, 나뉜 영역 중 넓은 쪽으로 기준점을 옮긴다.
 * 방을 합치거나 지우지는 않는다. 두 방이 한 영역이 되면 validateScene이 알려준다.
 */
export function settleRooms(scene: Scene, levelId: string, changes: readonly Change[]): Change[] {
  if (changes.length === 0) return []
  const before = roomRegions(scene, levelId)
  const result = [...changes]
  let after = applyChanges(scene, changes)
  const lines = linesOf(after, levelId)
  const { faces } = levelTopology(after, levelId)
  const onLine = (p: Point) => lines.some((line) => distanceToSegment(p, line) <= TOLERANCE)
  for (const room of Object.values(after.rooms)) {
    const old = before.regions.get(room.id)
    if (room.levelId !== levelId || !old || !onLine(room.anchor)) continue
    const taken = Object.values(after.rooms).filter((r) => r.id !== room.id && r.levelId === levelId && !onLine(r.anchor))
    const [best] = faces
      .flatMap((face) => {
        const anchor = interiorPoint(face)
        return anchor && faceContains(old, anchor) && !taken.some((r) => faceContains(face, r.anchor))
          ? [{ area: face.area, anchor }]
          : []
      })
      .sort((a, b) => b.area - a.area)
    if (!best) continue
    const moved = patchFields(after, 'rooms', room.id, { anchor: best.anchor })
    result.push(...moved)
    after = applyChanges(after, moved)
  }
  // 벽을 멀리 옮기면 영역이 옛 자리를 벗어나므로, 안쪽 점이 어긋나도 같은 선으로 둘러싸였으면 같은 영역으로 본다.
  const sameOutline = (a: Face, b: Face) =>
    a.outlineIds.length === b.outlineIds.length && a.outlineIds.every((id) => b.outlineIds.includes(id))
  const overlaps = (a: Face, b: Face) => {
    const [p, q] = [interiorPoint(a), interiorPoint(b)]
    return (p !== null && faceContains(b, p)) || (q !== null && faceContains(a, q))
  }
  const fresh = roomRegions(after, levelId).unassigned
    .filter((face) => !before.unassigned.some((old) => sameOutline(old, face) || overlaps(old, face)))
  return [...result, ...addRooms(after, levelId, fresh)]
}

type Span = Pick<Line, End>

/** line에서 others와 같은 자리에 겹친 구간을 뺀 나머지. 겹친 곳의 경계에는 상대 선의 끝점을 그대로 쓴다. */
function uncovered(line: Span, others: readonly Span[]): Span[] {
  const length = distance(line.start, line.end)
  const along = (p: Point) =>
    ((p.x - line.start.x) * (line.end.x - line.start.x) + (p.y - line.start.y) * (line.end.y - line.start.y)) / length
  const covers = others
    .flatMap((other) => {
      const [low, high] = [other.start, other.end].map((p) => ({ p, t: along(p), on: line }))
        .sort((a, b) => a.t - b.t) as [Edge, Edge]
      const from = low.t > 0 ? low : { p: line.start, t: 0, on: other }
      const to = high.t < length ? high : { p: line.end, t: length, on: other }
      // 작은 각도로 엇갈리는 선은 겹친 것이 아니므로, 나란한 구간의 양 끝이 모두 붙어 있을 때만 겹친 것으로 본다.
      const together = [from, to].every(({ p, on }) => distanceToSegment(p, on) <= TOLERANCE)
      return to.t - from.t > TOLERANCE && together ? [{ from, to }] : []
    })
    .sort((a, b) => a.from.t - b.from.t)
  const rest: Span[] = []
  let last = { p: line.start, t: 0 }
  for (const { from, to } of covers) {
    if (from.t > last.t) rest.push({ start: last.p, end: from.p })
    if (to.t > last.t) last = to
  }
  if (last.t < length) rest.push({ start: last.p, end: line.end })
  return rest.filter((s) => distance(s.start, s.end) > TOLERANCE)
}
interface Edge {
  p: Point
  t: number
  on: Span
}

/**
 * 벽이나 경계선을 그린다. 이미 선이 있는 자리에는 겹쳐 만들지 않고 나머지 구간에만 만든다.
 * 전부 겹치면 빈 목록을 돌려준다. 경계선 위에 벽을 그리면 벽이 경계선을 대신한다.
 * 만나는 벽을 나누지 않는다. 이어짐과 교차는 levelTopology가 좌표로 계산한다.
 */
export function drawLine<K extends LineKind>(scene: Scene, kind: K, line: NewEntity<K>): Change[] {
  const checked = check(kind, { ...line, id: line.id ?? createId() })
  if (distance(checked.start, checked.end) <= TOLERANCE) throw new SceneError('INVALID', `${kind}: 길이가 0입니다`)
  const others = linesOf(scene, checked.levelId)
  const blockers = others.filter((other) => kind === 'dividers' || other.kind === 'walls')
  const pieces = uncovered(checked, blockers)
  const changes = pieces.flatMap((piece, i) =>
    addEntity(scene, kind, { ...checked, ...piece, id: i === 0 ? checked.id : createId() } as unknown as NewEntity<K>))
  if (kind === 'walls') {
    for (const divider of others) {
      if (divider.kind !== 'dividers') continue
      const rest = uncovered(divider, pieces)
      if (rest.length === 1 && rest[0]!.start === divider.start && rest[0]!.end === divider.end) continue
      changes.push(...removeEntity(scene, 'dividers', divider.id))
      for (const span of rest) changes.push(...addEntity(scene, 'dividers', { levelId: checked.levelId, ...span }))
    }
  }
  return changes
}

/**
 * 선의 끝 p가 벽의 두께 안에 있으면 그 벽의 중심선으로 옮긴다. 눈에는 닿아 보이는데 이어지지 않는 일을 막는다.
 * from(선의 반대쪽 끝)이 있으면 선의 방향을 지키며 중심선까지 늘이거나 줄인다. ignore의 벽은 보지 않는다.
 */
export function joinPoint(
  scene: Scene, levelId: string, p: Point, from: Point | null = null, ignore: readonly string[] = [],
): Point {
  const walls = Object.values(scene.walls).filter((w) => w.levelId === levelId && !ignore.includes(w.id))
  if (linesOf(scene, levelId).some((l) => !ignore.includes(l.id) && distanceToSegment(p, l) <= TOLERANCE)) return p
  let best: Point | null = null
  for (const wall of walls) {
    if (distanceToSegment(p, wall) > wall.thickness / 2) continue
    const straight = from && crossing({ start: from, end: p }, wall)
    const usable = straight && distance(straight, p) <= wall.thickness && !near(straight, from)
    const point = usable ? straight : nearestOn(p, wall)
    if (from && near(point, from)) continue
    if (!best || distance(point, p) < distance(best, p)) best = point
  }
  return best ?? p
}

/**
 * 새로 그린 벽의 두께 안에 들어온 다른 벽의 열린 끝을 그 벽의 중심선에 잇는 변경. 새 벽이 들어 있는 장면을 넘긴다.
 * 눈에는 닿아 보이는데 방이 닫히지 않는 일을 막는다.
 * 벽은 제 선을 따라 늘이거나 줄이기만 하고 방향은 바꾸지 않는다(기울어진 벽은 좌표를 mm로 맞추는 만큼만 달라진다).
 * 그 선이 새 벽의 중심선과 만나지 않거나 멀리서 만나면, 방이 열린 채 남더라도 그대로 둔다. 나란한 벽이 그렇다.
 * 이미 다른 선과 이어진 끝은 건드리지 않는다. 이으면 이어진 다른 벽이 움직이거나 떨어지고, 문·창이 벽 밖으로 나가는 경우에도 그대로 둔다.
 */
export function joinOpenEnds(scene: Scene, wallId: string): Change[] {
  const host = getEntity(scene, 'walls', wallId)
  const { levelId } = host
  const half = host.thickness / 2
  const length = distance(host.start, host.end)
  const dx = (host.end.x - host.start.x) / length
  const dy = (host.end.y - host.start.y) / length
  /** 새 벽의 start에서 벽을 따라 잰 거리와 중심선에서 떨어진 거리 */
  const local = (p: Point) => {
    const [x, y] = [p.x - host.start.x, p.y - host.start.y]
    return { along: x * dx + y * dy, across: y * dx - x * dy }
  }
  /** fixed에서 p로 가는 선이 새 벽의 중심선과 만나는 점. 새 벽 밖이거나 fixed의 뒤쪽이면 null. */
  const meeting = (fixed: Point, p: Point): Point | null => {
    const [a, b] = [local(fixed), local(p)]
    const ratio = a.across / (a.across - b.across)
    const t = a.along + ratio * (b.along - a.along)
    if (!(ratio > 0 && ratio < Infinity && t >= -TOLERANCE && t <= length + TOLERANCE)) return null
    const on = Math.max(0, Math.min(length, t))
    return roundPoint({ x: host.start.x + on * dx, y: host.start.y + on * dy })
  }
  /** 새 벽의 두께 안. 끝에서는 모서리가 채워지는 자리인 두께의 절반 너머까지 본다. */
  const inside = (p: Point) => {
    const { along, across } = local(p)
    return Math.abs(across) <= half && along >= -half && along <= length + half
  }
  const changes: Change[] = []
  if (length === 0) return changes
  let current = scene
  for (const { id } of linesOf(scene, levelId)) {
    if (id === wallId || !findEntity(scene, 'walls', id)) continue
    for (const [end, other] of [['start', 'end'], ['end', 'start']] as const) {
      const line = getEntity(current, 'walls', id)
      const [p, fixed] = [line[end], line[other]]
      if (!inside(p) || distanceToSegment(fixed, host) <= TOLERANCE) continue
      if (linesOf(current, levelId).some((l) => l.id !== id && distanceToSegment(p, l) <= TOLERANCE)) continue
      // 두께의 절반 안에 있는 끝은 각도가 작을수록 멀리서 만난다. 두께가 같으면 약 7도까지 잇는다.
      const target = meeting(fixed, p)
      if (!target || near(target, fixed) || distance(target, p) > 2 * (host.thickness + line.thickness)) continue
      const joined = moveCorner(current, levelId, p, target)
      const after = applyChanges(current, joined)
      if (dragsOthers(current, after, levelId, id) || cutsCrossing(current, after, id) || losesOpening(current, after, id)) continue
      changes.push(...joined)
      current = after
    }
  }
  return changes
}

/** 줄어든 벽이, 가로질러 이어져 있던 다른 선에서 떨어지는지 */
function cutsCrossing(before: Scene, after: Scene, wallId: string): boolean {
  const [old, now] = [getEntity(before, 'walls', wallId), getEntity(after, 'walls', wallId)]
  return linesOf(before, old.levelId).some((line) => {
    const point = line.id === wallId ? null : crossing(old, line)
    return point !== null && distanceToSegment(point, old) <= TOLERANCE && distanceToSegment(point, now) > TOLERANCE
  })
}

/** id 말고 다른 선이 좌표 반올림보다 많이 움직였는지 */
const dragsOthers = (before: Scene, after: Scene, levelId: string, id: string) =>
  linesOf(before, levelId).some((line) => {
    const now = findEntity(after, line.kind, line.id)
    return line.id !== id && now !== undefined
      && Math.max(distance(line.start, now.start), distance(line.end, now.end)) > 2 * TOLERANCE
  })

/** 벽 안에 있던 문·창이 벽 밖으로 나가게 됐는지 */
function losesOpening(before: Scene, after: Scene, wallId: string): boolean {
  const fits = (scene: Scene, opening: EntityOf<'openings'>) => {
    const wall = getEntity(scene, 'walls', wallId)
    const { offset, width } = openingSpan(wall, opening)
    return offset >= -TOLERANCE && offset + width <= distance(wall.start, wall.end) + TOLERANCE
  }
  return Object.values(before.openings).some((opening) =>
    opening.position.wallId === wallId && fits(before, opening) && !fits(after, after.openings[opening.id]!))
}
