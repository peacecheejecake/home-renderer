import { findEntity, type EntityOf, type Kind, type Placement, type Scene } from './schema.ts'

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

/**
 * 한 번 넣으면 바뀌지 않는 종류. 편집 명령은 같은 id에 다른 내용을 넣거나, 고치거나, 쓰이는 것을 지우는 것을 거절한다.
 * applyChanges는 거절하지 않고 정해진 결과만 낸다(applyChanges 참고). 동시 편집에서 어느 순서로 도착해도 같은 결과가 나오게 하기 위해서다.
 */
export const IMMUTABLE_KINDS = ['furnitureVersions'] as const satisfies readonly Kind[]
export type ImmutableKind = (typeof IMMUTABLE_KINDS)[number]
export const isImmutableKind = (kind: Kind): kind is ImmutableKind => (IMMUTABLE_KINDS as readonly Kind[]).includes(kind)

/** 가구 배치가 이 사본을 쓰는지 */
const versionInUse = (scene: Scene, id: string) => Object.values(scene.placements)
  .some((p) => p.item.type === 'furniture' && p.item.variantVersionId === id)

type Table = Record<string, EntityOf<Kind>>
type Fields = Record<string, unknown>

const PROVENANCE = 'provenance.'

const own = (fields: Fields | undefined, name: string) =>
  fields && Object.hasOwn(fields, name) ? fields[name] : undefined

/** 필드 값을 읽는다. `provenance.width` 꼴이면 그 필드의 출처 기록이다. */
export function readField(entity: object, field: string): unknown {
  const fields = entity as Fields
  if (!field.startsWith(PROVENANCE)) return own(fields, field)
  return own(fields.provenance as Fields | undefined, field.slice(PROVENANCE.length))
}

/** 사용자가 정했거나 일부러 비운 필드인지 */
export function isUserOwned(entity: EntityOf<Kind>, field: string): boolean {
  const recorded = readField(entity, PROVENANCE + field) as { source: string } | undefined
  return recorded ? recorded.source === 'user' : readField(entity, field) !== undefined
}

/**
 * 함께 적용하거나 함께 건너뛸 필드. 가구 배치의 크기는 사본이 정하므로 가구(item)만 바뀌고 크기가 남거나
 * 그 반대가 되면 사본과 크기가 어긋난다.
 */
export const FIELD_GROUPS: Partial<Record<Kind, readonly (readonly string[])[]>> = {
  placements: [['item', 'size']],
}

/** field와 함께 판정할 필드들. 묶음이 없으면 field 하나다. */
export const fieldGroup = (kind: Kind, field: string): readonly string[] =>
  FIELD_GROUPS[kind]?.find((group) => group.includes(field)) ?? [field]

/**
 * patch에서 지금 이 요소에 실제로 적용할 필드만 남긴다. 값과 그 출처는 함께 남거나 빠진다.
 * origin이 있는 patch는 사용자가 정했거나 일부러 비운 필드를 뺀다. origin이 없으면 그대로다.
 */
export function effectivePatch(
  entity: EntityOf<Kind>, change: Extract<Change, { type: 'patch' }>,
): { set: Record<string, unknown>; unset: string[] } {
  const { set, unset, origin } = change
  if (!origin) return { set, unset }
  const bare = (field: string) => (field.startsWith(PROVENANCE) ? field.slice(PROVENANCE.length) : field)
  const named = new Set([...Object.keys(set), ...unset].map(bare))
  // 묶인 필드 중 이 patch가 바꾸는 것이 하나라도 사용자 값이면 묶음 전체를 건너뛴다.
  const allowed = (field: string) => fieldGroup(change.kind, bare(field))
    .every((f) => !named.has(f) || !isUserOwned(entity, f))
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
 * 바뀌지 않는 종류(IMMUTABLE_KINDS)는 예외를 던지지 않고 다음처럼 한다: 이미 있는 id의 put은 있던 것을 그대로 두고,
 * patch는 무시하며, 가구 배치가 쓰는 사본의 remove도 무시한다. 그래서 사본이 없는 가구 배치는 이 함수로 생기지 않는다.
 */
export function applyChanges(scene: Scene, changes: readonly Change[]): Scene {
  const draft = draftScene(scene)
  for (const change of changes) draft.apply(change)
  return draft.scene
}

/**
 * 변경을 하나씩 이어서 적용하는 작업본. 결과는 applyChanges와 같다.
 * applyChanges를 변경마다 부르면 그때마다 표를 통째로 복사하므로, 변경마다 중간 장면을 봐야 하는 검사(checkBatch)가 쓴다.
 * 원본 장면은 바꾸지 않는다. 표는 종류마다 처음 바꿀 때 한 번만 복사한다.
 */
export interface SceneDraft {
  /** 지금까지 적용한 장면. 다음 apply가 이 객체의 표를 바꾸므로, 남겨 둘 장면은 applyChanges로 만든다. */
  readonly scene: Scene
  apply(change: Change): void
}

export function draftScene(scene: Scene): SceneDraft {
  const next = { ...scene }
  const copied = new Set<Kind>()
  const apply = (change: Change) => {
    const { kind } = change
    if (!copied.has(kind)) {
      Object.assign(next, { [kind]: { ...next[kind] } })
      copied.add(kind)
    }
    const table = next[kind] as Table
    if (isImmutableKind(kind)) {
      const id = change.type === 'put' ? change.entity.id : change.id
      if (change.type === 'put' && !Object.hasOwn(table, id)) table[id] = change.entity
      else if (change.type === 'remove' && !versionInUse(next, id)) delete table[id]
      return
    }
    if (change.type === 'put') table[change.entity.id] = change.entity
    else if (change.type === 'remove') delete table[change.id]
    else {
      const current = findEntity(next, kind, change.id)
      if (!current) return
      const { set, unset } = effectivePatch(current, change)
      table[change.id] = patchEntity(current, set, unset) as EntityOf<Kind>
    }
  }
  return { scene: next, apply }
}

/**
 * scene에 changes를 적용한 결과를 되돌리는 변경 목록을 만든다.
 * 그 사이 다른 사람이 같은 필드를 고쳤다면 그 값까지 되돌리므로,
 * 공동 편집의 실행 취소(FP-8)는 이 함수가 아니라 collab이 맡는다.
 */
export function invertChanges(scene: Scene, changes: readonly Change[]): Change[] {
  const inverse: Change[] = []
  let current = scene
  /** 가구 배치를 되살리는 역변경 앞에 그 사본의 put을 넣는다. 그사이 정리 함수가 사본을 지웠을 수 있다. */
  const restoreVersion = (item: unknown) => {
    const ref = item as Placement['item'] | undefined
    if (ref?.type !== 'furniture') return
    const version = findEntity(current, 'furnitureVersions', ref.variantVersionId)
    if (version) inverse.unshift({ type: 'put', kind: 'furnitureVersions', entity: version })
  }
  for (const change of changes) {
    const { kind } = change
    const id = change.type === 'put' ? change.entity.id : change.id
    const before = findEntity(current, kind, id)
    if (isImmutableKind(kind)) {
      // 사본을 넣은 것은 되돌리지 않는다. 쓰지 않게 된 사본은 정리 함수(pruneFurnitureVersions)만 지운다.
      // 실제로 지워진 사본만 되살린다. 무시된 patch와 remove는 되돌릴 것이 없다.
      const after = applyChanges(current, [change])
      if (change.type === 'remove' && before && !findEntity(after, kind, id)) inverse.unshift({ type: 'put', kind, entity: before })
      current = after
      continue
    }
    if (change.type === 'patch') {
      if (before) {
        const applied = effectivePatch(before, change)
        const set: Fields = {}
        const unset: string[] = []
        for (const field of [...Object.keys(applied.set), ...applied.unset]) {
          const old = readField(before, field)
          if (old === undefined) unset.push(field)
          else set[field] = old
        }
        if (Object.keys(set).length + unset.length > 0) {
          inverse.unshift({ type: 'patch', kind, id, set, unset })
          if (kind === 'placements' && Object.hasOwn(set, 'item')) restoreVersion(set.item)
        }
      }
    } else if (before) {
      inverse.unshift({ type: 'put', kind, entity: before })
      if (kind === 'placements') restoreVersion((before as Placement).item)
    }
    else if (change.type === 'put') inverse.unshift({ type: 'remove', kind, id })
    current = applyChanges(current, [change])
  }
  return inverse
}
