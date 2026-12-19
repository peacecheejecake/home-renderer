import { isRole, type Role } from '@home-renderer/sharing'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/sqlite.ts'

/** 탈퇴 전에 보여 줄 것(A안: 혼자 소유한 공간을 보여 주고 삭제를 예약한다) */
export interface WithdrawalPreview {
  /** 유예 기간(ms). 공간 삭제와 같다(HOME_RENDERER_SPACE_GRACE_DAYS) */
  graceMs: number
  /** 지금 탈퇴하면 이 시각 뒤에 지운다 */
  purgeAfter: number
  /** 혼자 소유한 공간. 유예 뒤 지운다. memberCount는 나를 뺀 구성원 수(함께 잃는 사람) */
  deleting: { id: string; name: string; memberCount: number }[]
  /** 이미 휴지통에 넣은 혼자 소유한 공간. 늦어도 탈퇴가 끝날 때 함께 지운다 */
  trashed: { id: string; name: string; purgeAfter: number }[]
  /** 다른 소유자가 있는 공간. 유예 뒤 구성원에서만 빠지고 공간은 남는다 */
  leaving: { id: string; name: string; role: Role }[]
  libraryItems: number
  /** 회수·만료되지 않은 에이전트 토큰 수. 탈퇴하면 바로 쓸 수 없다 */
  agentTokens: number
}

export type WithdrawalRequest =
  | { ok: true; purgeAfter: number; spaceIds: string[]; sessionIds: string[] }
  | { ok: false; code: 'NOT_FOUND' }

/** 유예 안에 다시 로그인해 탈퇴가 취소되었다는 안내. 앱이 확인할 때까지 남는다 */
export interface WithdrawalNotice {
  requestedAt: number
  cancelledAt: number
  /** 되살린 공간 중 지금도 보이는 것 */
  restored: { id: string; name: string }[]
}

export interface WithdrawalOptions {
  graceMs: number
}

/**
 * 탈퇴 유예의 DB 처리. 계정 저장소(sqlite-store)가 부른다. 모든 함수는 부르는 쪽의 트랜잭션 안에서 돌거나(…InTx)
 * 스스로 한 트랜잭션이다. 탈퇴 중(pending)인 사람을 막는 조건은 PENDING_SQL로 다른 질의에 붙인다.
 */
export function createWithdrawals(db: DatabaseSync, options: WithdrawalOptions) {
  const { graceMs } = options
  const q = {
    pending: db.prepare(`SELECT purge_after FROM user_withdrawals WHERE user_id = ? AND state = 'pending'`),
    upsert: db.prepare(`INSERT INTO user_withdrawals (user_id, state, requested_at, purge_after) VALUES (?, 'pending', ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET state = 'pending', requested_at = excluded.requested_at,
        purge_after = excluded.purge_after, cancelled_at = NULL, restored = NULL`),
    cancel: db.prepare(`UPDATE user_withdrawals SET state = 'cancelled', cancelled_at = ?, restored = ? WHERE user_id = ?`),
    notice: db.prepare(`SELECT requested_at, cancelled_at, restored FROM user_withdrawals WHERE user_id = ? AND state = 'cancelled'`),
    dismiss: db.prepare(`DELETE FROM user_withdrawals WHERE user_id = ? AND state = 'cancelled'`),
    removeRow: db.prepare('DELETE FROM user_withdrawals WHERE user_id = ?'),
    expired: db.prepare(`SELECT user_id FROM user_withdrawals WHERE state = 'pending' AND purge_after <= ?
      ORDER BY purge_after LIMIT ?`),

    // 미리보기와 요청: 다른 '활동 중인' 소유자가 없는 공간이 혼자 소유한 공간이다. 탈퇴 중인 공동 소유자는 공간을 지키지 못한다.
    owned: db.prepare(`SELECT s.id, s.name, t.purge_after, t.reason,
        (SELECT COUNT(*) FROM members o WHERE o.space_id = s.id AND o.user_id <> m.user_id) AS others
      FROM members m JOIN spaces s ON s.id = m.space_id LEFT JOIN space_trash t ON t.space_id = s.id
      WHERE m.user_id = ? AND m.role = 'owner'
        AND NOT EXISTS (SELECT 1 FROM members o WHERE o.space_id = m.space_id AND o.role = 'owner' AND o.user_id <> m.user_id
          AND NOT EXISTS (SELECT 1 FROM user_withdrawals w WHERE w.user_id = o.user_id AND w.state = 'pending'))
      ORDER BY s.created_at, s.id`),
    leaving: db.prepare(`SELECT s.id, s.name, m.role FROM members m JOIN spaces s ON s.id = m.space_id
      WHERE m.user_id = ? AND NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = s.id)
        AND (m.role <> 'owner' OR EXISTS (SELECT 1 FROM members o WHERE o.space_id = m.space_id AND o.role = 'owner'
          AND o.user_id <> m.user_id AND NOT EXISTS (SELECT 1 FROM user_withdrawals w WHERE w.user_id = o.user_id AND w.state = 'pending')))
      ORDER BY s.created_at, s.id`),
    libraryItems: db.prepare('SELECT COUNT(*) AS n FROM library_items WHERE user_id = ?'),
    agentTokens: db.prepare('SELECT COUNT(*) AS n FROM agent_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?'),
    trashForWithdrawal: db.prepare(`INSERT INTO space_trash (space_id, deleted_by, deleted_at, purge_after, reason)
      VALUES (?, ?, ?, ?, 'withdrawal') ON CONFLICT DO NOTHING`),
    sessions: db.prepare('SELECT id FROM sessions WHERE user_id = ?'),
    deleteSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    // 취소: 탈퇴로 예약한 공간 중 이 사람이 소유자인 것. 함께 소유한 다른 사람의 탈퇴로 예약된 공간도 이제 지킬 소유자가 있으므로 되살린다.
    restore: db.prepare(`DELETE FROM space_trash WHERE reason = 'withdrawal'
      AND space_id IN (SELECT space_id FROM members WHERE user_id = ? AND role = 'owner') RETURNING space_id`),
    visibleSpace: db.prepare(`SELECT s.name FROM spaces s JOIN members m ON m.space_id = s.id AND m.user_id = ?
      WHERE s.id = ? AND NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = s.id)`),

    // 정리
    ownedAny: db.prepare(`SELECT m.space_id FROM members m WHERE m.user_id = ? AND m.role = 'owner'
      AND NOT EXISTS (SELECT 1 FROM members o WHERE o.space_id = m.space_id AND o.role = 'owner' AND o.user_id <> m.user_id)`),
    deleteCommits: db.prepare('DELETE FROM history_commits WHERE space_id = ?'),
    deleteSpace: db.prepare('DELETE FROM spaces WHERE id = ?'),
    erase: [
      'DELETE FROM members WHERE user_id = ?',
      'DELETE FROM share_joins WHERE user_id = ?',
      'DELETE FROM share_blocks WHERE user_id = ?',
      'DELETE FROM agent_tokens WHERE user_id = ?',
      'DELETE FROM agent_requests WHERE user_id = ?',
      'DELETE FROM library_items WHERE user_id = ?',
      'DELETE FROM library_images WHERE user_id = ?',
      'DELETE FROM space_moves WHERE user_id = ?',
      'DELETE FROM sessions WHERE user_id = ?',
      // AI(M4-3): 작업과 결과, 분석 입력 행은 지운다(입력 파일은 AI 정리가 표에 없는 파일로 지운다).
      // 비용 장부와 예약은 서버 전체 상한 계산에 남기고 사람과의 연결만 끊는다.
      'DELETE FROM ai_jobs WHERE user_id = ?',
      'DELETE FROM ai_inputs WHERE user_id = ?',
      'UPDATE ai_ledger SET user_id = NULL WHERE user_id = ?',
      'UPDATE ai_reservations SET user_id = NULL WHERE user_id = ?',
      // 상품 주소 가져오기 기록(M4-12): 도메인과 결과 코드뿐이지만 사람과 이어져 있어 지운다.
      'DELETE FROM product_imports WHERE user_id = ?',
    ].map((sql) => db.prepare(sql)),
    eraseUser: db.prepare(`UPDATE users SET provider = NULL, subject = NULL, email = NULL, name = NULL, deleted_at = ?
      WHERE id = ? AND deleted_at IS NULL`),
  }

  /** 정리 하나. 부르는 쪽 트랜잭션 안에서. 탈퇴 중이 아니거나 유예가 남았으면 아무것도 하지 않는다 */
  function finishInTx(userId: string, now: number): boolean {
    const row = q.pending.get(userId) as { purge_after: number } | undefined
    if (!row || row.purge_after > now) return false
    // 다른 소유자가 하나도 없는 공간(휴지통 안팎 모두)을 지운다. 다른 소유자가 탈퇴 중이어도 남기고, 그 사람의 정리가 지운다.
    for (const { space_id: spaceId } of q.ownedAny.all(userId) as { space_id: string }[]) {
      // 커밋 삭제 트리거는 휴지통에 든 공간만 허용한다. 휴지통 행이 남은 동안 커밋을 먼저 지운다(SpaceTrash.purgeExpired와 같은 순서).
      q.trashForWithdrawal.run(spaceId, userId, now, now)
      q.deleteCommits.run(spaceId)
      q.deleteSpace.run(spaceId)
    }
    for (const statement of q.erase) statement.run(userId)
    q.eraseUser.run(now, userId)
    q.removeRow.run(userId)
    return true
  }

  return {
    preview(userId: string, now: number): WithdrawalPreview {
      type Owned = { id: string; name: string; purge_after: number | null; reason: string | null; others: number }
      const owned = q.owned.all(userId) as Owned[]
      return {
        graceMs,
        purgeAfter: now + graceMs,
        deleting: owned.filter((s) => s.reason === null).map((s) => ({ id: s.id, name: s.name, memberCount: s.others })),
        trashed: owned.filter((s) => s.reason === 'owner').map((s) => ({ id: s.id, name: s.name, purgeAfter: s.purge_after! })),
        leaving: (q.leaving.all(userId) as { id: string; name: string; role: string }[])
          .filter((s) => isRole(s.role)).map((s) => ({ id: s.id, name: s.name, role: s.role as Role })),
        libraryItems: (q.libraryItems.get(userId) as { n: number }).n,
        agentTokens: (q.agentTokens.get(userId, now) as { n: number }).n,
      }
    },

    /** 탈퇴를 예약한다. 세션을 지우고, 혼자 소유한 공간을 휴지통(reason 'withdrawal')에 넣는다. 사용자 확인은 부르는 쪽이 한다 */
    requestInTx(userId: string, now: number): { purgeAfter: number; spaceIds: string[]; sessionIds: string[] } {
      const existing = q.pending.get(userId) as { purge_after: number } | undefined
      const purgeAfter = existing?.purge_after ?? now + graceMs
      if (!existing) q.upsert.run(userId, now, purgeAfter)
      const spaceIds: string[] = []
      for (const s of q.owned.all(userId) as { id: string; reason: string | null }[]) {
        if (s.reason !== null) continue
        q.trashForWithdrawal.run(s.id, userId, now, purgeAfter)
        spaceIds.push(s.id)
      }
      const sessionIds = (q.sessions.all(userId) as { id: string }[]).map((r) => r.id)
      q.deleteSessions.run(userId)
      return { purgeAfter, spaceIds, sessionIds }
    },

    /**
     * 로그인했을 때. 탈퇴 중이면 유예 안이면 취소하고 'cancelled', 유예가 지났으면 정리를 끝내고 'finished'(부르는 쪽은 새 사용자를 만든다).
     * 부르는 쪽 트랜잭션 안에서.
     */
    onLoginInTx(userId: string, now: number): 'none' | 'cancelled' | 'finished' {
      const row = q.pending.get(userId) as { purge_after: number } | undefined
      if (!row) return 'none'
      if (row.purge_after <= now) {
        finishInTx(userId, now)
        return 'finished'
      }
      const restored = (q.restore.all(userId) as { space_id: string }[]).map((r) => r.space_id)
      q.cancel.run(now, JSON.stringify(restored), userId)
      return 'cancelled'
    },

    isPending(userId: string): boolean {
      return q.pending.get(userId) !== undefined
    },

    notice(userId: string): WithdrawalNotice | null {
      const row = q.notice.get(userId) as { requested_at: number; cancelled_at: number; restored: string | null } | undefined
      if (!row) return null
      const ids = row.restored ? (JSON.parse(row.restored) as string[]) : []
      const restored: WithdrawalNotice['restored'] = []
      for (const id of ids) {
        const space = q.visibleSpace.get(userId, id) as { name: string } | undefined
        if (space) restored.push({ id, name: space.name })
      }
      return { requestedAt: row.requested_at, cancelledAt: row.cancelled_at, restored }
    },

    dismiss(userId: string): void {
      q.dismiss.run(userId)
    },

    /** 유예가 지난 탈퇴를 끝낸다. 사람마다 한 트랜잭션이고 두 번 돌아도 같다. 끝낸 사용자 id */
    finishExpired(now: number, limit = 100): string[] {
      const ids = (q.expired.all(now, limit) as { user_id: string }[]).map((r) => r.user_id)
      return ids.filter((id) => transaction(db, () => finishInTx(id, now)))
    },
  }
}

export type Withdrawals = ReturnType<typeof createWithdrawals>

/** 탈퇴 중인 사람을 빼는 조건. 별칭(alias)의 user_id 열에 붙인다 */
export const notWithdrawing = (column: string) =>
  `NOT EXISTS (SELECT 1 FROM user_withdrawals w WHERE w.user_id = ${column} AND w.state = 'pending')`
