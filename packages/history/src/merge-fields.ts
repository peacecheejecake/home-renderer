import {
  findEntity, readField, type EntityOf, type Kind, type Scene,
} from '@home-renderer/scene-core'

/** 병합 계산이 함께 쓰는 요소 단위 도구. 필드 묶음과 비교 규칙은 scene-core(diff.ts)를 따른다. */

export type Entity = EntityOf<Kind>
type Fields = Record<string, unknown>

export const PROVENANCE = 'provenance.'
export const LINE_KINDS: readonly Kind[] = ['walls', 'dividers']
export const isLineKind = (kind: Kind) => LINE_KINDS.includes(kind)

/** 부모가 자식보다 먼저 오는 순서. 가구 사본은 합집합으로 따로 합치므로 넣지 않는다. */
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
  if (kind === 'openings') return { kind: 'walls', id: (entity as EntityOf<'openings'>).position.wallId }
  if (kind === 'photos') return { kind: 'rooms', id: (entity as EntityOf<'photos'>).roomId }
  const levelId = (entity as Fields).levelId
  if (typeof levelId === 'string' && kind !== 'levels') return { kind: 'levels', id: levelId }
  return null
}

export const entityKey = (kind: Kind, id: string) => `${kind}:${id}`

export const find = (scene: Scene, kind: Kind, id: string): Entity | undefined => findEntity(scene, kind, id)

/** 값 필드만(출처 제외) */
export const valueFields = (group: readonly string[]) => group.filter((f) => !f.startsWith(PROVENANCE))

/** 출처의 우선순위. 기록이 없으면 값이 있을 때만 사용자 값이다(isUserOwned와 같다, 원칙 3). */
function provenanceRank(entity: Entity, field: string): number {
  const record = readField(entity, PROVENANCE + field) as { source: string; confidence?: number } | undefined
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
