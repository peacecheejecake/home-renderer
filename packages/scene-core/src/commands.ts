import { applyChanges, fieldGroup, isUserOwned, type Change } from './changes.ts'
import { SceneError } from './errors.ts'
import { createId } from './ids.ts'
import { checkSceneSize } from './limits.ts'
import { planPush, straightRun, type PushLine } from './push.ts'
import {
  entitySchemas, findEntity, kinds, type EntityOf, type FurnitureVersion, type Kind, type Point, type Scene,
} from './schema.ts'
import {
  TOLERANCE, areaOf, distance, distanceToSegment, faceContains, interiorPoint, levelOutlines, openingSpan,
  roomOutlines, roundPoint, type FaceOutline,
} from './topology.ts'
import { isUserTouched, sameValue } from './values.ts'

export { SceneError } from './errors.ts'

/**
 * 편집 명령은 장면을 바꾸지 않고 변경 목록만 돌려준다.
 * 호출한 쪽에서 applyChanges로 적용하거나 공유 문서에 전달한다.
 */

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type NewEntity<K extends Kind> = DistributiveOmit<EntityOf<K>, 'id'> & { id?: string }
/** 벽과 경계선의 start, end는 이어진 선과 방이 함께 따라와야 하므로 moveCorner와 moveLine으로만 바꾼다. */
type FixedField<K extends Kind> = 'id' | 'provenance' | (K extends LineKind ? End : never)
export type EntityPatch<K extends Kind> = {
  [F in Exclude<keyof EntityOf<K>, FixedField<K>>]?: EntityOf<K>[F] | undefined
}
export type LineKind = 'walls' | 'dividers'
type End = 'start' | 'end'

/** 사용자가 직접 시킨 항목. 하나씩 적는다. "전부"를 뜻하는 값은 없다. */
export interface Permissions {
  /** 사용자 값이라도 덮어쓸 필드. 쓴 값은 사용자 값으로 남는다. */
  overwrite?: readonly { kind: Kind; id: string; field: string }[]
  /** 사용자가 만들거나 고쳤더라도 지울 요소 */
  remove?: readonly { kind: Kind; id: string }[]
}

/** 하지 않은 일과 이유 */
export interface Skip {
  action: 'update' | 'move' | 'split' | 'draw' | 'remove' | 'join'
  kind: Kind
  id: string
  /**
   * - PROTECTED: 사용자가 정한 것이라 needs의 항목을 시켜야 한다.
   * - ALREADY_DRAWN: 그 자리에 이미 선이 있다.
   * - MOVES_TOGETHER: 시키지 않은 벽이 한 직선으로 이어져 있어 함께 움직여야 한다. 그 벽도 시켜야 하며 needs에 들어 있다.
   */
  reason: 'PROTECTED' | 'ALREADY_DRAWN' | 'MOVES_TOGETHER'
  needs?: Required<Permissions>
}

/**
 * 누가 정한 값인지. 사용자가 아니면(ai, document) 명령이 사용자가 정한 것을 지킨다.
 * - 값만 고치는 명령은 사용자 값인 필드를 빼고 고친다.
 * - 벽 이동, 나누기, 삭제, 그리기는 허용되지 않은 것이 하나라도 있으면 빈 목록을 돌려준다.
 * 시킨 선에 이어진 선, 거기 붙은 문·창, 방의 기준점은 허용 없이 따라 움직이고, 사용자 값이면 사용자 값으로 남는다.
 */
export interface EditOrigin {
  source: 'user' | 'document' | 'ai'
  confidence?: number
  allow?: Permissions
  /** 지키느라 하지 않은 일을 알린다. */
  onSkip?: (skip: Skip) => void
  /** 시키지 않았지만 따라 움직인 필드를 알린다. */
  onFollow?: (kind: Kind, id: string, fields: readonly string[]) => void
}
const USER: EditOrigin = { source: 'user' }

const isUser = (origin: EditOrigin) => origin.source === 'user'
const recordOf = ({ source, confidence }: EditOrigin) => ({ source, ...(confidence !== undefined && { confidence }) })
const isGranted = (origin: EditOrigin, kind: Kind, id: string, field: string) =>
  origin.allow?.overwrite?.some((p) => p.kind === kind && p.id === id && p.field === field) ?? false
const mayRemove = (origin: EditOrigin, kind: Kind, id: string) =>
  origin.allow?.remove?.some((p) => p.kind === kind && p.id === id) ?? false
const protect = (
  origin: EditOrigin, action: Skip['action'], kind: Kind, id: string, needs: Permissions,
) => origin.onSkip?.({ action, kind, id, reason: 'PROTECTED', needs: { overwrite: [], remove: [], ...needs } })

/** 영역을 계산하기 전에 부른다. 사용자의 편집은 막지 않는다. */
const checkSize = (scene: Scene, origin: EditOrigin) => {
  if (!isUser(origin)) checkSceneSize(scene)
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

/** 새 요소의 출처 기록. 시킨 필드는 사용자 값이므로 기록하지 않는다. */
function stamp(kind: Kind, id: string, fields: object, origin: EditOrigin) {
  const names = Object.entries(fields)
    .filter(([field, value]) => value !== undefined && field !== 'id' && field !== 'provenance' && !isGranted(origin, kind, id, field))
  return names.length > 0 ? { provenance: Object.fromEntries(names.map(([field]) => [field, recordOf(origin)])) } : {}
}

/**
 * origin이 사용자가 아니면 input의 출처 기록은 무시하고 origin으로 기록한다.
 * 가구 사본은 putFurnitureVersion과 같다. 출처 기록이 없고, 같은 내용이 이미 있으면 아무것도 하지 않는다.
 */
export function addEntity<K extends Kind>(
  scene: Scene, kind: K, input: NewEntity<K>, origin: EditOrigin = USER,
): Change[] {
  const id = input.id ?? createId()
  if (kind === 'furnitureVersions') return putFurnitureVersion(scene, { ...input, id } as FurnitureVersion)
  const { provenance: _, ...fields } = input
  const changes = isUser(origin)
    ? putNew(scene, kind, { ...input, id })
    : putNew(scene, kind, { ...fields, id, ...stamp(kind, id, fields, origin) })
  if (kind !== 'placements') return changes
  return [...versionOfPlacement(scene, (changes[0] as Extract<Change, { type: 'put' }>).entity as EntityOf<'placements'>), ...changes]
}

/**
 * 가구 배치는 장면에 있는 사본을 가리키고 그 크기여야 한다. 그 사본의 put을 돌려준다.
 * 배치와 함께 실어, 놓기를 되돌린 뒤 정리 함수가 사본을 지워도 다시 하기가 사본 없는 배치를 만들지 않게 한다.
 */
function versionOfPlacement(scene: Scene, { item, size }: EntityOf<'placements'>): Change[] {
  if (item.type !== 'furniture') return []
  const version = findEntity(scene, 'furnitureVersions', item.variantVersionId)
  if (!version) throw new SceneError('NOT_FOUND', `가구 사본 ${item.variantVersionId}가 없습니다. placeFurniture로 사본과 함께 놓아 주세요`)
  if (!sameValue(size, version.size)) throw new SceneError('INVALID', 'placements.size: 가구의 크기는 사본의 크기와 같아야 합니다')
  return [{ type: 'put', kind: 'furnitureVersions', entity: version }]
}

/** 값이 undefined인 필드를 뺀다. 저장소를 거친 사본과 내용을 비교할 수 있게 한다. */
const withoutUndefined = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown

/**
 * 사본이 같은지 볼 때 쓰는 내용. 대표 사진은 뺀다. 백업에서 사진이 빠지거나 서버로 옮기며 이미지 id가 바뀌어도
 * 같은 가구를 다시 놓을 수 있어야 하기 때문이다. furnitureVersionId도 이 내용으로 만든다.
 */
export function versionIdentity<T extends Partial<FurnitureVersion>>(version: T): Omit<T, 'image' | 'provenance'> {
  const { image: _, provenance: __, ...rest } = version
  return rest
}

/**
 * 가구 사본을 넣는다. 사본은 바뀌지 않으므로, 같은 id의 사본이 이미 있을 때 내용이 같으면 아무것도 하지 않고
 * 다르면 SceneError(INVALID)를 던진다. 두 사람이 같은 가구를 동시에 놓아도 실패하지 않게 하기 위해서다.
 * 대표 사진(image)만 다른 사본은 같은 사본으로 보고 있던 것을 둔다(versionIdentity).
 * 내용으로 만든 id(furnitureVersionId)를 쓰면 같은 내용의 사본이 하나로 모인다.
 * always면 같은 내용이 있어도 put을 돌려준다. 놓기를 되돌린 뒤 정리 함수가 사본을 지워도 다시 하기가 사본을 함께 넣게 하기 위해서다.
 */
export function putFurnitureVersion(scene: Scene, version: FurnitureVersion, { always = false } = {}): Change[] {
  const entity = check('furnitureVersions', withoutUndefined(version))
  const existing = findEntity(scene, 'furnitureVersions', entity.id)
  if (existing) {
    // 저장소를 거친 사본도 스키마로 정규화해 비교한다.
    if (sameValue(versionIdentity(check('furnitureVersions', withoutUndefined(existing))), versionIdentity(entity))) {
      return always ? [{ type: 'put', kind: 'furnitureVersions', entity: existing }] : []
    }
    throw new SceneError('INVALID', `가구 사본 ${entity.id}는 이미 다른 내용으로 있습니다. 사본은 고칠 수 없으니 새 id로 넣어 주세요`)
  }
  return putNew(scene, 'furnitureVersions', entity)
}

/** 출처 기록까지 정해진 요소를 검사하고 넣는다. */
function putNew(scene: Scene, kind: Kind, input: object): Change[] {
  const entity = check(kind, input)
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
  scene: Scene, kind: K, id: string, patch: EntityPatch<K>, origin: EditOrigin = USER,
): Change[] {
  if (kind === 'furnitureVersions') {
    throw new SceneError('INVALID', '가구 사본은 고칠 수 없습니다. 다른 변형으로 바꾸려면 replaceItem을 씁니다')
  }
  const fixed = ['id', 'provenance', ...(kind === 'walls' || kind === 'dividers' ? ['start', 'end'] : [])]
  for (const field of Object.keys(patch)) {
    if (fixed.includes(field) || !Object.hasOwn(entitySchemas[kind].shape, field)) {
      throw new SceneError('INVALID', `${kind}.${field}: updateEntity로 바꿀 수 없는 필드입니다`)
    }
  }
  if (kind !== 'placements') return editFields(scene, kind, id, patch, origin)
  const kept = keepGroups(scene, 'placements', id, patch as Record<string, unknown>, origin)
  checkFurnitureSize(scene, id, kept as EntityPatch<'placements'>)
  // 가구를 바꾸면 그 사본의 put을 함께 싣는다. 되돌린 뒤 정리 함수가 사본을 지워도 다시 하기가 사본 없는 배치를 만들지 않는다.
  const item = (kept as EntityPatch<'placements'>).item
  const changes = editFields(scene, kind, id, kept, origin)
  const changed = changes.some((c) => c.type === 'patch' && Object.hasOwn(c.set, 'item'))
  return changed && item?.type === 'furniture' ? [...versionPut(scene, item.variantVersionId), ...changes] : changes
}

/** 장면에 있는 사본을 다시 넣는 변경. 같은 내용의 put이라 장면은 바뀌지 않는다. 사본이 없으면(이전 장면) 빈 목록이다. */
function versionPut(scene: Scene, id: string): Change[] {
  const entity = findEntity(scene, 'furnitureVersions', id)
  return entity ? [{ type: 'put', kind: 'furnitureVersions', entity }] : []
}

/**
 * 사용자가 아닌 수정에서, 묶인 필드(FIELD_GROUPS) 중 하나라도 사용자 값이라 고칠 수 없으면 묶음 전체를 빼고 알린다.
 * 가구와 크기가 하나만 바뀌어 어긋나지 않게 하기 위해서다.
 */
function keepGroups(scene: Scene, kind: Kind, id: string, patch: Record<string, unknown>, origin: EditOrigin) {
  if (isUser(origin)) return patch
  const current = getEntity(scene, kind, id) as Record<string, unknown>
  const blocked = (field: string) => Object.hasOwn(patch, field) && isUserOwned(current as EntityOf<Kind>, field)
    && !isGranted(origin, kind, id, field) && !sameValue(current[field], patch[field])
  const kept = { ...patch }
  for (const group of new Set(Object.keys(patch).map((field) => fieldGroup(kind, field)))) {
    const needs = group.filter(blocked)
    if (group.length < 2 || needs.length === 0) continue
    for (const field of group) delete kept[field]
    protect(origin, 'update', kind, id, { overwrite: needs.map((field) => ({ kind, id, field })) })
  }
  return kept
}

/**
 * 가구의 크기는 사본이 정하므로 크기만 고치는 수정은 거절한다. 빈 공간은 크기를 고칠 수 있다.
 * 가구를 바꿀 때 크기를 함께 주면 새 사본의 크기와 같아야 한다. 사본이 없는 가구(이전 장면)는 크기를 그대로 둔다.
 */
function checkFurnitureSize(scene: Scene, id: string, patch: EntityPatch<'placements'>) {
  // 크기가 사본과 다른 배치(validateScene이 알린다)도 옮기거나 이름을 바꿀 수는 있어야 한다.
  if (!Object.hasOwn(patch, 'item') && !Object.hasOwn(patch, 'size')) return
  const current = getEntity(scene, 'placements', id)
  const item = Object.hasOwn(patch, 'item') ? patch.item : current.item
  const size = Object.hasOwn(patch, 'size') ? patch.size : current.size
  if (!item || item.type !== 'furniture' || !size) return
  const version = findEntity(scene, 'furnitureVersions', item.variantVersionId)
  const expected = version?.size ?? (sameValue(item, current.item) ? current.size : undefined)
  if (expected && sameValue(size, expected)) return
  throw new SceneError('INVALID', version || Object.hasOwn(patch, 'size')
    ? 'placements.size: 가구의 크기는 바꿀 수 없습니다. 다른 변형으로 교체(replaceItem)해 주세요'
    : 'placements.item: 없는 가구 사본입니다. 사본과 함께 placeFurniture나 replaceItem으로 넣어 주세요')
}

/**
 * 값과 출처를 함께 바꾼다.
 * follow는 시킨 요소를 따라 움직이는 필드다. 사용자 값이어도 고치고, 사용자 값으로 남긴다.
 * 그러지 않으면 사용자가 놓은 벽이 옆 벽을 따라 한 번 움직인 뒤로 보호받지 못한다.
 */
function editFields(
  scene: Scene, kind: Kind, id: string, patch: object, origin: EditOrigin = USER, follow: readonly string[] = [],
): Change[] {
  const current = getEntity(scene, kind, id)
  const set: Record<string, unknown> = {}
  const unset: string[] = []
  const missing: string[] = []
  let overwrites = false
  for (const [field, value] of Object.entries(patch)) {
    const granted = isGranted(origin, kind, id, field)
    const owned = !isUser(origin) && isUserOwned(current, field)
    if (owned && !granted && !follow.includes(field)) {
      if (!sameValue((current as Record<string, unknown>)[field], value)) missing.push(field)
      continue
    }
    if (granted) overwrites = true
    if (value === undefined) unset.push(field)
    else set[field] = value
    if (!isUser(origin) && !granted) {
      if (!owned) set[`provenance.${field}`] = recordOf(origin)
    } else if (value !== undefined) unset.push(`provenance.${field}`)
    else set[`provenance.${field}`] = { source: 'user' }
  }
  if (missing.length > 0) {
    protect(origin, 'update', kind, id, { overwrite: missing.map((field) => ({ kind, id, field })) })
  }
  if (follow.length > 0) origin.onFollow?.(kind, id, follow)
  // patch의 origin은 사용자 값을 다시 빼므로, 사용자 값을 일부러 쓰는 patch에는 남기지 않는다.
  // 선의 끝도 일부만 빠지면 이음매가 끊기므로 남기지 않는다.
  const exact = overwrites || follow.length > 0 || 'start' in patch || 'end' in patch
  return patchFields(scene, kind, id, set, unset, exact ? 'user' : origin.source)
}

/** 시킨 요소를 따라 움직인 값을 출처는 그대로 두고 바꾼다. */
function followField(scene: Scene, kind: Kind, id: string, set: Record<string, unknown>, origin: EditOrigin): Change[] {
  origin.onFollow?.(kind, id, Object.keys(set))
  return patchFields(scene, kind, id, set)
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

/**
 * 벽을 지우면 그 벽의 문·창도, 방을 지우면 그 방의 사진도, 층을 지우면 그 층의 모든 요소도 함께 지운다.
 * origin이 사용자가 아니면, 함께 지워질 사용자 요소 중 하나라도 허용되지 않았을 때 아무것도 지우지 않는다.
 */
export function removeEntity(scene: Scene, kind: Kind, id: string, origin: EditOrigin = USER): Change[] {
  const changes = removals(scene, kind, id)
  if (isUser(origin)) return changes
  const needs = removalNeeds(scene, changes, origin)
  if (needs.length > 0) {
    protect(origin, 'remove', kind, id, { remove: needs })
    return []
  }
  return changes
}

/** 지우려면 허용이 더 필요한 사용자 요소 */
const removalNeeds = (scene: Scene, changes: readonly Removal[], origin: EditOrigin) => changes
  .filter((c) => isUserTouched(getEntity(scene, c.kind, c.id)) && !mayRemove(origin, c.kind, c.id))
  .map((c) => ({ kind: c.kind, id: c.id }))

type Removal = Extract<Change, { type: 'remove' }>
function removals(scene: Scene, kind: Kind, id: string): Removal[] {
  getEntity(scene, kind, id)
  // 배치 삭제를 되돌릴 때 사본이 있어야 하므로, 편집 중에는 쓰이는 사본을 지우지 않는다. 정리는 pruneFurnitureVersions가 한다.
  if (kind === 'furnitureVersions') {
    const user = Object.values(scene.placements).find((p) => p.item.type === 'furniture' && p.item.variantVersionId === id)
    if (user) throw new SceneError('INVALID', `가구 사본 ${id}는 배치 ${user.id}가 쓰고 있어 지울 수 없습니다`)
  }
  const changes: Removal[] = []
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
        if (entity.levelId === id) changes.push(...removals(scene, child, entity.id))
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

const APART = '이 편집을 하면 이어져 있던 벽이나 경계선이 떨어집니다'

/** 두 선이 서로의 중간을 가로지르는지 */
function crossesMiddle(a: Pick<Line, End>, b: Pick<Line, End>): boolean {
  const side = (o: Point, p: Point, q: Point) => Math.sign((p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x))
  return side(a.start, a.end, b.start) * side(a.start, a.end, b.end) < 0
    && side(b.start, b.end, a.start) * side(b.start, b.end, a.end) < 0
}

/**
 * 선을 옮기거나 나눈 뒤에도 이어져 있던 끝이 모두 이어져 있는지 본다. 사용자는 벽을 멀리 옮겨 떼어 낼 수 있지만
 * AI나 도면 인식은 그러지 못한다. heirs는 나뉜 벽을 이어받은 벽들이다.
 * 벽끼리는 닿아 있던 벽에 그대로 닿아야 한다. 경계선은 벽을 따라 미끄러지므로 어느 선에든 닿아 있으면 된다.
 * 중간끼리 교차한 선도 이어진 것이므로(levelTopology가 그렇게 본다) 계속 만나야 한다.
 */
function checkJoined(before: Line[], after: Line[], origin: EditOrigin, heirs: Record<string, string[]> = {}) {
  if (isUser(origin)) return
  const now = new Map(after.map((line) => [line.id, line]))
  const solid = (lines: Line[]) => lines.filter((l) => distance(l.start, l.end) > TOLERANCE)
  const [old, current] = [solid(before), solid(after)]
  const fail = (id: string, message: string): never => { throw new SceneError('INVALID', `${id}: ${message}`) }
  const left = new Set(current.map((l) => l.id))
  for (const { id } of old) if (!left.has(id)) fail(id, '길이가 1mm보다 길어야 합니다')
  // 그대로 있는 선끼리는 떨어질 수 없으므로, 달라진 선이 낀 쌍만 본다.
  const changed = new Set(old.filter((l) => heirs[l.id] || distance(l.start, now.get(l.id)!.start) + distance(l.end, now.get(l.id)!.end) > 0))
  for (const line of old) {
    for (const end of ['start', 'end'] as const) {
      const near = (l: Line) => l.id !== line.id && distanceToSegment(line[end], l) <= TOLERANCE
      if (!changed.has(line) && ![...changed].some(near)) continue
      const touched = old.filter(near)
      if (touched.length === 0) continue
      // 나뉜 벽의 뒤쪽 끝은 새 벽이 이어받는다.
      const owner = heirs[line.id]?.at(end === 'start' ? 0 : -1) ?? line.id
      const p = now.get(owner)![end]
      const touches = (ids: string[]) => ids.some((i) => i !== owner && distanceToSegment(p, now.get(i)!) <= TOLERANCE)
      const kept = touches(current.map((l) => l.id)) && touched.every((other) =>
        line.kind === 'dividers' || other.kind === 'dividers' || touches(heirs[other.id] ?? [other.id]))
      if (!kept) fail(line.id, APART)
    }
  }
  const meets = (a: Line, b: Line) => crossesMiddle(a, b)
    || (['start', 'end'] as const).some((end) => distanceToSegment(a[end], b) <= TOLERANCE || distanceToSegment(b[end], a) <= TOLERANCE)
  const parts = (line: Line) => (heirs[line.id] ?? [line.id]).map((id) => now.get(id)!)
  changed.forEach((a) => {
    for (const b of old) {
      if (crossesMiddle(a, b) && !parts(a).some((p) => parts(b).some((q) => meets(p, q)))) fail(a.id, APART)
    }
  })
}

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
 * origin이 사용자가 아니면 그 점에서 만나는 모든 선의 끝이 시킨 항목이다.
 */
export function moveCorner(
  scene: Scene, levelId: string, from: Point, to: Point, only?: LineKind, origin: EditOrigin = USER,
): Change[] {
  return moveNodes(scene, levelId, [{ from, to }], (line) => !only || line.kind === only, origin,
    (line, end) => near(line[end], from))
}

/**
 * 벽이나 경계선을 평행 이동한다. 이어진 선은 늘어나거나 줄어든다.
 * 끝이 다른 선의 중간에 닿아 있으면 그 선을 따라 미끄러진다.
 * 닿아 있던 선의 끝을 지나칠 만큼 멀리 옮기면 그 선에서 떨어진다. 의도한 동작이며,
 * 열린 끝은 validateScene이 알려준다.
 * 경계선은 가상의 선이므로 벽을 끌고 가지 않는다. 벽 모서리에 닿아 있어도 벽을 따라 미끄러진다.
 * origin이 사용자가 아니면 이 선의 양 끝이 시킨 항목이고, 선이 떨어지는 이동은 SceneError(INVALID)를 던진다.
 */
export function moveLine(
  scene: Scene, kind: LineKind, id: string, delta: Point, origin: EditOrigin = USER,
): Change[] {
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
  return moveNodes(scene, line.levelId, moves, (l) => !stays(l), origin, (l) => l.id === id)
}

function moveNodes(
  scene: Scene, levelId: string, moves: { from: Point; to: Point }[],
  movable: (line: Line) => boolean, origin: EditOrigin, isNamed: (line: Line, end: End) => boolean,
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

  const shifted = [...moved].flatMap(([{ original, current }, ends]) => {
    const patch: { start?: Point; end?: Point } = {}
    for (const end of ends) if (distance(original[end], current[end]) > 0) patch[end] = current[end]
    return patch.start || patch.end ? [{ original, current, patch }] : []
  })
  if (!isUser(origin)) {
    // 이어진 선은 함께 움직여야 하므로, 시킨 끝 하나라도 허용되지 않았으면 전부 움직이지 않는다.
    const needs = shifted.flatMap(({ original: { kind, id }, original, patch }) =>
      (Object.keys(patch) as End[])
        .filter((end) => isNamed(original, end) && isUserOwned(getEntity(scene, kind, id), end) && !isGranted(origin, kind, id, end))
        .map((field) => ({ kind, id, field })))
    if (needs[0]) {
      protect(origin, 'move', needs[0].kind, needs[0].id, { overwrite: needs })
      return []
    }
  }
  const changes = shifted.flatMap(({ original, current, patch }) => moveEnds(scene, original, current, patch, origin, (end) => isNamed(original, end)))
  const after = applyChanges(scene, changes)
  checkJoined(linesOf(scene, levelId), linesOf(after, levelId), origin)
  checkSize(after, origin)
  return [...changes, ...followRooms(scene, after, levelId, origin)]
}

/** 선의 끝을 옮기고 거기 붙은 문·창을 맞춘다. 시키지 않은 끝은 따라 움직인 것으로 알린다. */
function moveEnds(
  scene: Scene, before: Line, after: Line, patch: { start?: Point; end?: Point }, origin: EditOrigin, isNamed: (end: End) => boolean,
): Change[] {
  return [
    ...editFields(scene, before.kind, before.id, patch, origin, (Object.keys(patch) as End[]).filter((end) => !isNamed(end))),
    ...(before.kind === 'walls' ? followOpenings(scene, before, after, origin) : []),
  ]
}

const pushLines = (scene: Scene, levelId: string): PushLine[] => linesOf(scene, levelId)
  .filter((l) => distance(l.start, l.end) > TOLERANCE)
  .map((l) => ({ ...l, thickness: l.kind === 'walls' ? getEntity(scene, 'walls', l.id).thickness : 0 }))

export interface LineRef {
  kind: LineKind
  id: string
}

function findPushLines(scene: Scene, named: readonly LineRef[]) {
  const [first] = named
  if (!first) throw new SceneError('INVALID', '밀 벽이 없습니다')
  const { levelId } = getEntity(scene, first.kind, first.id)
  const lines = pushLines(scene, levelId)
  const run = [...new Set(named.map(({ kind, id }) => {
    getEntity(scene, kind, id)
    const line = lines.find((l) => l.kind === kind && l.id === id)
    if (!line) throw new SceneError('INVALID', `${id}: 같은 층에 있고 길이가 있는 벽만 함께 밀 수 있습니다`)
    return line
  }))]
  return { levelId, lines, run }
}

/**
 * pushWalls로 named를 밀 때 함께 밀어야 하는 선들. named도 들어 있다.
 * 한 직선으로 이어진 벽은 그 사이에 가로지르는 벽이 없으면 따로 밀 수 없다. 하나만 밀면 다른 하나가 기운다.
 */
export const linesPushedTogether = (scene: Scene, named: readonly LineRef[]): LineRef[] => {
  const { lines, run } = findPushLines(scene, named)
  return straightRun(lines, run).map(({ kind, id }) => ({ kind, id }))
}

/**
 * 한 직선 위의 벽이나 경계선을 직각 방향으로 민다. delta에서 벽과 나란한 성분은 버린다.
 * moveLine과 달리 어떤 벽도 기울지 않는다. 만나는 벽은 제 선을 따라 늘거나 줄기만 하고,
 * 한 직선으로 이어진 옆 벽은 가로지르는 벽이 있으면 제자리에 남는다. 대신 다음은 거절한다(SceneError INVALID).
 * - 다른 벽에 걸리거나, 벽의 끝을 지나치거나, 남는 길이가 없는 이동
 * - 경계선만 밀어서 벽이 떨어지는 이동
 *
 * linesPushedTogether의 선을 모두 시켜야 한다. 사용자의 편집이면 빠진 선이 있을 때 거절하므로, 화면에서는 그 목록을 넘긴다.
 * origin이 사용자가 아니면 빠진 선을 onSkip(MOVES_TOGETHER)으로 알리고 아무것도 옮기지 않는다.
 * 양 끝이 모두 허용된 선은 시킨 것으로 본다.
 *
 * 거절할 때는 얼마까지 밀 수 있는지를 찾아 글에 덧붙인다. 여러 자리를 스스로 찔러 보는 쪽은 measure를 false로 주어 그 시간을 아낀다.
 */
export function pushWalls(
  scene: Scene, named: readonly LineRef[], delta: Point, origin: EditOrigin = USER, { measure = true }: { measure?: boolean } = {},
): Change[] {
  const { levelId, lines, run: asked } = findPushLines(scene, named)
  const run = straightRun(lines, asked)
  const granted = (line: PushLine, end: End) => isGranted(origin, line.kind, line.id, end)
  const missing = run.filter((l) => !asked.includes(l) && !(granted(l, 'start') && granted(l, 'end')))
  if (isUser(origin) && missing[0]) {
    throw new SceneError('INVALID', `${missing[0].id}도 함께 밀어야 합니다`)
  }
  const needs = run.flatMap((line) => (['start', 'end'] as const)
    .filter((end) => !isUser(origin) && !granted(line, end)
      && (missing.includes(line) || isUserOwned(getEntity(scene, line.kind, line.id), end)))
    .map((field) => ({ kind: line.kind, id: line.id, field })))

  const { moved } = planPush(lines, run, delta, measure)
  if (moved.size === 0) return []
  if (needs.length > 0) {
    const [{ kind, id }] = asked as [PushLine]
    origin.onSkip?.({
      action: 'move', kind, id, reason: missing.length > 0 ? 'MOVES_TOGETHER' : 'PROTECTED', needs: { overwrite: needs, remove: [] },
    })
    return []
  }
  const changes = [...moved].flatMap(([line, to]) => {
    const patch: { start?: Point; end?: Point } = {}
    for (const end of ['start', 'end'] as const) if (distance(line[end], to[end]) > 0) patch[end] = to[end]
    return moveEnds(scene, line, { ...line, ...to }, patch, origin, () => run.includes(line))
  })
  const after = applyChanges(scene, changes)
  checkSize(after, origin)
  return [...changes, ...followRooms(scene, after, levelId, origin)]
}

/**
 * 벽을 늘이거나 옆으로 옮길 때는 문·창을 고치지 않는다. 그래야 문·창을 옮기는 동시 편집과 부딪치지 않는다.
 * 다음 두 경우에만 좌표를 고친다.
 * - 벽 전체가 길이 방향으로도 움직였다: 덜 움직인 끝만큼 함께 옮긴다.
 * - 벽이 기울었는데 좌표가 중심선에서 떨어져 있다: 그대로 투영하면 위치가 튀므로 먼저 중심선 위로 옮긴다.
 */
function followOpenings(scene: Scene, before: Line, after: Line, origin: EditOrigin): Change[] {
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
    return followField(scene, 'openings', opening.id, { position }, origin)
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
function followRooms(before: Scene, after: Scene, levelId: string, origin: EditOrigin): Change[] {
  if (!Object.values(before.rooms).some((room) => room.levelId === levelId)) return []
  const oldFaces = levelOutlines(before, levelId).faces
  const newFaces = levelOutlines(after, levelId).faces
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
  const matched = new Map<FaceOutline, FaceOutline>()
  const claimed = new Set<FaceOutline>()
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
    if (anchor) changes.push(...followField(before, 'rooms', room.id, { anchor }, origin))
  }
  return changes
}

/** 벽을 나눈다. splitLine과 같다. */
export const splitWall = (scene: Scene, wallId: string, offset: number, newId?: string, origin?: EditOrigin): Change[] =>
  splitLine(scene, 'walls', wallId, offset, newId, origin)

/**
 * 벽이나 경계선을 start에서 offset만큼 떨어진 곳에서 나눈다. 앞부분이 기존 id를 유지한다.
 * origin이 사용자가 아니면 기존 선의 end가 시킨 항목이다. 새 선은 나머지 값과 그 출처를 이어받는다.
 */
export function splitLine(
  scene: Scene, kind: LineKind, id: string, offset: number, newId = createId(), origin: EditOrigin = USER,
): Change[] {
  const line = getEntity(scene, kind, id)
  const total = distance(line.start, line.end)
  const point = roundPoint({
    x: line.start.x + ((line.end.x - line.start.x) * offset) / total,
    y: line.start.y + ((line.end.y - line.start.y) * offset) / total,
  })
  if (!(offset > 0 && offset < total) || near(point, line.start) || near(point, line.end)) {
    throw new SceneError('INVALID', kind === 'walls' ? '나눌 위치가 벽 끝이거나 벽 밖입니다' : '나눌 위치가 경계선 끝이거나 경계선 밖입니다')
  }
  const granted = isGranted(origin, kind, id, 'end')
  if (!isUser(origin) && !granted && isUserOwned(line, 'end')) {
    protect(origin, 'split', kind, id, { overwrite: [{ kind, id, field: 'end' }] })
    return []
  }
  const { start: _, ...inherited } = line.provenance ?? {}
  const { provenance: __, ...rest } = line
  const provenance = isUser(origin) || granted ? inherited : { ...inherited, start: recordOf(origin) }
  const changes = putNew(scene, kind, {
    ...rest, id: newId, start: point,
    ...(Object.keys(provenance).length > 0 && { provenance }),
  })
  const withNew = applyChanges(scene, changes)
  changes.push(...editFields(withNew, kind, id, { end: point }, origin))

  const cut = distance(line.start, point)
  for (const opening of Object.values(scene.openings)) {
    const { position } = opening
    if (position.wallId !== id) continue
    // 기울어진 벽에서는 좌표 반올림만큼 어긋날 수 있다.
    const span = openingSpan(line, opening)
    if (span.offset + span.width <= cut + TOLERANCE / 2) continue
    if (span.offset < cut - TOLERANCE / 2) {
      throw new SceneError('INVALID', '문이나 창이 있는 위치에서는 벽을 나눌 수 없습니다')
    }
    const moved = { position: { ...position, wallId: newId } }
    changes.push(...(isUser(origin) ? updateEntity(withNew, 'openings', opening.id, moved)
      : followField(withNew, 'openings', opening.id, moved, origin)))
  }

  // 기울어진 벽은 나눈 점을 반올림하면서 살짝 꺾인다. 중간에 닿아 있던 벽이 떨어지면 다시 붙인다.
  const halves = [{ start: line.start, end: point }, { start: point, end: line.end }]
  for (const other of linesOf(scene, line.levelId)) {
    if (other.id === id) continue
    const patch: { start?: Point; end?: Point } = {}
    for (const end of ['start', 'end'] as const) {
      const p = other[end]
      if (distanceToSegment(p, line) > TOLERANCE) continue
      const [closest] = halves.toSorted((a, b) => distanceToSegment(p, a) - distanceToSegment(p, b))
      if (distanceToSegment(p, closest!) > TOLERANCE) patch[end] = nearestOn(p, closest!)
    }
    if (patch.start || patch.end) changes.push(...editFields(scene, other.kind, other.id, patch, origin, Object.keys(patch)))
  }
  const after = linesOf(applyChanges(scene, changes), line.levelId)
  checkJoined(linesOf(scene, line.levelId), after, origin, { [id]: [id, newId] })
  return changes
}

/** 방이 지정되지 않은 닫힌 영역마다 방을 만든다. 기존 방은 건드리지 않는다. */
export function detectRooms(scene: Scene, levelId: string, origin: EditOrigin = USER): Change[] {
  getEntity(scene, 'levels', levelId)
  checkSize(scene, origin)
  return addRooms(scene, levelId, roomOutlines(scene, levelId).unassigned, origin)
}

function addRooms(scene: Scene, levelId: string, faces: readonly FaceOutline[], origin: EditOrigin): Change[] {
  const names = new Set(Object.values(scene.rooms).map((r) => r.name))
  let number = 0
  return faces.flatMap((face) => {
    const anchor = interiorPoint(face)
    if (!anchor) return []
    do number += 1
    while (names.has(`방 ${number}`))
    return addEntity(scene, 'rooms', { levelId, name: `방 ${number}`, type: 'other', anchor }, origin)
  })
}

/**
 * 선을 그리거나 옮기는 변경에, 그 결과로 달라지는 방을 이어 붙인 목록을 돌려준다.
 * - 새로 닫힌 영역에는 방을 만든다. 전부터 방이 없던 영역은 사용자가 비워 둔 것이므로 그대로 둔다.
 * - 방의 기준점 위로 선이 지나가면 어느 쪽 방인지 알 수 없으므로, 나뉜 영역 중 넓은 쪽으로 기준점을 옮긴다.
 * 방을 합치거나 지우지는 않는다. 두 방이 한 영역이 되면 validateScene이 알려준다.
 */
export function settleRooms(
  scene: Scene, levelId: string, changes: readonly Change[], origin: EditOrigin = USER,
): Change[] {
  if (changes.length === 0) return []
  const drawn = applyChanges(scene, changes)
  checkSize(drawn, origin)
  const before = roomOutlines(scene, levelId)
  const lines = linesOf(drawn, levelId)
  const { faces, bodies } = levelOutlines(drawn, levelId)
  const onLine = (p: Point) => lines.some((line) => distanceToSegment(p, line) <= TOLERANCE)
  const rooms = Object.values(drawn.rooms).filter((room) => room.levelId === levelId)
  const covered = new Set(rooms.filter((room) => onLine(room.anchor)))
  const result: Change[] = []
  if (covered.size > 0) {
    // 방이 많아도 느려지지 않도록 영역마다 안쪽 점과 넓이를 한 번만 구한다. 이미 방이 있는 영역은 뺀다.
    const areas = new Map<FaceOutline, number>()
    const area = (face: FaceOutline) => {
      if (!areas.has(face)) areas.set(face, areaOf(face, bodies))
      return areas.get(face)!
    }
    const free = new Map(faces
      .filter((face) => !rooms.some((r) => !covered.has(r) && faceContains(face, r.anchor)))
      .flatMap((face) => {
        const anchor = interiorPoint(face)
        return anchor ? [[face, anchor] as const] : []
      }))
    for (const room of covered) {
      const old = before.regions.get(room.id)
      if (!old) continue
      const [best] = [...free]
        .filter(([, anchor]) => faceContains(old, anchor))
        .sort(([a], [b]) => area(b) - area(a))
      if (!best) continue
      const [, anchor] = best
      result.push(...followField(drawn, 'rooms', room.id, { anchor }, origin))
      if (onLine(anchor)) continue
      for (const face of [...free.keys()]) if (faceContains(face, anchor)) free.delete(face)
    }
  }
  const after = applyChanges(drawn, result)
  // 벽을 멀리 옮기면 영역이 옛 자리를 벗어나므로, 안쪽 점이 어긋나도 같은 선으로 둘러싸였으면 같은 영역으로 본다.
  const sameOutline = (a: FaceOutline, b: FaceOutline) =>
    a.outlineIds.length === b.outlineIds.length && a.outlineIds.every((id) => b.outlineIds.includes(id))
  const insides = new Map<FaceOutline, Point | null>()
  const inside = (face: FaceOutline) => {
    if (!insides.has(face)) insides.set(face, interiorPoint(face))
    return insides.get(face)!
  }
  const overlaps = (a: FaceOutline, b: FaceOutline) => {
    const [p, q] = [inside(a), inside(b)]
    return (p !== null && faceContains(b, p)) || (q !== null && faceContains(a, q))
  }
  const fresh = roomOutlines(after, levelId).unassigned
    .filter((face) => !before.unassigned.some((old) => sameOutline(old, face) || overlaps(old, face)))
  return [...changes, ...result, ...addRooms(after, levelId, fresh, origin)]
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
 * origin이 사용자가 아니면, 벽이 대신할 사용자의 경계선은 삭제가 허용되어야 한다. 남는 구간은 원래 출처를 이어받는다.
 */
export function drawLine<K extends LineKind>(
  scene: Scene, kind: K, line: NewEntity<K>, origin: EditOrigin = USER,
): Change[] {
  const checked = check(kind, { ...line, id: line.id ?? createId() })
  if (distance(checked.start, checked.end) <= TOLERANCE) throw new SceneError('INVALID', `${kind}: 길이가 0입니다`)
  const others = linesOf(scene, checked.levelId)
  const blockers = others.filter((other) => kind === 'dividers' || other.kind === 'walls')
  const pieces = uncovered(checked, blockers)
  if (pieces.length === 0) origin.onSkip?.({ action: 'draw', kind, id: checked.id, reason: 'ALREADY_DRAWN' })
  const { provenance: _, ...fields } = checked
  const input = isUser(origin) ? checked : { ...fields, ...stamp(kind, checked.id, fields, origin) }
  // 같은 편집을 다시 실행하면 같은 id가 나와야 하므로, 주어진 id가 있으면 나머지 조각의 id도 거기서 만든다.
  const pieceId = (i: number) => {
    let id = isUser(origin) || !line.id ? createId() : `${line.id}-${i + 1}`
    while (kinds.some((k) => Object.hasOwn(scene[k], id))) id += '-'
    return id
  }
  const changes = pieces.flatMap((piece, i) =>
    putNew(scene, kind, { ...input, ...piece, id: i === 0 ? checked.id : pieceId(i) }))
  if (kind === 'walls') {
    const covered = others.flatMap((divider) => {
      if (divider.kind !== 'dividers') return []
      const rest = uncovered(divider, pieces)
      const untouched = rest.length === 1 && rest[0]!.start === divider.start && rest[0]!.end === divider.end
      return untouched ? [] : [{ divider, rest }]
    })
    const needs = isUser(origin) ? []
      : covered.flatMap(({ divider }) => removalNeeds(scene, removals(scene, 'dividers', divider.id), origin))
    if (needs.length > 0) {
      protect(origin, 'draw', kind, checked.id, { remove: needs })
      return []
    }
    for (const { divider, rest } of covered) {
      const { provenance } = getEntity(scene, 'dividers', divider.id)
      changes.push(...removeEntity(scene, 'dividers', divider.id, origin))
      for (const span of rest) {
        changes.push(...putNew(scene, 'dividers', {
          id: createId(), levelId: checked.levelId, ...span, ...(!isUser(origin) && provenance && { provenance }),
        }))
      }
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
 * origin이 사용자가 아니면 허용되지 않은 사용자 벽의 끝은 잇지 않는다.
 */
export function joinOpenEnds(scene: Scene, wallId: string, origin: EditOrigin = USER): Change[] {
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
  checkSize(scene, origin)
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
      if (!isUser(origin) && isUserOwned(line, end) && !isGranted(origin, 'walls', id, end)) {
        // 허용하더라도 아래의 이유로 잇지 않을 수 있지만, 열린 끝이 많으면 하나씩 옮겨 보는 데 오래 걸려 여기서 알린다.
        protect(origin, 'join', 'walls', id, { overwrite: [{ kind: 'walls', id, field: end }] })
        continue
      }
      let joined: Change[]
      try {
        joined = moveCorner(current, levelId, p, target, undefined, origin)
      } catch (error) {
        // 잇는 것은 덤이므로, 다른 벽이 떨어지게 된다면 벽을 그리지 못하게 하지 않고 잇지 않는다.
        if (!isUser(origin) && error instanceof SceneError && error.code === 'INVALID') continue
        throw error
      }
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
