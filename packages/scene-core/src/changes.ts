import type { EntityOf, Kind, Scene } from './schema.ts'

/** 장면 변경의 최소 단위. JSON으로 그대로 전송할 수 있다. */
export type Change =
  | { type: 'put'; kind: Kind; entity: EntityOf<Kind> }
  | { type: 'patch'; kind: Kind; id: string; set: Record<string, unknown>; unset: string[] }
  | { type: 'remove'; kind: Kind; id: string }

type Table = Record<string, EntityOf<Kind>>

/**
 * 변경을 적용한 새 장면을 돌려준다. 원본은 바꾸지 않는다.
 * 이미 삭제된 요소에 대한 patch는 무시한다(삭제 우선).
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
      const current = table[change.id]
      if (!current) continue
      const patched: Record<string, unknown> = { ...current, ...change.set }
      for (const field of change.unset) delete patched[field]
      table[change.id] = patched as EntityOf<Kind>
    }
  }
  return next
}

/** scene에 changes를 적용한 결과를 되돌리는 변경 목록을 만든다. */
export function invertChanges(scene: Scene, changes: readonly Change[]): Change[] {
  const inverse: Change[] = []
  let current = scene
  for (const change of changes) {
    const { kind } = change
    const id = change.type === 'put' ? change.entity.id : change.id
    const before = (current[kind] as Table)[id]
    if (change.type === 'patch') {
      if (before) {
        const old = before as Record<string, unknown>
        const set: Record<string, unknown> = {}
        const unset: string[] = []
        for (const field of [...Object.keys(change.set), ...change.unset]) {
          if (old[field] === undefined) unset.push(field)
          else set[field] = old[field]
        }
        inverse.unshift({ type: 'patch', kind, id, set, unset })
      }
    } else if (before) inverse.unshift({ type: 'put', kind, entity: before })
    else if (change.type === 'put') inverse.unshift({ type: 'remove', kind, id })
    current = applyChanges(current, [change])
  }
  return inverse
}
