import { fieldGroup, findEntity, readField, type EntityOf, type Kind, type Scene } from './sc.ts'

export type Entity = EntityOf<Kind>
type Fields = Record<string, unknown>

/**
 * 두 값이 같은지. 필드 순서와 값이 undefined인 필드는 보지 않는다(history의 sameScene과 같은 규칙).
 * scene-core의 sameValue는 undefined 필드도 키로 세므로 저장소를 거친 장면과 비교하면 다르게 나온다.
 */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const [p, q] = [a as Fields, b as Fields]
  const keys = (o: Fields) => Object.keys(o).filter((k) => o[k] !== undefined)
  const pk = keys(p)
  return pk.length === keys(q).length && pk.every((k) => Object.hasOwn(q, k) && same(p[k], q[k]))
}

export const PROVENANCE = 'provenance.'
export const LINE_KINDS = ['walls', 'dividers'] as const
export type LineKind = (typeof LINE_KINDS)[number]
export const isLineKind = (kind: Kind): kind is LineKind => (LINE_KINDS as readonly Kind[]).includes(kind)

/** 위에서 아래로: 부모가 자식보다 먼저 온다. */
export const TOP_DOWN: readonly Kind[] = [
  'levels', 'walls', 'dividers', 'rooms', 'fixtures', 'placements', 'openings', 'photos',
]

/** 요소가 가리키는 부모의 필드. 가구 사본은 합집합으로 합치므로 넣지 않는다. */
export const REFERENCE_FIELD: Partial<Record<Kind, string>> = {
  walls: 'levelId', dividers: 'levelId', rooms: 'levelId', fixtures: 'levelId', placements: 'levelId',
  openings: 'position', photos: 'roomId',
}

/** 요소가 가리키는 부모 */
export function parentOf(kind: Kind, entity: Entity): { kind: Kind; id: string } | null {
  const e = entity as Fields
  if (kind === 'openings') return { kind: 'walls', id: (entity as EntityOf<'openings'>).position.wallId }
  if (kind === 'photos') return { kind: 'rooms', id: (entity as EntityOf<'photos'>).roomId }
  if (typeof e.levelId === 'string' && kind !== 'levels') return { kind: 'levels', id: e.levelId }
  return null
}

export const entityKey = (kind: Kind, id: string) => `${kind}:${id}`

export function find(scene: Scene, kind: Kind, id: string): Entity | undefined {
  return findEntity(scene, kind, id)
}

/** 요소의 필드 이름(값 필드와 출처가 적힌 필드). id와 provenance 자체는 뺀다. */
export function fieldNames(...entities: (Entity | undefined)[]): string[] {
  const names = new Set<string>()
  for (const e of entities) {
    if (!e) continue
    for (const [k, v] of Object.entries(e)) if (k !== 'id' && k !== 'provenance' && v !== undefined) names.add(k)
    for (const k of Object.keys(e.provenance ?? {})) names.add(k)
  }
  return [...names].sort()
}

/**
 * 함께 판정할 필드 묶음. FIELD_GROUPS(배치의 item과 size)와, 필드마다 그 출처(`provenance.<필드>`)가 한 묶음이다.
 * 이름순으로 정렬해 어느 장면에서 만들어도 같은 묶음이 같은 키를 갖게 한다.
 */
export function fieldGroups(kind: Kind, names: readonly string[]): string[][] {
  const seen = new Set<string>()
  const groups: string[][] = []
  for (const name of names) {
    if (seen.has(name)) continue
    const group = [...fieldGroup(kind, name)].sort()
    for (const f of group) seen.add(f)
    groups.push([...group, ...group.map((f) => PROVENANCE + f)])
  }
  return groups
}

/** 묶음의 값. 없는 요소는 undefined다. */
export function groupValue(entity: Entity | undefined, group: readonly string[]): unknown[] | undefined {
  return entity && group.map((f) => readField(entity, f))
}

/** 값 필드만(출처 제외) */
export const valueFields = (group: readonly string[]) => group.filter((f) => !f.startsWith(PROVENANCE))

/** 출처의 우선순위. 기록이 없거나 user면 사용자 값이다(원칙 3). */
function provenanceRank(entity: Entity, field: string): number {
  const record = readField(entity, PROVENANCE + field) as { source: string; confidence?: number } | undefined
  // isUserOwned와 같다: 기록이 없으면 값이 있을 때만 사용자 값이다.
  if (!record) return readField(entity, field) === undefined ? 0 : 3
  if (record.source === 'user') return 3
  return record.source === 'document' ? 2 : 1 + (record.confidence ?? 0) / 2
}

/**
 * 값이 같고 출처만 다를 때 남길 쪽. 사용자 값 > 도면 > AI(신뢰도 높은 쪽).
 * 순위가 같으면 출처 기록의 글자 순서로 정한다. 받는 쪽과 보내는 쪽을 바꿔도 같은 결과가 나오게 하기 위해서다.
 */
export function preferredProvenance(ours: Entity, theirs: Entity, group: readonly string[]): 'O' | 'T' {
  const score = (e: Entity) => valueFields(group).map((f) => provenanceRank(e, f))
  const [o, t] = [score(ours), score(theirs)]
  for (let i = 0; i < o.length; i++) if (o[i]! !== t[i]!) return o[i]! > t[i]! ? 'O' : 'T'
  const text = (e: Entity) => JSON.stringify(group.map((f) => readField(e, f) ?? null))
  return text(ours) <= text(theirs) ? 'O' : 'T'
}

/** 묶음 값으로 요소를 다시 만든다. picks는 묶음마다 값을 가져올 요소다. */
export function buildEntity(id: string, picks: readonly { group: readonly string[]; from: Entity | undefined }[]): Entity {
  const out: Fields = { id }
  const provenance: Fields = {}
  for (const { group, from } of picks) {
    if (!from) continue
    for (const f of group) {
      const v = readField(from, f)
      if (v === undefined) continue
      if (f.startsWith(PROVENANCE)) provenance[f.slice(PROVENANCE.length)] = v
      else out[f] = v
    }
  }
  if (Object.keys(provenance).length > 0) out.provenance = provenance
  return out as unknown as Entity
}
