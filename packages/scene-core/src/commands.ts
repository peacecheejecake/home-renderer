import { applyChanges, type Change } from './changes.ts'
import { createId } from './ids.ts'
import {
  entitySchemas, type EntityOf, type Kind, type Point, type Provenance, type Scene, type Wall,
} from './schema.ts'
import { distance, interiorPoint, roomRegions } from './topology.ts'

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
export type EntityPatch<K extends Kind> = {
  [F in Exclude<keyof EntityOf<K>, 'id' | 'provenance'>]?: EntityOf<K>[F] | undefined
}
export interface EditOrigin {
  source: 'user' | 'document' | 'ai'
  confidence?: number
}

export function getEntity<K extends Kind>(scene: Scene, kind: K, id: string): EntityOf<K> {
  const table = scene[kind] as Record<string, EntityOf<K>>
  const entity = Object.hasOwn(table, id) ? table[id] : undefined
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

export function addEntity<K extends Kind>(scene: Scene, kind: K, input: NewEntity<K>): Change[] {
  const entity = check(kind, { ...input, id: input.id ?? createId() })
  if (Object.hasOwn(scene[kind], entity.id)) {
    throw new SceneError('INVALID', `${kind}에 ${entity.id}가 이미 있습니다`)
  }
  if ('levelId' in entity) getEntity(scene, 'levels', entity.levelId)
  if ('wallId' in entity) getEntity(scene, 'walls', entity.wallId)
  return [{ type: 'put', kind, entity }]
}

/**
 * 값이 undefined인 필드는 지운다.
 * 사용자가 정한 값은 ai나 document 출처의 수정으로 덮어쓰지 않는다.
 */
export function updateEntity<K extends Kind>(
  scene: Scene, kind: K, id: string, patch: EntityPatch<K>, origin: EditOrigin = { source: 'user' },
): Change[] {
  const current = getEntity(scene, kind, id) as Record<string, unknown> & { provenance?: Provenance }
  const provenance: Provenance = { ...current.provenance }
  const set: Record<string, unknown> = {}
  const unset: string[] = []
  for (const [field, value] of Object.entries(patch)) {
    const userOwned = current[field] !== undefined && !provenance[field]
    if (origin.source === 'user') delete provenance[field]
    else {
      if (userOwned) continue
      provenance[field] = {
        source: origin.source,
        ...(origin.confidence !== undefined && { confidence: origin.confidence }),
      }
    }
    if (value === undefined) {
      unset.push(field)
      delete provenance[field]
    } else set[field] = value
  }
  if (Object.keys(set).length === 0 && unset.length === 0) return []
  if (Object.keys(provenance).length > 0) set.provenance = provenance
  else if (current.provenance) unset.push('provenance')

  const change: Change = { type: 'patch', kind, id, set, unset }
  const next = getEntity(applyChanges(scene, [change]), kind, id)
  check(kind, next)
  if ('levelId' in next) getEntity(scene, 'levels', next.levelId)
  if ('wallId' in next) getEntity(scene, 'walls', next.wallId)
  return [change]
}

/** 벽을 지우면 그 벽의 문·창도, 층을 지우면 그 층의 모든 요소도 함께 지운다. */
export function removeEntity(scene: Scene, kind: Kind, id: string): Change[] {
  getEntity(scene, kind, id)
  const changes: Change[] = []
  if (kind === 'walls') {
    for (const opening of Object.values(scene.openings)) {
      if (opening.wallId === id) changes.push({ type: 'remove', kind: 'openings', id: opening.id })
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

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y

/** 한 모서리를 옮긴다. 그 점에서 만나는 벽과 가상 경계선이 모두 따라온다. */
export function moveCorner(scene: Scene, levelId: string, from: Point, to: Point): Change[] {
  return moveCorners(scene, levelId, [{ from, to }])
}

/** 벽을 평행 이동한다. 양 끝에 이어진 벽은 늘어나거나 줄어든다. */
export function moveWall(scene: Scene, wallId: string, delta: Point): Change[] {
  const wall = getEntity(scene, 'walls', wallId)
  const shift = (p: Point) => ({ x: p.x + delta.x, y: p.y + delta.y })
  return moveCorners(scene, wall.levelId, [
    { from: wall.start, to: shift(wall.start) },
    { from: wall.end, to: shift(wall.end) },
  ])
}

function moveCorners(scene: Scene, levelId: string, moves: { from: Point; to: Point }[]): Change[] {
  const changes: Change[] = []
  for (const kind of ['walls', 'dividers'] as const) {
    for (const line of Object.values(scene[kind])) {
      if (line.levelId !== levelId) continue
      const patch: { start?: Point; end?: Point } = {}
      for (const { from, to } of moves) {
        if (same(from, to)) continue
        if (same(line.start, from)) patch.start = to
        if (same(line.end, from)) patch.end = to
      }
      if (patch.start || patch.end) changes.push(...updateEntity(scene, kind, line.id, patch))
    }
  }
  return [...changes, ...followRooms(scene, applyChanges(scene, changes), levelId)]
}

/** 벽이 방의 기준점을 넘어가도 같은 벽으로 둘러싸인 영역을 계속 가리키게 한다. */
function followRooms(before: Scene, after: Scene, levelId: string): Change[] {
  const old = roomRegions(before, levelId).regions
  const current = roomRegions(after, levelId)
  const faces = new Set([...current.regions.values(), ...current.unassigned])
  const changes: Change[] = []
  for (const [roomId, face] of old) {
    if (!face) continue
    const boundary = new Set(face.boundaryIds)
    let best = null
    let bestScore = 0
    for (const candidate of faces) {
      if (!candidate) continue
      const shared = candidate.boundaryIds.filter((id) => boundary.has(id)).length
      const score = shared / (boundary.size + candidate.boundaryIds.length - shared)
      if (score > bestScore) [best, bestScore] = [candidate, score]
    }
    if (!best || best === current.regions.get(roomId)) continue
    const anchor = interiorPoint(best)
    if (anchor) changes.push({ type: 'patch', kind: 'rooms', id: roomId, set: { anchor }, unset: [] })
  }
  return changes
}

/** 벽을 start에서 offset만큼 떨어진 곳에서 나눈다. 앞부분이 기존 id를 유지한다. */
export function splitWall(scene: Scene, wallId: string, offset: number, newId = createId()): Change[] {
  const wall = getEntity(scene, 'walls', wallId)
  const total = distance(wall.start, wall.end)
  if (offset <= 0 || offset >= total) throw new SceneError('INVALID', '나눌 위치가 벽 밖입니다')
  const point = {
    x: Math.round(wall.start.x + ((wall.end.x - wall.start.x) * offset) / total),
    y: Math.round(wall.start.y + ((wall.end.y - wall.start.y) * offset) / total),
  }
  const rest: Wall = { ...wall, id: newId, start: point }
  const changes = [
    ...addEntity(scene, 'walls', rest),
    { type: 'patch', kind: 'walls', id: wallId, set: { end: point }, unset: [] } satisfies Change,
  ]
  const cut = Math.round(distance(wall.start, point))
  for (const opening of Object.values(scene.openings)) {
    if (opening.wallId !== wallId || opening.offset + opening.width <= cut) continue
    if (opening.offset < cut) throw new SceneError('INVALID', '문이나 창이 있는 위치에서는 벽을 나눌 수 없습니다')
    changes.push({
      type: 'patch', kind: 'openings', id: opening.id,
      set: { wallId: newId, offset: opening.offset - cut }, unset: [],
    })
  }
  return changes
}

/** 방이 지정되지 않은 닫힌 영역마다 방을 만든다. 기존 방은 건드리지 않는다. */
export function detectRooms(scene: Scene, levelId: string): Change[] {
  getEntity(scene, 'levels', levelId)
  let number = Object.values(scene.rooms).filter((r) => r.levelId === levelId).length
  return roomRegions(scene, levelId).unassigned.flatMap((face) => {
    const anchor = interiorPoint(face)
    if (!anchor) return []
    number += 1
    return addEntity(scene, 'rooms', { levelId, name: `방 ${number}`, type: 'other', anchor })
  })
}
