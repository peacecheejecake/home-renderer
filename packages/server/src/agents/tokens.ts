import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { AgentPass, Principal } from '../access.ts'
import { transaction } from '../db/sqlite.ts'
import { hashToken, newId, newToken } from '../tokens.ts'

/** 토큰 한도. 만료 없는 토큰은 만들지 않는다. */
export const AGENT_TOKEN_LIMITS = {
  /** 한 사람이 동시에 가질 수 있는(회수·만료되지 않은) 토큰 수 */
  perUser: 20,
  /** 고를 수 있는 가장 긴 기간(일) */
  maxDays: 365,
  /** 이름 글자 수 */
  name: 60,
  /** 고를 수 있는 집 수 */
  homes: 50,
} as const

/** 토큰 앞에 붙는 표시. 비밀값 검사기가 저장소나 기록에 새어 나간 토큰을 알아보기 쉽게 한다. */
export const AGENT_TOKEN_PREFIX = 'hra_'

export type TokenAccess = 'read' | 'write'
export type LibraryAccess = AgentPass['library']

/** 저장된 토큰(비밀값 없음). 앱의 토큰 목록에 그대로 보인다. */
export interface AgentToken {
  id: string
  userId: string
  /** 사람이 붙인 이름. 예: 노트북의 Claude Code */
  name: string
  homes: 'all' | string[]
  access: TokenAccess
  /** 원본 사진(공간 사진, 평면도 배경)을 에이전트에게 줄지 */
  photos: boolean
  library: LibraryAccess
  createdAt: number
  expiresAt: number
  revokedAt: number | null
  lastUsedAt: number | null
}

export interface NewAgentToken {
  name: string
  homes: 'all' | string[]
  access: TokenAccess
  photos: boolean
  library: LibraryAccess
  expiresAt: number
}

interface Row {
  id: string
  user_id: string
  name: string
  all_homes: number
  access: TokenAccess
  photos: number
  library: LibraryAccess
  created_at: number
  expires_at: number
  revoked_at: number | null
  last_used_at: number | null
}

export interface AgentTokenStore {
  /** 만들고 비밀값을 한 번만 돌려준다. 서버에는 해시만 남는다. 한도를 넘으면 null */
  create(userId: string, input: NewAgentToken, now: number): { secret: string; token: AgentToken } | null
  /** 그 사람의 토큰. 최근 것부터 */
  list(userId: string): AgentToken[]
  /** 그 사람의 토큰을 회수한다. 없거나 남의 토큰이면 false */
  revoke(userId: string, tokenId: string, now: number): boolean
  /** 쓸 수 있는 토큰. 회수·만료됐거나 주인이 탈퇴했거나 탈퇴 유예 중이면 null(취소하면 다시 쓸 수 있다) */
  verify(secret: string, now: number): AgentToken | null
  /** 마지막으로 쓴 시각. 1분에 한 번만 적는다. */
  touch(tokenId: string, now: number): void
}

const toToken = (row: Row, homes: string[]): AgentToken => ({
  id: row.id, userId: row.user_id, name: row.name, homes: row.all_homes === 1 ? 'all' : homes, access: row.access,
  photos: row.photos === 1, library: row.library, createdAt: row.created_at, expiresAt: row.expires_at,
  revokedAt: row.revoked_at, lastUsedAt: row.last_used_at,
})

export function createAgentTokenStore(db: DatabaseSync): AgentTokenStore {
  const q = {
    insert: db.prepare(`INSERT INTO agent_tokens (id, user_id, token_hash, name, all_homes, access, photos, library, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    insertSpace: db.prepare('INSERT INTO agent_token_spaces (token_id, space_id) VALUES (?, ?)'),
    live: db.prepare('SELECT COUNT(*) AS n FROM agent_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?'),
    list: db.prepare('SELECT * FROM agent_tokens WHERE user_id = ? ORDER BY created_at DESC, id'),
    spaces: db.prepare('SELECT space_id FROM agent_token_spaces WHERE token_id = ? ORDER BY space_id'),
    revoke: db.prepare('UPDATE agent_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL'),
    exists: db.prepare('SELECT 1 FROM agent_tokens WHERE id = ? AND user_id = ?'),
    byId: db.prepare('SELECT * FROM agent_tokens WHERE id = ?'),
    byHash: db.prepare(`SELECT t.* FROM agent_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ? AND u.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM user_withdrawals w WHERE w.user_id = t.user_id AND w.state = 'pending')`),
    touch: db.prepare('UPDATE agent_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)'),
  }
  const homesOf = (id: string) => (q.spaces.all(id) as { space_id: string }[]).map((r) => r.space_id)

  return {
    create(userId, input, now) {
      return transaction(db, () => {
        if ((q.live.get(userId, now) as { n: number }).n >= AGENT_TOKEN_LIMITS.perUser) return null
        const id = newId()
        const secret = `${AGENT_TOKEN_PREFIX}${newToken()}`
        q.insert.run(id, userId, hashToken(secret), input.name, input.homes === 'all' ? 1 : 0, input.access, input.photos ? 1 : 0,
          input.library, now, input.expiresAt)
        if (input.homes !== 'all') for (const space of new Set(input.homes)) q.insertSpace.run(id, space)
        const row = q.byId.get(id) as unknown as Row
        return { secret, token: toToken(row, homesOf(id)) }
      })
    },
    list(userId) {
      return (q.list.all(userId) as unknown as Row[]).map((row) => toToken(row, homesOf(row.id)))
    },
    revoke(userId, tokenId, now) {
      if (!q.exists.get(tokenId, userId)) return false
      q.revoke.run(now, tokenId, userId)
      return true
    },
    verify(secret, now) {
      if (!secret.startsWith(AGENT_TOKEN_PREFIX) || secret.length > 200) return null
      const row = q.byHash.get(hashToken(secret), now) as Row | undefined
      return row ? toToken(row, homesOf(row.id)) : null
    },
    touch(tokenId, now) {
      q.touch.run(now, tokenId, now - 60_000)
    },
  }
}

/**
 * 토큰으로 들어온 요청의 principal. 역할은 토큰의 읽기·쓰기와 주인의 지금 역할 중 약한 쪽(resolveRole)이고,
 * 집 범위 밖은 없는 집과 같다. sessionId는 세션 표에 없는 값이라 세션으로 쓸 수 없다.
 */
export function principalOfToken(token: AgentToken): Extract<Principal, { kind: 'user' }> {
  return {
    kind: 'user', userId: token.userId, sessionId: `agent-token:${token.id}`,
    scope: token.access === 'write' ? 'writer' : 'reader',
    agent: { tokenId: token.id, homes: token.homes, photos: token.photos, library: token.library },
  }
}
