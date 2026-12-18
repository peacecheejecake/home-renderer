import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/sqlite.ts'

/** 공간 삭제 유예 기간 기본값. 이 기간 안에는 소유자가 복구할 수 있다(M3-10 기준 7, 계획 1장 7번). */
export const SPACE_GRACE_MS = 30 * 24 * 60 * 60 * 1000

export interface TrashedSpace {
  id: string
  name: string
  deletedAt: number
  /** 이 시각이 지나면 정리 작업이 완전히 지운다. 그 뒤에는 복구할 수 없다 */
  purgeAfter: number
}

export interface SpaceTrashOptions {
  db: DatabaseSync
  now?: () => number
  /** 유예 기간(ms). 기본 SPACE_GRACE_MS */
  graceMs?: number
}

/**
 * 공간 휴지통. 소유자가 지운 공간은 바로 지우지 않고 space_trash에 넣는다. 그동안 공간은 없는 공간과 똑같이 보이며
 * (권한 함수, 공간 목록, 공간 정보가 숨긴다) 소유자만 휴지통 경로로 보고 복구할 수 있다.
 * 유예가 지나면 purgeExpired가 커밋을 포함한 공간의 모든 행을 지운다. 이미지 파일은 연결이 끊긴 뒤 이미지 정리가 지운다.
 * 커밋을 고치거나 지우는 길은 이것뿐이다(DB 트리거가 휴지통에 든 공간의 커밋만 지우게 한다).
 */
export class SpaceTrash {
  readonly graceMs: number
  readonly #db: DatabaseSync
  readonly #now: () => number
  readonly #q

  constructor(options: SpaceTrashOptions) {
    this.#db = options.db
    this.#now = options.now ?? Date.now
    this.graceMs = options.graceMs ?? SPACE_GRACE_MS
    const db = options.db
    this.#q = {
      insert: db.prepare(`INSERT INTO space_trash (space_id, deleted_by, deleted_at, purge_after) VALUES (?, ?, ?, ?)
        ON CONFLICT DO NOTHING`),
      entry: db.prepare('SELECT deleted_at, purge_after FROM space_trash WHERE space_id = ?'),
      isOwner: db.prepare(`SELECT 1 AS x FROM members WHERE space_id = ? AND user_id = ? AND role = 'owner'`),
      remove: db.prepare('DELETE FROM space_trash WHERE space_id = ?'),
      list: db.prepare(`SELECT s.id, s.name, t.deleted_at, t.purge_after FROM space_trash t
        JOIN spaces s ON s.id = t.space_id JOIN members m ON m.space_id = t.space_id
        WHERE m.user_id = ? AND m.role = 'owner' AND t.purge_after > ? ORDER BY t.deleted_at DESC, s.id`),
      // 탈퇴로 예약한 공간(reason 'withdrawal')은 탈퇴 정리가 지운다(DB 0080).
      expired: db.prepare(`SELECT space_id FROM space_trash WHERE purge_after <= ? AND reason = 'owner' ORDER BY purge_after LIMIT ?`),
      deleteCommits: db.prepare('DELETE FROM history_commits WHERE space_id = ?'),
      deleteSpace: db.prepare('DELETE FROM spaces WHERE id = ?'),
    }
  }

  /** 휴지통에 넣는다. 이미 들어 있으면 처음 값을 그대로 둔다. 권한(deleteSpace)은 경로가 먼저 확인한다. */
  trash(spaceId: string, userId: string): { purgeAfter: number } {
    return transaction(this.#db, () => {
      const at = this.#now()
      this.#q.insert.run(spaceId, userId, at, at + this.graceMs)
      const row = this.#q.entry.get(spaceId) as { purge_after: number }
      return { purgeAfter: row.purge_after }
    })
  }

  /** 휴지통에 든 공간인지 */
  contains(spaceId: string): boolean {
    return this.#q.entry.get(spaceId) !== undefined
  }

  /** 복구한다. 휴지통에 없거나, 유예가 지났거나, 그 공간의 소유자가 아니면 false(모두 같은 응답) */
  restore(spaceId: string, userId: string): boolean {
    return transaction(this.#db, () => {
      const row = this.#q.entry.get(spaceId) as { purge_after: number } | undefined
      if (!row || row.purge_after <= this.#now() || !this.#q.isOwner.get(spaceId, userId)) return false
      this.#q.remove.run(spaceId)
      return true
    })
  }

  /** 그 사람이 소유자였던, 아직 복구할 수 있는 공간 */
  list(userId: string): TrashedSpace[] {
    type Row = { id: string; name: string; deleted_at: number; purge_after: number }
    return (this.#q.list.all(userId, this.#now()) as Row[])
      .map((r) => ({ id: r.id, name: r.name, deletedAt: r.deleted_at, purgeAfter: r.purge_after }))
  }

  /** 유예가 지난 공간을 완전히 지운다. 공간마다 한 트랜잭션이다. 지운 공간 id */
  purgeExpired(limit = 100): string[] {
    const ids = (this.#q.expired.all(this.#now(), limit) as { space_id: string }[]).map((r) => r.space_id)
    for (const id of ids) {
      transaction(this.#db, () => {
        // 휴지통 행이 남아 있는 동안 커밋을 먼저 지운다. 공간의 연쇄 삭제는 휴지통 행도 지우므로 순서가 정해지지 않는다.
        this.#q.deleteCommits.run(id)
        this.#q.deleteSpace.run(id)
      })
    }
    return ids
  }
}
