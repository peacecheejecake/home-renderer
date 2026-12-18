import { isImmutableKind, type Change } from '@home-renderer/scene-core'
import type { Confirm, Conflict } from './protocol.ts'
import { touchedKeys } from './undo.ts'

/**
 * 확정한 묶음(changes)과 같은 요소를, 보낸 사람이 보기 전(baseSeq 뒤)에 다른 클라이언트가 확정했으면 그 겹침.
 * 벽 나누기와 삭제·속성 변경, 같은 벽을 동시에 고친 경우처럼 오류로 드러나지 않는 결과를 양쪽에 알리기 위해서다.
 * 가구 사본은 여럿이 같은 것을 넣어도 문제가 없으므로 빼고, 요소마다 가장 최근의 상대 하나만 남긴다.
 * others는 seq 순서이고, 확정한 묶음보다 앞선 것만 넘긴다.
 */
export function findConflicts(
  changes: readonly Change[], clientId: string, others: readonly Pick<Confirm, 'seq' | 'clientId' | 'changes'>[],
): Conflict[] {
  const mine = new Set(touchedKeys(changes).filter((k) => !isImmutableKind(k.kind)).map((k) => `${k.kind} ${k.id}`))
  const found = new Map<string, Conflict>()
  for (const other of others) {
    if (other.clientId === clientId) continue
    for (const { kind, id } of touchedKeys(other.changes)) {
      const key = `${kind} ${id}`
      if (mine.has(key)) found.set(key, { kind, id, otherClientId: other.clientId, otherSeq: other.seq })
    }
  }
  return [...found.values()]
}
