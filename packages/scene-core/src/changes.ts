import { findEntity, type EntityOf, type Kind, type Scene } from './schema.ts'

/**
 * 장면 변경의 최소 단위. JSON으로 그대로 전송할 수 있다.
 * patch의 필드 이름이 `provenance.width` 꼴이면 그 필드의 출처만 바꾼다.
 * 서로 다른 필드를 동시에 고쳐도 상대의 출처 기록을 덮어쓰지 않게 하기 위해서다.
 *
 * origin은 AI나 도면 인식이 만든 patch에만 있다. 이런 patch는 적용하는 시점에
 * 사용자가 정했거나 일부러 비운 필드를 건너뛴다. 되돌리기는 사용자의 동작이므로 origin이 없다.
 */
export type Change =
  | { type: 'put'; kind: Kind; entity: EntityOf<Kind> }
  | {
      type: 'patch'; kind: Kind; id: string; set: Record<string, unknown>; unset: string[]
      origin?: 'document' | 'ai'
    }
  | { type: 'remove'; kind: Kind; id: string }

type Table = Record<string, EntityOf<Kind>>
type Fields = Record<string, unknown>

const PROVENANCE = 'provenance.'

const own = (fields: Fields | undefined, name: string) =>
  fields && Object.hasOwn(fields, name) ? fields[name] : undefined

function readField(entity: Fields, field: string): unknown {
  if (!field.startsWith(PROVENANCE)) return own(entity, field)
  return own(entity.provenance as Fields | undefined, field.slice(PROVENANCE.length))
}

/** 사용자가 정했거나 일부러 비운 필드인지 */
export function isUserOwned(entity: EntityOf<Kind>, field: string): boolean {
  const recorded = readField(entity, PROVENANCE + field) as { source: string } | undefined
  return recorded ? recorded.source === 'user' : readField(entity, field) !== undefined
}

/** patch에서 지금 이 요소에 실제로 적용할 필드만 남긴다. 값과 그 출처는 함께 남거나 빠진다. */
function effective(entity: EntityOf<Kind>, change: Extract<Change, { type: 'patch' }>) {
  const { set, unset, origin } = change
  if (!origin) return { set, unset }
  const allowed = (field: string) =>
    !isUserOwned(entity, field.startsWith(PROVENANCE) ? field.slice(PROVENANCE.length) : field)
  return {
    set: Object.fromEntries(Object.entries(set).filter(([field]) => allowed(field))),
    unset: unset.filter(allowed),
  }
}

function patchEntity(entity: Fields, set: Fields, unset: readonly string[]): Fields {
  const next = { ...entity }
  const provenance: Fields = { ...(entity.provenance as Fields | undefined) }
  const write = (field: string, value: unknown) => {
    const isProvenance = field.startsWith(PROVENANCE)
    const target = isProvenance ? provenance : next
    const name = isProvenance ? field.slice(PROVENANCE.length) : field
    if (value === undefined) delete target[name]
    else target[name] = value
  }
  for (const [field, value] of Object.entries(set)) write(field, value)
  for (const field of unset) write(field, undefined)
  if (Object.keys(provenance).length > 0) next.provenance = provenance
  else delete next.provenance
  return next
}

/**
 * 변경을 적용한 새 장면을 돌려준다. 원본은 바꾸지 않는다.
 * 이미 삭제된 요소에 대한 patch는 무시한다(삭제 우선).
 * 그래서 put보다 patch가 먼저 오면 patch를 잃는다. 순서 보장은 collab의 책임이다.
 */
export function applyChanges(scene: Scene, changes: readonly Change[]): Scene {
  const next = { ...scene }
  const copied = new Set<Kind>()
  for (const change of changes) {
    const { kind } = change
    if (!copied.has(kind)) {
      Object.assign(next, { [kind]: { ...next[kind] } })
      copied.add(kind)
    }
    const table = next[kind] as Table
    if (change.type === 'put') table[change.entity.id] = change.entity
    else if (change.type === 'remove') delete table[change.id]
    else {
      const current = findEntity(next, kind, change.id)
      if (!current) continue
      const { set, unset } = effective(current, change)
      table[change.id] = patchEntity(current, set, unset) as EntityOf<Kind>
    }
  }
  return next
}

/**
 * scene에 changes를 적용한 결과를 되돌리는 변경 목록을 만든다.
 * 그 사이 다른 사람이 같은 필드를 고쳤다면 그 값까지 되돌리므로,
 * 공동 편집의 실행 취소(FP-8)는 이 함수가 아니라 collab이 맡는다.
 */
export function invertChanges(scene: Scene, changes: readonly Change[]): Change[] {
  const inverse: Change[] = []
  let current = scene
  for (const change of changes) {
    const { kind } = change
    const id = change.type === 'put' ? change.entity.id : change.id
    const before = findEntity(current, kind, id)
    if (change.type === 'patch') {
      if (before) {
        const applied = effective(before, change)
        const set: Fields = {}
        const unset: string[] = []
        for (const field of [...Object.keys(applied.set), ...applied.unset]) {
          const old = readField(before, field)
          if (old === undefined) unset.push(field)
          else set[field] = old
        }
        if (Object.keys(set).length + unset.length > 0) inverse.unshift({ type: 'patch', kind, id, set, unset })
      }
    } else if (before) inverse.unshift({ type: 'put', kind, entity: before })
    else if (change.type === 'put') inverse.unshift({ type: 'remove', kind, id })
    current = applyChanges(current, [change])
  }
  return inverse
}
