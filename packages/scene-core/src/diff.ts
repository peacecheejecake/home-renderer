import { fieldGroup, readField, type Change } from './changes.ts'
import { findEntity, type EntityOf, type Kind, type Scene } from './schema.ts'

/**
 * 두 장면의 차이(VC-5)와, 한 장면을 다른 장면으로 바꾸는 변경 목록.
 * 비교 화면과 병합(history), 제안 모델(suggestions.ts)이 같은 비교 규칙을 쓰게 여기 모은다.
 */

type Fields = Record<string, unknown>
type Entity = EntityOf<Kind>

const PROVENANCE = 'provenance.'

/**
 * 두 값이 같은지. 필드 순서와 값이 undefined인 필드는 보지 않는다(history의 sameScene과 같은 규칙).
 * values.ts의 sameValue는 undefined 필드도 키로 세므로, 저장소나 JSON을 거친 장면과 비교하면 다르게 나온다.
 */
export function sameEntity(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const [p, q] = [a as Fields, b as Fields]
  const keys = (o: Fields) => Object.keys(o).filter((k) => o[k] !== undefined)
  const pk = keys(p)
  return pk.length === keys(q).length && pk.every((k) => Object.hasOwn(q, k) && sameEntity(p[k], q[k]))
}

/** 위에서 아래로: 부모가 자식보다 먼저 온다. 가구 사본은 배치보다 먼저 있어야 하므로 맨 앞이다. */
export const KINDS_TOP_DOWN: readonly Kind[] = [
  'furnitureVersions', 'levels', 'walls', 'dividers', 'rooms', 'fixtures', 'placements', 'openings', 'photos',
]

/**
 * 요소들의 필드 이름(값 필드와 출처가 적힌 필드). id와 provenance 자체는 뺀다. 이름순이다.
 * 값이 undefined인 필드는 없는 것으로 본다.
 */
export function fieldNames(...entities: (Entity | undefined)[]): string[] {
  const names = new Set<string>()
  for (const e of entities) {
    if (!e) continue
    for (const [k, v] of Object.entries(e)) if (k !== 'id' && k !== 'provenance' && v !== undefined) names.add(k)
    for (const [k, v] of Object.entries(e.provenance ?? {})) if (v !== undefined) names.add(k)
  }
  return [...names].sort()
}

/**
 * 함께 판정할 필드 묶음. FIELD_GROUPS(배치의 item과 size)와, 필드마다 그 출처(`provenance.<필드>`)가 한 묶음이다.
 * 묶음 안은 값 필드를 이름순으로, 그 뒤에 같은 순서로 출처를 둔다. 어느 장면에서 만들어도 같은 묶음이 같은 모양이 되게 하기 위해서다.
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

/** 묶음의 값. 요소가 없으면 undefined다. */
export function groupValue(entity: Entity | undefined, group: readonly string[]): unknown[] | undefined {
  return entity && group.map((f) => readField(entity, f))
}

const valueFields = (group: readonly string[]) => group.filter((f) => !f.startsWith(PROVENANCE))

/**
 * 종류마다 '이동'으로 볼 위치 필드. 이 필드만 바뀌면 이동, 하나라도 다른 필드가 바뀌면 변경이다.
 * 표에 없는 필드(스키마에 새로 더한 필드 포함)는 저절로 변경이 된다.
 */
export const MOVE_FIELDS: Partial<Record<Kind, readonly string[]>> = {
  walls: ['start', 'end'], dividers: ['start', 'end'], rooms: ['anchor'], openings: ['position'],
  fixtures: ['position', 'rotation'], placements: ['position', 'rotation'],
}

export interface SceneDiffEntry {
  kind: Kind
  id: string
  type: 'added' | 'removed' | 'moved' | 'changed'
  /** 값이 바뀐 필드(묶음 단위로 펼쳐 이름순). added·removed, 출처만 바뀐 경우는 빈 배열 */
  fields: string[]
  /** 값은 그대로이고 출처만 바뀐 필드. 이것만 있으면 type은 changed다. */
  provenanceOnly: string[]
}

/**
 * a에서 b로 무엇이 달라졌는지 요소마다 낸다. 같은 요소는 내지 않는다.
 * 순서는 KINDS_TOP_DOWN, 그 안에서 id 순이다. 가구 사본도 들어 있으며 화면이 거른다.
 */
export function diffScenes(a: Scene, b: Scene): SceneDiffEntry[] {
  const out: SceneDiffEntry[] = []
  for (const kind of KINDS_TOP_DOWN) {
    const ids = [...new Set([...Object.keys(a[kind]), ...Object.keys(b[kind])])].sort()
    for (const id of ids) {
      const [x, y] = [findEntity(a, kind, id), findEntity(b, kind, id)]
      if (!x || !y) {
        out.push({ kind, id, type: x ? 'removed' : 'added', fields: [], provenanceOnly: [] })
        continue
      }
      if (x === y || sameEntity(x, y)) continue
      const fields: string[] = []
      const provenanceOnly: string[] = []
      for (const group of fieldGroups(kind, fieldNames(x, y))) {
        const values = valueFields(group)
        if (!sameEntity(groupValue(x, values), groupValue(y, values))) fields.push(...values)
        else if (!sameEntity(groupValue(x, group), groupValue(y, group))) provenanceOnly.push(...values)
      }
      const moves = MOVE_FIELDS[kind] ?? []
      const type = fields.length > 0 && fields.every((f) => moves.includes(f)) ? 'moved' : 'changed'
      out.push({ kind, id, type, fields: fields.sort(), provenanceOnly: provenanceOnly.sort() })
    }
  }
  return out
}

/**
 * from을 to로 바꾸는 변경 목록. checkBatch(from, …)를 통과하고, 적용하면 to와 같은 장면(sameEntity)이 된다.
 * 서버가 병합 결과를 묶음 하나로 확정하거나(M5-6) 제안 수락 결과를 보낼 때 쓴다.
 *
 * 순서: 가구 사본 put → 위에서 아래로 put → patch → 아래에서 위로 remove → 가구 사본 remove.
 * patch를 remove보다 먼저 두어, 지울 벽에서 다른 벽으로 옮겨 간 문이 벽의 딸린 삭제로 함께 지워지지 않게 한다.
 * 가구 사본은 바뀌지 않으므로(IMMUTABLE_KINDS) patch를 내지 않는다.
 */
export function changesBetween(from: Scene, to: Scene): Change[] {
  const puts: Change[] = []
  const patches: Change[] = []
  const removes: Change[] = []
  for (const kind of KINDS_TOP_DOWN) {
    for (const [id, next] of Object.entries(to[kind]) as [string, Entity][]) {
      const prev = findEntity(from, kind, id)
      if (!prev) {
        puts.push({ type: 'put', kind, entity: next })
        continue
      }
      if (kind === 'furnitureVersions' || prev === next || sameEntity(prev, next)) continue
      const set: Record<string, unknown> = {}
      const unset: string[] = []
      for (const name of fieldNames(prev, next)) {
        for (const f of [name, PROVENANCE + name]) {
          const [p, n] = [readField(prev, f), readField(next, f)]
          if (sameEntity(p, n)) continue
          if (n === undefined) unset.push(f)
          else set[f] = n
        }
      }
      patches.push({ type: 'patch', kind, id, set, unset })
    }
  }
  // 아래에서 위로 지운다. 가구 사본은 배치를 다 지운 뒤라야 쓰이지 않는다.
  for (const kind of [...KINDS_TOP_DOWN.slice(1)].reverse().concat('furnitureVersions')) {
    for (const id of Object.keys(from[kind]).sort()) {
      if (!findEntity(to, kind, id)) removes.push({ type: 'remove', kind, id })
    }
  }
  return [...puts, ...patches, ...removes]
}

