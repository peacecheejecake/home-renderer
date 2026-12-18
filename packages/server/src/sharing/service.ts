import {
  DEFAULT_SHARE_OPTIONS, LINK_LIMITS, LINK_TOKEN, isRole, linkStatus,
  type LinkKind, type LinkStatus, type Role, type ShareOptions,
} from '@home-renderer/sharing'
import type { DatabaseSync } from 'node:sqlite'
import type { LinkPass } from '../access.ts'
import { transaction } from '../db/sqlite.ts'
import type { MemberChange } from '../store.ts'
import { hashToken, newId, newToken } from '../tokens.ts'
import type { SharingHooks } from './hooks.ts'

/** 한 브라우저의 공유 쿠키에 담는 링크 토큰 수. 넘으면 오래된 것부터 뺀다. */
export const SHARE_COOKIE_TOKENS = 8

export interface ShareLink {
  id: string
  spaceId: string
  kind: LinkKind
  label: string | null
  /** 쓰기 링크는 늘 모두 false다(구성원은 모두 본다). */
  options: ShareOptions
  createdAt: number
  createdBy: string | null
  expiresAt: number | null
  revokedAt: number | null
  status: LinkStatus
}

/** 쓰기 링크로 들어온 사람(계획 2.5: 링크를 폐기할 때 그 링크로 들어온 사람을 보여 준다) */
export interface LinkJoin {
  userId: string
  name: string | null
  joinedAt: number
  /** 지금 역할. 나갔거나 내보냈으면 null */
  role: Role | null
  /** 회수되어 다시 들어올 수 없는지 */
  blocked: boolean
}

export interface ShareLinkInfo extends ShareLink {
  /** 쓰기 링크만. 마지막으로 이 링크로 들어온 사람들 */
  joined?: LinkJoin[]
}

export interface ShareBlock {
  userId: string
  name: string | null
  blockedAt: number
  blockedBy: string | null
}

export interface NewLink {
  kind: LinkKind
  label?: string | null
  /** 만료 시각(epoch ms). null이나 없으면 만료되지 않는다 */
  expiresAt?: number | null
  /** 읽기 링크만. 빠진 항목은 false(SH-6 기본값) */
  options?: Partial<ShareOptions>
}

export type ShareErrorCode = 'INVALID' | 'TOO_MANY' | 'NOT_FOUND' | 'GONE' | 'REVOKED'

export class ShareError extends Error {
  readonly code: ShareErrorCode

  constructor(code: ShareErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** 링크를 연 결과 */
export type OpenResult =
  | { kind: 'read'; link: ShareLink; spaceName: string }
  /** 쓰기 링크인데 로그인하지 않았다. 집 내용은 알려 주지 않는다(M3-11 기준 3) */
  | { kind: 'write'; signedIn: false }
  | { kind: 'write'; signedIn: true; spaceId: string; spaceName: string; role: Role }

export interface RevokeResult {
  link: ShareLink
  /** 함께 내보낸 사람 */
  removed: string[]
  /** 소유자가 되어 내보내지 않은 사람 */
  kept: string[]
}

interface LinkRow {
  id: string; space_id: string; kind: string; label: string | null
  include_photos: number; include_underlay: number; include_memos: number
  created_by: string | null; created_at: number; expires_at: number | null; revoked_at: number | null
}

export interface SharingServiceOptions {
  /** 계정 표(spaces, members, users)와 같은 DB */
  db: DatabaseSync
  now?: () => number
  /** 주소마다 1분에 받아 줄 모르는 토큰 수. 넘으면 그 1분 동안 그 주소는 어떤 토큰도 쓰지 못한다. 기본 20 */
  missesPerMinute?: number
}

/** 공유 토큰 추측 제한의 시간 창 */
export const GUESS_WINDOW_MS = 60_000

/** 공유 쿠키 값을 토큰 목록으로 읽는다. 형식이 다른 조각은 버린다. */
export function readShareCookie(value: string | undefined): string[] {
  if (!value || value.length > SHARE_COOKIE_TOKENS * 50) return []
  return [...new Set(value.split('.').filter((t) => LINK_TOKEN.test(t)))].slice(0, SHARE_COOKIE_TOKENS)
}

/** 토큰 목록을 공유 쿠키 값으로. 앞이 최근이다. */
export const writeShareCookie = (tokens: readonly string[]) => [...new Set(tokens)].slice(0, SHARE_COOKIE_TOKENS).join('.')

/**
 * 공유 링크와 회수(M3-11). 링크 토큰은 해시로만 저장하고 찾는다.
 * 확인과 쓰기가 함께 필요한 동작(들어오기의 회수 확인, 폐기)은 한 트랜잭션으로 한다.
 */
export class SharingService implements SharingHooks {
  readonly db: DatabaseSync
  readonly now: () => number
  readonly #q
  readonly missesPerMinute: number
  /**
   * 주소마다 이번 시간 창에 들어온 서로 다른 모르는 토큰. 같은 토큰을 다시 보내도(한 요청에서 쿠키를 두 번 읽는 경우 포함)
   * 한 번만 센다. 같은 값을 다시 맞춰 보는 것은 추측이 늘지 않기 때문이다.
   */
  readonly #misses = new Map<string, { start: number; tokens: Set<string> }>()

  constructor(options: SharingServiceOptions) {
    this.db = options.db
    this.now = options.now ?? Date.now
    this.missesPerMinute = options.missesPerMinute ?? 20
    const db = this.db
    const notTrashed = 'NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = l.space_id)'
    this.#q = {
      known: db.prepare('SELECT 1 FROM share_links WHERE token_hash = ?'),
      byHash: db.prepare(`SELECT l.*, s.name AS space_name, ${notTrashed} AS live_space FROM share_links l
        JOIN spaces s ON s.id = l.space_id WHERE l.token_hash = ?`),
      activeRead: db.prepare(`SELECT l.* FROM share_links l WHERE l.token_hash = ? AND l.kind = 'read'
        AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?) AND ${notTrashed}`),
      link: db.prepare('SELECT * FROM share_links WHERE id = ? AND space_id = ?'),
      links: db.prepare('SELECT * FROM share_links WHERE space_id = ? ORDER BY created_at DESC, id LIMIT 200'),
      activeCount: db.prepare(`SELECT COUNT(*) AS n FROM share_links
        WHERE space_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`),
      insert: db.prepare(`INSERT INTO share_links (id, space_id, kind, token_hash, label, include_photos, include_underlay,
        include_memos, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      setExpiry: db.prepare('UPDATE share_links SET expires_at = ? WHERE id = ?'),
      setLabel: db.prepare('UPDATE share_links SET label = ? WHERE id = ?'),
      revoke: db.prepare('UPDATE share_links SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL'),
      joined: db.prepare(`SELECT j.user_id, j.joined_at, u.name, m.role, b.user_id IS NOT NULL AS blocked FROM share_joins j
        JOIN users u ON u.id = j.user_id
        LEFT JOIN members m ON m.space_id = j.space_id AND m.user_id = j.user_id
        LEFT JOIN share_blocks b ON b.space_id = j.space_id AND b.user_id = j.user_id
        WHERE j.link_id = ? ORDER BY j.joined_at, j.user_id`),
      joinedMembers: db.prepare(`SELECT j.user_id, m.role FROM share_joins j
        JOIN members m ON m.space_id = j.space_id AND m.user_id = j.user_id WHERE j.link_id = ? ORDER BY j.user_id`),
      memberRole: db.prepare('SELECT role FROM members WHERE space_id = ? AND user_id = ?'),
      insertMember: db.prepare(`INSERT INTO members (space_id, user_id, role, joined_at) VALUES (?, ?, 'writer', ?)`),
      upsertJoin: db.prepare(`INSERT INTO share_joins (space_id, user_id, link_id, joined_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (space_id, user_id) DO UPDATE SET link_id = excluded.link_id, joined_at = excluded.joined_at`),
      blocked: db.prepare('SELECT 1 FROM share_blocks WHERE space_id = ? AND user_id = ?'),
      // 없는 사용자 id로는 막지 않는다(외래 키). 내보내기는 그때 NOT_FOUND다.
      block: db.prepare(`INSERT INTO share_blocks (space_id, user_id, blocked_at, blocked_by)
        SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?) ON CONFLICT DO NOTHING`),
      unblock: db.prepare('DELETE FROM share_blocks WHERE space_id = ? AND user_id = ?'),
      blocks: db.prepare(`SELECT b.user_id, b.blocked_at, b.blocked_by, u.name FROM share_blocks b JOIN users u ON u.id = b.user_id
        WHERE b.space_id = ? ORDER BY b.blocked_at, b.user_id`),
    }
  }

  #toLink(row: LinkRow): ShareLink {
    if (row.kind !== 'read' && row.kind !== 'write') throw new Error('DB의 링크 종류가 잘못되었다')
    return {
      id: row.id, spaceId: row.space_id, kind: row.kind, label: row.label,
      options: { photos: row.include_photos === 1, underlay: row.include_underlay === 1, memos: row.include_memos === 1 },
      createdAt: row.created_at, createdBy: row.created_by, expiresAt: row.expires_at, revokedAt: row.revoked_at,
      status: linkStatus({ revokedAt: row.revoked_at, expiresAt: row.expires_at }, this.now()),
    }
  }

  /**
   * 토큰 추측 제한(M3-11 기준 7). 열기 본문이든 쿠키든 토큰을 찾기 전에 여기를 거친다.
   * 있는 링크(폐기·만료 포함)의 토큰만 남기고, 모르는 토큰은 주소의 시도 수로 센다.
   * 이 주소가 한도를 넘었으면 null이다. 그동안은 맞는 토큰도 찾아 주지 않아 맞췄는지 알 수 없다.
   */
  screen(tokens: readonly string[], address: string): string[] | null {
    const t = this.now()
    let entry = this.#misses.get(address)
    if (!entry || t - entry.start >= GUESS_WINDOW_MS) {
      if (this.#misses.size > 10_000) for (const [k, v] of this.#misses) if (t - v.start >= GUESS_WINDOW_MS) this.#misses.delete(k)
      entry = { start: t, tokens: new Set() }
      this.#misses.set(address, entry)
    }
    if (entry.tokens.size > this.missesPerMinute) return null
    const known: string[] = []
    for (const token of tokens) {
      if (entry.tokens.has(token)) continue
      if (!LINK_TOKEN.test(token) || !this.#q.known.get(hashToken(token))) entry.tokens.add(token.slice(0, 64))
      else known.push(token)
    }
    return entry.tokens.size > this.missesPerMinute ? null : known
  }

  // ---- createServerApp이 부르는 자리(SharingHooks)

  async passes(cookie: string | undefined, address: string): Promise<readonly LinkPass[]> {
    const raw = readShareCookie(cookie)
    if (raw.length === 0) return []
    const tokens = this.screen(raw, address) ?? []
    if (tokens.length === 0) return []
    const now = this.now()
    const passes: LinkPass[] = []
    for (const token of tokens) {
      const row = this.#q.activeRead.get(hashToken(token), now) as LinkRow | undefined
      if (!row) continue
      const link = this.#toLink(row)
      passes.push({ linkId: link.id, spaceId: link.spaceId, options: link.options })
    }
    return passes
  }

  async revokeMember(spaceId: string, userId: string, by: string, remove: () => Promise<MemberChange>): Promise<MemberChange> {
    // 스스로를 내보내는 것은 나가기와 같다. 막지 않는다.
    if (userId === by) return remove()
    // 먼저 막고 내보낸다. 그 사이에 같은 사람이 링크로 들어오려 해도 막혀 있다.
    const added = Number(this.#q.block.run(spaceId, userId, this.now(), by, userId).changes) > 0
    const result = await remove()
    if (result !== 'OK' && added) this.#q.unblock.run(spaceId, userId)
    return result
  }

  // ---- 소유자

  createLink(spaceId: string, input: NewLink, by: string): { link: ShareLink; token: string } {
    const now = this.now()
    const options: ShareOptions = { ...DEFAULT_SHARE_OPTIONS, ...input.options }
    if (input.kind === 'write' && (options.photos || options.underlay || options.memos)) {
      throw new ShareError('INVALID', '쓰기 링크로 들어온 사람은 모두 봅니다. 포함할 것은 읽기 링크에서만 고릅니다')
    }
    const expiresAt = input.expiresAt ?? null
    this.#checkExpiry(expiresAt, now)
    const label = input.label?.trim() || null
    const token = newToken()
    const id = newId()
    transaction(this.db, () => {
      const { n } = this.#q.activeCount.get(spaceId, now) as { n: number }
      if (n >= LINK_LIMITS.activePerSpace) throw new ShareError('TOO_MANY', '살아 있는 링크가 너무 많습니다')
      this.#q.insert.run(id, spaceId, input.kind, hashToken(token), label,
        Number(options.photos), Number(options.underlay), Number(options.memos), by, now, expiresAt)
    })
    return { link: this.#link(spaceId, id)!, token }
  }

  #checkExpiry(expiresAt: number | null, now: number) {
    if (expiresAt === null) return
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + LINK_LIMITS.maxLifetimeMs) {
      throw new ShareError('INVALID', '만료일이 잘못되었습니다')
    }
  }

  #link(spaceId: string, linkId: string): ShareLink | null {
    const row = this.#q.link.get(linkId, spaceId) as LinkRow | undefined
    return row ? this.#toLink(row) : null
  }

  listLinks(spaceId: string): ShareLinkInfo[] {
    return (this.#q.links.all(spaceId) as unknown as LinkRow[]).map((row) => {
      const link = this.#toLink(row)
      return link.kind === 'write' ? { ...link, joined: this.#joined(link.id) } : link
    })
  }

  #joined(linkId: string): LinkJoin[] {
    type Row = { user_id: string; joined_at: number; name: string | null; role: string | null; blocked: number }
    return (this.#q.joined.all(linkId) as Row[]).map((r) => ({
      userId: r.user_id, name: r.name, joinedAt: r.joined_at, role: isRole(r.role) ? r.role : null, blocked: r.blocked === 1,
    }))
  }

  /** 만료일과 이름을 바꾼다. 폐기한 링크는 GONE이다. 만료된 링크도 만료일을 늦춰 다시 살릴 수 있다. */
  updateLink(spaceId: string, linkId: string, input: { expiresAt?: number | null; label?: string | null }): ShareLink {
    const now = this.now()
    if (input.expiresAt !== undefined) this.#checkExpiry(input.expiresAt, now)
    transaction(this.db, () => {
      const link = this.#link(spaceId, linkId)
      if (!link) throw new ShareError('NOT_FOUND', '링크가 없습니다')
      if (link.revokedAt !== null) throw new ShareError('GONE', '폐기한 링크입니다')
      if (input.expiresAt !== undefined) {
        // 만료된 링크를 다시 살리면 살아 있는 링크 수가 는다.
        if (link.status === 'expired') {
          const { n } = this.#q.activeCount.get(spaceId, now) as { n: number }
          if (n >= LINK_LIMITS.activePerSpace) throw new ShareError('TOO_MANY', '살아 있는 링크가 너무 많습니다')
        }
        this.#q.setExpiry.run(input.expiresAt, linkId)
      }
      if (input.label !== undefined) this.#q.setLabel.run(input.label?.trim() || null, linkId)
    })
    return this.#link(spaceId, linkId)!
  }

  /**
   * 링크를 폐기한다. 새 참여와 읽기가 다음 요청부터 막힌다.
   * 쓰기 링크에서 removeJoined면 이 링크로 들어온 구성원을 회수한다(막고 remove로 내보낸다). 소유자가 된 사람은 남긴다.
   * 이미 폐기한 링크에 다시 불러 내보내기만 할 수도 있다.
   */
  async revokeLink(
    spaceId: string, linkId: string, by: string, removeJoined: boolean, remove: (userId: string) => Promise<MemberChange>,
  ): Promise<RevokeResult> {
    const targets = transaction(this.db, () => {
      const link = this.#link(spaceId, linkId)
      if (!link) throw new ShareError('NOT_FOUND', '링크가 없습니다')
      this.#q.revoke.run(this.now(), by, linkId)
      if (link.kind !== 'write' || !removeJoined) return []
      return this.#q.joinedMembers.all(linkId) as { user_id: string; role: string }[]
    })
    const removed: string[] = []
    const kept: string[] = []
    for (const target of targets) {
      if (target.role === 'owner' || target.user_id === by) {
        kept.push(target.user_id)
        continue
      }
      const result = await this.revokeMember(spaceId, target.user_id, by, () => remove(target.user_id))
      if (result === 'OK') removed.push(target.user_id)
    }
    return { link: this.#link(spaceId, linkId)!, removed, kept }
  }

  listBlocks(spaceId: string): ShareBlock[] {
    type Row = { user_id: string; blocked_at: number; blocked_by: string | null; name: string | null }
    return (this.#q.blocks.all(spaceId) as Row[]).map((r) => ({
      userId: r.user_id, name: r.name, blockedAt: r.blocked_at, blockedBy: r.blocked_by,
    }))
  }

  /** 회수한 사람을 다시 허용한다(M3-11 기준 5). 다시 들어오려면 살아 있는 쓰기 링크를 다시 열어야 한다. */
  unblock(spaceId: string, userId: string): boolean {
    return Number(this.#q.unblock.run(spaceId, userId).changes) > 0
  }

  // ---- 받은 사람

  /**
   * 링크를 연다. 모르는 토큰은 NOT_FOUND, 폐기했거나 만료된 링크는 GONE, 휴지통에 든 공간은 NOT_FOUND다.
   * 쓰기 링크는 로그인했으면 바로 들어온다. 회수된 사람은 REVOKED다.
   */
  open(token: string, userId: string | null): OpenResult {
    if (!LINK_TOKEN.test(token)) throw new ShareError('NOT_FOUND', '링크가 없습니다')
    const row = this.#q.byHash.get(hashToken(token)) as (LinkRow & { space_name: string; live_space: number }) | undefined
    if (!row || row.live_space !== 1) throw new ShareError('NOT_FOUND', '링크가 없습니다')
    const link = this.#toLink(row)
    if (link.status !== 'active') throw new ShareError('GONE', '폐기했거나 만료된 링크입니다')
    if (link.kind === 'read') return { kind: 'read', link, spaceName: row.space_name }
    if (userId === null) return { kind: 'write', signedIn: false }
    return { kind: 'write', signedIn: true, ...this.join(token, userId) }
  }

  /** 쓰기 링크로 구성원이 된다. 이미 구성원이면 역할을 바꾸지 않는다. 확인과 넣기는 한 트랜잭션이다. */
  join(token: string, userId: string): { spaceId: string; spaceName: string; role: Role } {
    if (!LINK_TOKEN.test(token)) throw new ShareError('NOT_FOUND', '링크가 없습니다')
    return transaction(this.db, () => {
      const row = this.#q.byHash.get(hashToken(token)) as (LinkRow & { space_name: string; live_space: number }) | undefined
      if (!row || row.live_space !== 1 || row.kind !== 'write') throw new ShareError('NOT_FOUND', '링크가 없습니다')
      const link = this.#toLink(row)
      if (link.status !== 'active') throw new ShareError('GONE', '폐기했거나 만료된 링크입니다')
      const result = { spaceId: link.spaceId, spaceName: row.space_name }
      const current = this.#q.memberRole.get(link.spaceId, userId) as { role: string } | undefined
      if (current && isRole(current.role)) return { ...result, role: current.role }
      if (this.#q.blocked.get(link.spaceId, userId)) throw new ShareError('REVOKED', '이 공간에서 권한이 회수되었습니다')
      const now = this.now()
      this.#q.insertMember.run(link.spaceId, userId, now)
      this.#q.upsertJoin.run(link.spaceId, userId, link.id, now)
      return { ...result, role: 'writer' as const }
    })
  }

  /** 쿠키의 토큰이 지금 살아 있는 쓰기 링크인지(로그인 뒤 들어오기를 기다리는 것) */
  pendingWrite(token: string): boolean {
    const row = this.#q.byHash.get(hashToken(token)) as (LinkRow & { live_space: number }) | undefined
    return !!row && row.kind === 'write' && row.live_space === 1 && this.#toLink(row).status === 'active'
  }

  /** 쿠키의 읽기 링크 토큰 중 살아 있는 것과 그 공간 이름 */
  readLinks(tokens: readonly string[]): { token: string; spaceId: string; spaceName: string; options: ShareOptions }[] {
    const found = []
    for (const token of tokens) {
      const row = this.#q.byHash.get(hashToken(token)) as (LinkRow & { space_name: string; live_space: number }) | undefined
      if (!row || row.kind !== 'read' || row.live_space !== 1) continue
      const link = this.#toLink(row)
      if (link.status === 'active') found.push({ token, spaceId: link.spaceId, spaceName: row.space_name, options: link.options })
    }
    return found
  }
}
