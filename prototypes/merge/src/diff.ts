import { fieldGroups, fieldNames, find, groupValue, same, valueFields } from './fields.ts'
import { kinds, type Kind, type Scene } from './sc.ts'

/**
 * diffScenes 시제품(M5-2에 넘길 모양의 초안). 요소마다 추가·삭제·이동·변경과 바뀐 필드를 낸다.
 * 이동은 종류마다 정한 위치 필드만 바뀐 경우다. 표에 없는 필드는 저절로 "변경"이 된다.
 */
export const MOVE_FIELDS: Partial<Record<Kind, readonly string[]>> = {
  walls: ['start', 'end'], dividers: ['start', 'end'], rooms: ['anchor'], openings: ['position'],
  fixtures: ['position', 'rotation'], placements: ['position', 'rotation'],
}

export interface SceneDiffEntry {
  kind: Kind
  id: string
  type: 'added' | 'removed' | 'moved' | 'changed'
  /** 바뀐 값 필드(묶음 단위로 펼침). added·removed는 빈 배열 */
  fields: string[]
  /** 값은 그대로이고 출처만 바뀐 필드 */
  provenanceOnly: string[]
}

export function diffScenes(a: Scene, b: Scene): SceneDiffEntry[] {
  const out: SceneDiffEntry[] = []
  for (const kind of kinds) {
    for (const id of new Set([...Object.keys(a[kind]), ...Object.keys(b[kind])])) {
      const [x, y] = [find(a, kind, id), find(b, kind, id)]
      if (!x || !y) { out.push({ kind, id, type: x ? 'removed' : 'added', fields: [], provenanceOnly: [] }); continue }
      if (same(x, y)) continue
      const fields: string[] = []
      const provenanceOnly: string[] = []
      for (const group of fieldGroups(kind, fieldNames(x, y))) {
        const values = valueFields(group)
        if (!same(groupValue(x, values), groupValue(y, values))) fields.push(...values)
        else if (!same(groupValue(x, group), groupValue(y, group))) provenanceOnly.push(...values)
      }
      const moves = MOVE_FIELDS[kind] ?? []
      const type = fields.length > 0 && fields.every((f) => moves.includes(f)) ? 'moved' : 'changed'
      out.push({ kind, id, type, fields, provenanceOnly })
    }
  }
  return out
}

