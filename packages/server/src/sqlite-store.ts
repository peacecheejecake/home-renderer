import { isRole, type Role } from '@home-renderer/sharing'
import type { DatabaseSync } from 'node:sqlite'
import { migrate, type MigrateResult } from './db/migrate.ts'
import { MIGRATIONS } from './db/migrations/index.ts'
import { openDatabase, transaction } from './db/sqlite.ts'
import { newId } from './tokens.ts'
import { createWithdrawals, notWithdrawing } from './accounts/withdrawals.ts'
import { SPACE_GRACE_MS } from './history/trash.ts'
import type {
  AppLoginAttempt, LoginAttempt, LoginIdentity, Member, MemberChange, NewSession, ServerStore, Session, SessionKind, Space, SpaceWithRole, User,
} from './store.ts'

export interface SqliteStore extends ServerStore {
  /** 시작할 때 적용한 DB 변경 */
  readonly migrations: MigrateResult
  /** 뒤 task(M3-6, M3-7, M3-10 등)의 저장 구현이 같은 DB를 쓰기 위한 자리. 이 패키지 밖에서 계정 표를 직접 고치지 않는다. */
  readonly db: DatabaseSync
}

interface UserRow { id: string; name: string | null; email: string | null; created_at: number; deleted_at: number | null }
interface SessionRow { id: string; user_id: string; created_at: number; expires_at: number; kind: SessionKind }
interface AppAttemptRow { attempt_hash: string; binding_hash: string; challenge: string; state: string; redirect: string; expires_at: number }
interface SpaceRow { id: string; name: string; created_by: string | null; created_at: number }
interface AttemptRow {
  state_hash: string; binding_hash: string; nonce: string; code_verifier: string; return_to: string; expires_at: number
}

const toUser = (row: UserRow): User => ({
  id: row.id, name: row.name, email: row.email, createdAt: row.created_at, deletedAt: row.deleted_at,
})
const toSession = (row: SessionRow): Session => ({
  id: row.id, userId: row.user_id, createdAt: row.created_at, expiresAt: row.expires_at, kind: row.kind,
})
const toAppAttempt = (row: AppAttemptRow): AppLoginAttempt => ({
  attemptHash: row.attempt_hash, bindingHash: row.binding_hash, challenge: row.challenge, state: row.state,
  redirect: row.redirect, expiresAt: row.expires_at,
})
const toSpace = (row: SpaceRow): Space => ({
  id: row.id, name: row.name, createdBy: row.created_by, createdAt: row.created_at,
})
const toRole = (value: unknown): Role => {
  if (!isRole(value)) throw new Error('DB의 역할 값이 잘못되었다')
  return value
}

/** SQLite 저장소. 열 때 DB 변경을 적용한다. path가 ':memory:'면 시험용 메모리 DB다. */
export function createSqliteStore(path: string, options: {
  now?: () => number
  /** 탈퇴 유예(ms). 공간 삭제 유예와 같은 값을 넘긴다(HOME_RENDERER_SPACE_GRACE_DAYS). 기본 SPACE_GRACE_MS */
  withdrawalGraceMs?: number
} = {}): SqliteStore {
  const db = openDatabase(path)
  let migrations: MigrateResult
  try {
    migrations = migrate(db, MIGRATIONS, options.now)
  } catch (error) {
    db.close()
    throw error
  }

  const withdrawals = createWithdrawals(db, { graceMs: options.withdrawalGraceMs ?? SPACE_GRACE_MS })
  const q = {
    userByIdentity: db.prepare('SELECT * FROM users WHERE provider = ? AND subject = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    insertUser: db.prepare('INSERT INTO users (id, provider, subject, email, name, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    updateUser: db.prepare('UPDATE users SET email = ?, name = ? WHERE id = ?'),

    insertAttempt: db.prepare(`INSERT INTO login_attempts (state_hash, binding_hash, nonce, code_verifier, return_to, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)`),
    attempt: db.prepare('SELECT * FROM login_attempts WHERE state_hash = ?'),
    deleteAttempt: db.prepare('DELETE FROM login_attempts WHERE state_hash = ?'),
    deleteExpiredAttempts: db.prepare('DELETE FROM login_attempts WHERE expires_at <= ?'),

    insertSession: db.prepare('INSERT INTO sessions (id, token_hash, user_id, created_at, expires_at, kind) VALUES (?, ?, ?, ?, ?, ?)'),
    session: db.prepare(`SELECT s.id, s.user_id, s.created_at, s.expires_at, s.kind FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND s.kind = ? AND u.deleted_at IS NULL AND ${notWithdrawing('s.user_id')}`),
    deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
    userSessions: db.prepare('SELECT id FROM sessions WHERE user_id = ?'),
    deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    // 코드는 세션에 매여 FK로 함께 지워지지만, 외래 키를 끈 연결(운영 명령의 sqlite3 등)에서도 남지 않게 직접 지운다.
    deleteSessionCodes: db.prepare('DELETE FROM app_login_codes WHERE session_id = ?'),
    deleteUserCodes: db.prepare('DELETE FROM app_login_codes WHERE user_id = ?'),

    insertAppAttempt: db.prepare(`INSERT INTO app_login_attempts (attempt_hash, binding_hash, challenge, state, redirect, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)`),
    appAttempt: db.prepare('SELECT * FROM app_login_attempts WHERE attempt_hash = ?'),
    deleteAppAttempt: db.prepare('DELETE FROM app_login_attempts WHERE attempt_hash = ?'),
    deleteExpiredAppAttempts: db.prepare('DELETE FROM app_login_attempts WHERE expires_at <= ?'),
    insertAppCode: db.prepare('INSERT INTO app_login_codes (code_hash, user_id, session_id, challenge, expires_at) VALUES (?, ?, ?, ?, ?)'),
    appCode: db.prepare(`SELECT c.user_id, c.challenge, c.expires_at FROM app_login_codes c
      JOIN users u ON u.id = c.user_id
      JOIN sessions s ON s.id = c.session_id AND s.user_id = c.user_id
      WHERE c.code_hash = ? AND c.expires_at > ? AND s.expires_at > ? AND u.deleted_at IS NULL AND ${notWithdrawing('c.user_id')}`),
    deleteAppCode: db.prepare('DELETE FROM app_login_codes WHERE code_hash = ?'),
    deleteExpiredAppCodes: db.prepare('DELETE FROM app_login_codes WHERE expires_at <= ?'),

    insertSpace: db.prepare('INSERT INTO spaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)'),
    // 휴지통에 든 공간(space_trash, M3-10)은 없는 공간과 똑같이 보인다. 권한 함수가 memberRole을 쓰므로 모든 경로가 막힌다.
    space: db.prepare('SELECT * FROM spaces WHERE id = ? AND NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = spaces.id)'),
    spacesOf: db.prepare(`SELECT s.*, m.role FROM spaces s JOIN members m ON m.space_id = s.id
      WHERE m.user_id = ? AND NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = s.id) ORDER BY s.created_at, s.id`),
    // 탈퇴 중인 사람(DB 0080)은 구성원 행이 남아 있어도 역할이 없다. 탈퇴를 취소하면 그대로 돌아온다.
    role: db.prepare(`SELECT role FROM members WHERE space_id = ? AND user_id = ?
      AND NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = members.space_id) AND ${notWithdrawing('members.user_id')}`),
    memberRow: db.prepare(`SELECT role FROM members WHERE space_id = ? AND user_id = ?
      AND NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = members.space_id)`),
    members: db.prepare(`SELECT m.user_id, m.role, m.joined_at, u.name, u.email,
        NOT ${notWithdrawing('m.user_id')} AS withdrawing FROM members m JOIN users u ON u.id = m.user_id
      WHERE m.space_id = ?
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'writer' THEN 1 ELSE 2 END, m.joined_at, m.user_id`),
    insertMember: db.prepare('INSERT INTO members (space_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'),
    updateRole: db.prepare('UPDATE members SET role = ? WHERE space_id = ? AND user_id = ?'),
    deleteMember: db.prepare('DELETE FROM members WHERE space_id = ? AND user_id = ?'),
    // 탈퇴 중인 소유자는 세지 않는다. 유예가 끝나면 빠지므로 공간을 지킬 수 없다.
    otherOwners: db.prepare(`SELECT COUNT(*) AS n FROM members WHERE space_id = ? AND role = 'owner' AND user_id <> ?
      AND ${notWithdrawing('members.user_id')}`),
  }

  /** userId를 빼고도 소유자가 남는지 */
  const ownerRemainsWithout = (spaceId: string, userId: string) =>
    (q.otherOwners.get(spaceId, userId) as { n: number }).n > 0

  /** 역할이 바뀌거나 빠질 때 소유자가 남는지 확인하고 바꾼다. */
  const changeMember = (spaceId: string, userId: string, next: Role | null): MemberChange => transaction(db, () => {
    // 탈퇴 중인 구성원도 소유자가 역할을 바꾸거나 내보낼 수 있다.
    const row = q.memberRow.get(spaceId, userId) as { role: string } | undefined
    if (!row) return 'NOT_FOUND'
    if (row.role === 'owner' && next !== 'owner' && !ownerRemainsWithout(spaceId, userId)) return 'LAST_OWNER'
    if (next === null) q.deleteMember.run(spaceId, userId)
    else q.updateRole.run(next, spaceId, userId)
    return 'OK'
  })

  return {
    db,
    migrations,

    async upsertUser(identity: LoginIdentity, now: number) {
      return transaction(db, () => {
        let found = q.userByIdentity.get(identity.provider, identity.subject) as UserRow | undefined
        // 탈퇴 유예 안에 다시 로그인하면 탈퇴와 공간 삭제 예약을 취소한다. 유예가 지났으면 정리를 끝내고 새 사용자로 만든다.
        if (found && withdrawals.onLoginInTx(found.id, now) === 'finished') found = undefined
        if (found) {
          q.updateUser.run(identity.email, identity.name, found.id)
          return toUser({ ...found, email: identity.email, name: identity.name })
        }
        const id = newId()
        q.insertUser.run(id, identity.provider, identity.subject, identity.email, identity.name, now)
        return { id, name: identity.name, email: identity.email, createdAt: now, deletedAt: null }
      })
    },

    async getUser(id) {
      const row = q.userById.get(id) as UserRow | undefined
      return row ? toUser(row) : null
    },

    async displayNames(ids) {
      const names = new Map<string, string | null>()
      for (const id of new Set(ids)) {
        const row = q.userById.get(id) as UserRow | undefined
        names.set(id, row && row.deleted_at === null ? row.name : null)
      }
      return names
    },

    async withdrawalPreview(id, now) {
      const row = q.userById.get(id) as UserRow | undefined
      if (!row || row.deleted_at !== null || withdrawals.isPending(id)) return null
      return withdrawals.preview(id, now)
    },

    async requestWithdrawal(id, now) {
      return transaction(db, () => {
        const row = q.userById.get(id) as UserRow | undefined
        if (!row || row.deleted_at !== null) return { ok: false as const, code: 'NOT_FOUND' as const }
        return { ok: true as const, ...withdrawals.requestInTx(id, now) }
      })
    },

    async finishWithdrawals(now, limit) {
      return withdrawals.finishExpired(now, limit)
    },

    async withdrawalNotice(id) {
      return withdrawals.notice(id)
    },

    async dismissWithdrawalNotice(id) {
      withdrawals.dismiss(id)
    },

    async saveLoginAttempt(a: LoginAttempt, now: number) {
      // 콜백 없이 시작만 반복해도 쌓이지 않게 만료된 시도를 함께 지운다.
      transaction(db, () => {
        q.deleteExpiredAttempts.run(now)
        q.insertAttempt.run(a.stateHash, a.bindingHash, a.nonce, a.codeVerifier, a.returnTo, a.expiresAt)
      })
    },

    async takeLoginAttempt(stateHash, now) {
      return transaction(db, () => {
        const row = q.attempt.get(stateHash) as AttemptRow | undefined
        q.deleteAttempt.run(stateHash)
        q.deleteExpiredAttempts.run(now)
        if (!row || row.expires_at <= now) return null
        return {
          stateHash: row.state_hash, bindingHash: row.binding_hash, nonce: row.nonce,
          codeVerifier: row.code_verifier, returnTo: row.return_to, expiresAt: row.expires_at,
        }
      })
    },

    async createSession(s: NewSession) {
      const id = newId()
      transaction(db, () => {
        q.deleteExpiredSessions.run(s.createdAt)
        q.insertSession.run(id, s.tokenHash, s.userId, s.createdAt, s.expiresAt, s.kind ?? 'web')
      })
      return { id, userId: s.userId, createdAt: s.createdAt, expiresAt: s.expiresAt, kind: s.kind ?? 'web' }
    },

    async findSession(tokenHash, now, kind) {
      const row = q.session.get(tokenHash, now, kind) as SessionRow | undefined
      return row ? toSession(row) : null
    },

    async deleteSession(id) {
      transaction(db, () => {
        q.deleteSessionCodes.run(id)
        q.deleteSession.run(id)
      })
    },

    async deleteUserSessions(userId) {
      return transaction(db, () => {
        const ids = (q.userSessions.all(userId) as { id: string }[]).map((r) => r.id)
        q.deleteUserCodes.run(userId)
        q.deleteUserSessions.run(userId)
        return ids
      })
    },

    async saveAppLoginAttempt(a: AppLoginAttempt, now: number) {
      transaction(db, () => {
        q.deleteExpiredAppAttempts.run(now)
        q.insertAppAttempt.run(a.attemptHash, a.bindingHash, a.challenge, a.state, a.redirect, a.expiresAt)
      })
    },

    async findAppLoginAttempt(attemptHash, now) {
      const row = q.appAttempt.get(attemptHash) as AppAttemptRow | undefined
      return row && row.expires_at > now ? toAppAttempt(row) : null
    },

    async deleteAppLoginAttempt(attemptHash) {
      q.deleteAppAttempt.run(attemptHash)
    },

    async confirmAppLogin({ attemptHash, bindingHash, code }, now) {
      return transaction(db, () => {
        q.deleteExpiredAppAttempts.run(now)
        q.deleteExpiredAppCodes.run(now)
        const row = q.appAttempt.get(attemptHash) as AppAttemptRow | undefined
        if (!row || row.expires_at <= now || row.binding_hash !== bindingHash) return null
        q.deleteAppAttempt.run(attemptHash)
        q.insertAppCode.run(code.codeHash, code.userId, code.sessionId, row.challenge, code.expiresAt)
        return toAppAttempt(row)
      })
    },

    async takeAppLoginCode(codeHash, now) {
      return transaction(db, () => {
        const row = q.appCode.get(codeHash, now, now) as { user_id: string; challenge: string } | undefined
        q.deleteAppCode.run(codeHash)
        q.deleteExpiredAppCodes.run(now)
        return row ? { userId: row.user_id, challenge: row.challenge } : null
      })
    },

    async createSpace({ name, ownerId, now }) {
      const id = newId()
      transaction(db, () => {
        q.insertSpace.run(id, name, ownerId, now)
        q.insertMember.run(id, ownerId, 'owner', now)
      })
      return { id, name, createdBy: ownerId, createdAt: now }
    },

    async getSpace(id) {
      const row = q.space.get(id) as SpaceRow | undefined
      return row ? toSpace(row) : null
    },

    async listSpaces(userId) {
      return (q.spacesOf.all(userId) as unknown as (SpaceRow & { role: string })[])
        .map((row): SpaceWithRole => ({ ...toSpace(row), role: toRole(row.role) }))
    },

    async memberRole(spaceId, userId) {
      const row = q.role.get(spaceId, userId) as { role: string } | undefined
      return row ? toRole(row.role) : null
    },

    async listMembers(spaceId) {
      type Row = { user_id: string; role: string; joined_at: number; name: string | null; email: string | null; withdrawing: number }
      return (q.members.all(spaceId) as Row[]).map((row): Member => ({
        userId: row.user_id, role: toRole(row.role), joinedAt: row.joined_at, name: row.name, email: row.email,
        withdrawing: row.withdrawing === 1,
      }))
    },

    async addMember({ spaceId, userId, role, now }) {
      return transaction(db, () => {
        if (!q.space.get(spaceId)) return null
        const user = q.userById.get(userId) as UserRow | undefined
        if (!user || user.deleted_at !== null || withdrawals.isPending(userId)) return null
        const row = q.memberRow.get(spaceId, userId) as { role: string } | undefined
        if (row) return toRole(row.role)
        q.insertMember.run(spaceId, userId, role, now)
        return role
      })
    },

    async setMemberRole(spaceId, userId, role) {
      if (!isRole(role)) throw new Error('역할 값이 잘못되었다')
      return changeMember(spaceId, userId, role)
    },

    async removeMember(spaceId, userId) {
      return changeMember(spaceId, userId, null)
    },

    async close() {
      if (db.isOpen) db.close()
    },
  }
}
