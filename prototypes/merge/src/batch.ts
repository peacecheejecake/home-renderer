import { TOP_DOWN, PROVENANCE, fieldNames, find, same, type Entity } from './fields.ts'
import { readField, type Change, type Kind, type Scene } from './sc.ts'

/**
 * from을 to로 바꾸는 변경 목록. 서버가 병합 결과를 방의 묶음 하나로 확정할 때(계획 2.4) 보낼 모양이다.
 * 순서: 가구 사본 put → 위에서 아래로 put → patch → 아래에서 위로 remove.
 * patch를 remove보다 먼저 두어, 지울 벽에서 다른 벽으로 옮겨 간 문이 벽과 함께 지워지지 않게 한다.
 */
export function changesBetween(from: Scene, to: Scene): Change[] {
  const puts: Change[] = []
  const patches: Change[] = []
  const removes: Change[] = []
  for (const kind of ['furnitureVersions', ...TOP_DOWN] as Kind[]) {
    for (const [id, next] of Object.entries(to[kind]) as [string, Entity][]) {
      const prev = find(from, kind, id)
      if (!prev) { puts.push({ type: 'put', kind, entity: next }); continue }
      if (kind === 'furnitureVersions' || same(prev, next)) continue
      const set: Record<string, unknown> = {}
      const unset: string[] = []
      for (const name of fieldNames(prev, next)) {
        for (const f of [name, PROVENANCE + name]) {
          const [a, b] = [readField(prev, f), readField(next, f)]
          if (same(a, b)) continue
          if (b === undefined) unset.push(f)
          else set[f] = b
        }
      }
      patches.push({ type: 'patch', kind, id, set, unset })
    }
  }
  for (const kind of [...TOP_DOWN].reverse()) {
    for (const id of Object.keys(from[kind])) if (!find(to, kind, id)) removes.push({ type: 'remove', kind, id })
  }
  for (const id of Object.keys(from.furnitureVersions)) {
    if (!find(to, 'furnitureVersions', id)) removes.push({ type: 'remove', kind: 'furnitureVersions', id })
  }
  return [...puts, ...patches, ...removes]
}
