import { isUserOwned } from './changes.ts'
import type { EntityOf, Kind } from './schema.ts'

/** 사용자가 만들었거나 한 필드라도 고친 요소인지 */
export const isUserTouched = (entity: EntityOf<Kind>): boolean =>
  [...Object.keys(entity), ...Object.keys(entity.provenance ?? {})]
    .some((field) => field !== 'id' && field !== 'provenance' && isUserOwned(entity, field))

type Fields = Record<string, unknown>

/** 필드 순서와 관계없이 비교한다. 저장소나 네트워크를 거치면 순서가 달라질 수 있다. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const [p, q] = [a as Fields, b as Fields]
  const keys = Object.keys(p)
  return keys.length === Object.keys(q).length && keys.every((k) => Object.hasOwn(q, k) && sameValue(p[k], q[k]))
}
