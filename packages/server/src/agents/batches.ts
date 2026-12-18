import { touchedKeys, undoStep, type Confirm } from '@home-renderer/collab'
import { applyChanges, checkBatch, findEntity, readField, sameValue, type Actor, type Kind, type Note, type Scene } from '@home-renderer/scene-core'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { Room } from '../rooms/room.ts'

/** 에이전트 묶음 하나(agent_batches의 행) */
export interface AgentBatchRecord {
  spaceId: string
  branchId: string
  batchId: string
  seq: number
  epoch: number
  /** 토큰 주인 */
  userId: string
  agent: string
  at: number
  confirm: Confirm
  /** 묶음 전에 건드린 요소(collab의 pickEntities) */
  before: Scene
  undoneAt: number | null
  undoneBy: string | null
}

/** 앱에 보일 바뀐 필드 하나. 이전 값과 새 값은 장면에 저장된 값 그대로다. */
export interface FieldChange { field: string; before: unknown; after: unknown }

/** 앱에 보일 바뀐 요소 하나(M3-16 기준 6) */
export interface BatchItem {
  kind: Kind
  id: string
  /** 요소에 이름이 있으면 그 이름(묶음 뒤, 지운 것은 묶음 전). 사람이나 에이전트가 적은 글이다. */
  name: string | null
  change: 'added' | 'removed' | 'changed'
  /** changed일 때 바뀐 필드. 출처(provenance.*)도 들어 있다. */
  fields: FieldChange[]
}

/** 앱에 보일 에이전트 묶음 */
export interface AgentBatchView {
  batchId: string
  seq: number
  userId: string
  agent: string
  label: string
  at: number
  items: BatchItem[]
  undoneAt: number | null
  /** 지금 묶음째 되돌릴 수 있는지. 되돌렸거나 작업본이 통째로 바뀐(되돌리기, 세대가 다름) 묶음은 false */
  undoable: boolean
}

interface Row {
  space_id: string
  branch_id: string
  batch_id: string
  seq: number
  epoch: number
  user_id: string
  agent: string
  at: number
  confirm: string
  before: string
  undone_at: number | null
  undone_by: string | null
}

const toRecord = (row: Row): AgentBatchRecord => ({
  spaceId: row.space_id, branchId: row.branch_id, batchId: row.batch_id, seq: row.seq, epoch: row.epoch, userId: row.user_id,
  agent: row.agent, at: row.at, confirm: JSON.parse(row.confirm) as Confirm, before: JSON.parse(row.before) as Scene,
  undoneAt: row.undone_at, undoneBy: row.undone_by,
})

/** 묶음 뒤의 값. 묶음 전 값(건드린 요소만)에 확정된 변경을 적용한다(collab LogEntry 설명). */
export const afterOf = (record: Pick<AgentBatchRecord, 'before' | 'confirm'>): Scene => applyChanges(record.before, record.confirm.changes)

/** 묶음이 바꾼 요소와 필드 */
export function itemsOf(record: Pick<AgentBatchRecord, 'before' | 'confirm'>): BatchItem[] {
  const after = afterOf(record)
  return touchedKeys(record.confirm.changes).map(({ kind, id }): BatchItem => {
    const [b, a] = [findEntity(record.before, kind, id), findEntity(after, kind, id)]
    const named = (a ?? b) as { name?: unknown } | undefined
    const name = typeof named?.name === 'string' ? named.name : null
    if (!b) return { kind, id, name, change: 'added', fields: [] }
    if (!a) return { kind, id, name, change: 'removed', fields: [] }
    const names = new Set<string>()
    for (const e of [b, a]) {
      for (const f of Object.keys(e)) if (f !== 'id' && f !== 'provenance') names.add(f)
      for (const f of Object.keys(e.provenance ?? {})) names.add(`provenance.${f}`)
    }
    const fields = [...names].flatMap((field) => {
      const [was, now] = [readField(b, field), readField(a, field)]
      return sameValue(was, now) ? [] : [{ field, before: was ?? null, after: now ?? null }]
    })
    return { kind, id, name, change: 'changed', fields }
  })
}

/** 에이전트 묶음을 남기는 기간과 브랜치마다의 개수 */
export const BATCH_KEEP = { keepMs: 30 * 24 * 60 * 60 * 1000, perBranch: 500 } as const

export type UndoOutcome =
  | { ok: true; applied: boolean; notes: Note[]; seq: number | null }
  | { ok: false; code: 'NOT_FOUND' | 'ALREADY_UNDONE' | 'EPOCH' | 'REJECTED'; reason?: string }

/** 에이전트 묶음의 저장과 되돌리기. 행은 room_log의 트리거(DB 0060)가 적는다. */
export class AgentBatches {
  readonly #q: Record<'one' | 'atSeq' | 'list' | 'undone' | 'unmark' | 'pruneOld' | 'pruneMany', StatementSync>
  readonly #now: () => number

  constructor(db: DatabaseSync, now: () => number) {
    this.#now = now
    this.#q = {
      one: db.prepare('SELECT * FROM agent_batches WHERE space_id = ? AND branch_id = ? AND batch_id = ?'),
      atSeq: db.prepare('SELECT * FROM agent_batches WHERE space_id = ? AND branch_id = ? AND epoch = ? AND seq = ?'),
      list: db.prepare('SELECT * FROM agent_batches WHERE space_id = ? AND branch_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?'),
      undone: db.prepare('UPDATE agent_batches SET undone_at = ?, undone_by = ? WHERE space_id = ? AND branch_id = ? AND batch_id = ? AND undone_at IS NULL'),
      unmark: db.prepare('UPDATE agent_batches SET undone_at = NULL, undone_by = NULL WHERE space_id = ? AND branch_id = ? AND batch_id = ?'),
      pruneOld: db.prepare('DELETE FROM agent_batches WHERE at < ?'),
      pruneMany: db.prepare(`DELETE FROM agent_batches WHERE rowid IN (
        SELECT rowid FROM (SELECT rowid, ROW_NUMBER() OVER (PARTITION BY space_id, branch_id ORDER BY seq DESC) AS n FROM agent_batches) WHERE n > ?)`),
    }
  }

  find(spaceId: string, branchId: string, batchId: string): AgentBatchRecord | null {
    const row = this.#q.one.get(spaceId, branchId, batchId) as Row | undefined
    return row ? toRecord(row) : null
  }

  /** 그 번호의 확정이 에이전트 묶음이면 그 묶음 */
  atSeq(spaceId: string, branchId: string, epoch: number, seq: number): AgentBatchRecord | null {
    const row = this.#q.atSeq.get(spaceId, branchId, epoch, seq) as Row | undefined
    return row ? toRecord(row) : null
  }

  /** 최근 것부터. before를 주면 그 번호보다 앞의 것 */
  list(spaceId: string, branchId: string, options: { before?: number; limit?: number; epoch: number }): AgentBatchView[] {
    const rows = this.#q.list.all(spaceId, branchId, options.before ?? Number.MAX_SAFE_INTEGER, Math.min(options.limit ?? 20, 100)) as unknown as Row[]
    return rows.map(toRecord).map((r) => ({
      batchId: r.batchId, seq: r.seq, userId: r.userId, agent: r.agent, label: r.confirm.label, at: r.at, items: itemsOf(r),
      undoneAt: r.undoneAt, undoable: r.undoneAt === null && r.epoch === options.epoch,
    }))
  }

  /**
   * 오래된 묶음을 지운다. 행마다 바꾸기 전과 뒤의 요소를 통째로 담아 커지므로, 보존 기간과 브랜치마다 개수를 둔다.
   * 지운 묶음은 앱의 목록에서 사라지고 묶음째 되돌릴 수 없다(커밋 이력과 방의 실행 취소는 그대로다).
   */
  prune(limits: { keepMs: number; perBranch: number } = BATCH_KEEP): void {
    this.#q.pruneOld.run(this.#now() - limits.keepMs)
    this.#q.pruneMany.run(limits.perBranch)
  }

  /**
   * 묶음을 통째로 되돌린다(FP-8과 MC-6, 계획 1장 3번). 필드마다 "지금 값이 에이전트가 넣은 값일 때만" 되돌리는 조건부 변경이라
   * 그 뒤 사람이 고친 값은 남고 notes로 알린다. 작업본이 통째로 바뀐 뒤(세대가 다름)에는 되돌리지 않는다.
   * check는 방의 차례 안에서 부른다. 던지면 아무것도 하지 않는다(에이전트의 undo_edit이 "마지막 묶음인지"를 다시 본다).
   */
  async undo(room: Room, record: AgentBatchRecord, by: { userId: string; actor: Actor; clientId: string; label: string; batchId?: string; check?: (seq: number) => void }): Promise<UndoOutcome> {
    if (record.undoneAt !== null) return { ok: false, code: 'ALREADY_UNDONE' }
    let epochChanged = false
    let already = false
    let marked = false
    // 모두 건너뛰면 방은 확정을 만들지 않아 건너뛴 것을 알 수 없다. 같은 차례 안에서 같은 검사를 먼저 해 둔다.
    let notes: Note[] = []
    const changes = undoStep(record.before, afterOf(record), touchedKeys(record.confirm.changes))
    const result = await room.serverSubmit({
      userId: by.userId, clientId: by.clientId, actor: by.actor, label: by.label, kind: 'undo', ...(by.batchId !== undefined && { batchId: by.batchId }),
      build: (scene) => {
        if (room.view.epoch !== record.epoch) {
          epochChanged = true
          return []
        }
        by.check?.(room.view.seq)
        // 같은 묶음을 동시에 두 번 되돌리지 않게 방의 차례 안에서 표시한다. 방이 거절하면 표시를 푼다.
        if (this.#q.undone.run(this.#now(), by.userId, record.spaceId, record.branchId, record.batchId).changes === 0) {
          already = true
          return []
        }
        marked = true
        const checked = checkBatch(scene, changes, { conditional: true })
        if (checked.ok) notes = checked.notes
        return changes
      },
    })
    if (epochChanged) return { ok: false, code: 'EPOCH' }
    if (already) return { ok: false, code: 'ALREADY_UNDONE' }
    if (!result.ok) {
      if (marked) this.#q.unmark.run(record.spaceId, record.branchId, record.batchId)
      return { ok: false, code: 'REJECTED', reason: result.rejection.reason }
    }
    return { ok: true, applied: result.confirm !== null, notes: result.confirm?.notes ?? notes, seq: result.confirm?.seq ?? null }
  }
}
