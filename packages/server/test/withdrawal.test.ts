import { MAIN_BRANCH } from '@home-renderer/history/core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAgentTokenStore } from '../src/agents/tokens.ts'
import { createHistoryStores } from '../src/history/store.ts'
import { SpaceTrash, SPACE_GRACE_MS } from '../src/history/trash.ts'
import { Browser, closed, fixture, startServer, type Harness } from './helpers.ts'

const DAY = 24 * 60 * 60 * 1000

let h: Harness
beforeEach(async () => {
  h = await startServer({ live: () => {} })
})
afterEach(async () => {
  await h.close()
})

const trash = () => new SpaceTrash({ db: h.store.db, now: () => h.clock.now })

/** 공간에 커밋 하나. 정리가 불변 커밋까지 지우는지 보려고 둔다 */
async function addCommit(spaceId: string, userId: string) {
  await createHistoryStores(h.store.db).forSpace(spaceId).append({
    branchId: MAIN_BRANCH, expectedHead: null, requestId: `r-${spaceId}`,
    commits: [{ author: { userId, name: null }, coAuthors: [], message: '첫', kind: 'commit', scene: homeScene }],
  })
}

const token = (userId: string) => createAgentTokenStore(h.store.db).create(userId, {
  name: '노트북', homes: 'all', access: 'write', photos: false, library: 'none', expiresAt: h.clock.now + 30 * DAY,
}, h.clock.now)!

/** 정리가 user_id 행을 모두 지워야 하는 표 */
const USER_TABLES = [
  'members', 'share_joins', 'share_blocks', 'agent_tokens', 'agent_requests', 'library_items', 'library_images',
  'space_moves', 'sessions', 'user_withdrawals', 'ai_jobs', 'ai_inputs', 'ai_ledger', 'ai_reservations',
  'product_imports',
]

/** 정리가 지워야 하는 개인 행을 표마다 하나씩 넣는다. sole은 혼자 소유한 공간, shared는 남의 공간이다 */
function seedPersonalRows(userId: string, sole: string, shared: string) {
  const db = h.store.db
  const hash = 'a'.repeat(64)
  db.prepare(`INSERT INTO images (hash, type, size, width, height, created_at) VALUES (?, 'image/png', 1, 1, 1, 1)`).run(hash)
  db.prepare('INSERT INTO space_images (space_id, hash, added_at) VALUES (?, ?, 1)').run(sole, hash)
  db.prepare('INSERT INTO library_images (user_id, hash, added_at) VALUES (?, ?, 1)').run(userId, hash)
  db.prepare(`INSERT INTO share_links (id, space_id, kind, token_hash, created_by, created_at) VALUES ('l-sole', ?, 'read', 'h-sole', ?, 1)`)
    .run(sole, userId)
  db.prepare(`INSERT INTO share_links (id, space_id, kind, token_hash, created_at) VALUES ('l-shared', ?, 'write', 'h-shared', 1)`).run(shared)
  db.prepare(`INSERT INTO share_joins (space_id, user_id, link_id, joined_at) VALUES (?, ?, 'l-shared', 1)`).run(shared, userId)
  db.prepare('INSERT INTO share_blocks (space_id, user_id, blocked_at) VALUES (?, ?, 1)').run(shared, userId)
  db.prepare(`INSERT INTO agent_requests (user_id, agent, request_id, fingerprint, reply, created_at) VALUES (?, 'a', 'r', 'f', '{}', 1)`)
    .run(userId)
  db.prepare(`INSERT INTO space_moves (user_id, request_id, space_id, state, created_at) VALUES (?, 'mv', ?, 'pending', 1)`)
    .run(userId, shared)
  // AI(M4-3): 남의 공간에서 한 작업과 이 기기의 집 작업, 그 입력, 장부와 예약
  for (const [id, space] of [['job-shared', shared], ['job-local', null]] as const) {
    db.prepare(`INSERT INTO ai_jobs (id, user_id, space_id, feature, model, reuse_key, request, state, max_micro, result, created_at, finished_at)
      VALUES (?, ?, ?, 'TEST', 'm', 'k', '{}', 'done', 1, '{"suggestion":"secret-result"}', 1, 1)`).run(id, userId, space)
  }
  db.prepare(`INSERT INTO ai_inputs (id, user_id, hash, type, size, width, height, created_at) VALUES ('in-1', ?, ?, 'image/png', 1, 1, 1, 1)`).run(userId, hash)
  db.prepare(`INSERT INTO ai_ledger (job_id, user_id, feature, model, calls, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens,
    cost_micro, uncertain, price_version, at) VALUES ('job-shared', ?, 'TEST', 'm', 1, 1, 1, 0, 0, 123, 0, 'v', 1)`).run(userId)
  db.prepare(`INSERT INTO ai_reservations (job_id, user_id, feature, model, micro, created_at) VALUES ('job-x', ?, 'TEST', 'm', 7, 1)`).run(userId)
  // 상품 주소 가져오기 기록(M4-12)
  db.prepare(`INSERT INTO product_imports (user_id, kind, domain, result, at) VALUES (?, 'import', 'shop.example', 'OK_JSON_LD', 1)`).run(userId)
}

/** DB의 모든 표를 문자열로 */
function dumpDatabase(): string {
  const db = h.store.db
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]
  return tables.map(({ name }) => `${name}:${JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())}`).join('\n')
}

describe('탈퇴 미리보기(A안)', () => {
  it('혼자 소유한 공간, 휴지통의 공간, 남는 공간, 라이브러리와 토큰 수를 보여 준다', async () => {
    const f = await fixture(h)
    const shared = (await f.writer.request('POST', '/api/spaces', { json: { name: '함께 집' } })).data.id as string
    await h.store.addMember({ spaceId: shared, userId: f.ids.owner, role: 'owner', now: h.clock.now })
    const trashed = (await f.owner.request('POST', '/api/spaces', { json: { name: '버린 집' } })).data.id as string
    trash().trash(trashed, f.ids.owner)
    h.store.db.prepare(`INSERT INTO library_items (user_id, item_id, revision, updated_at, body) VALUES (?, 'i1', 'r1', 1, '{}')`).run(f.ids.owner)
    token(f.ids.owner)

    const res = await f.owner.get('/api/me/withdrawal')
    expect(res.status).toBe(200)
    expect(res.data.notice).toBeNull()
    expect(res.data.preview).toEqual({
      graceMs: SPACE_GRACE_MS,
      purgeAfter: h.clock.now + SPACE_GRACE_MS,
      deleting: [{ id: f.spaceId, name: '우리 집', memberCount: 2 }],
      trashed: [{ id: trashed, name: '버린 집', purgeAfter: h.clock.now + SPACE_GRACE_MS }],
      leaving: [{ id: shared, name: '함께 집', role: 'owner' }],
      libraryItems: 1,
      agentTokens: 1,
    })
    // 아무것도 바뀌지 않는다.
    expect((await f.writer.get(`/api/spaces/${f.spaceId}`)).status).toBe(200)
  })

  it('공동 소유자가 탈퇴 중이면 그 공간은 남는 공간이 아니라 지울 공간이다', async () => {
    const f = await fixture(h)
    await f.owner.request('PATCH', `/api/spaces/${f.spaceId}/members/${f.ids.writer}`, { json: { role: 'owner' } })
    expect((await f.owner.get('/api/me/withdrawal')).data.preview).toMatchObject({
      deleting: [], leaving: [{ id: f.spaceId, name: '우리 집', role: 'owner' }],
    })
    await f.writer.request('DELETE', '/api/me')
    expect((await f.owner.get('/api/me/withdrawal')).data.preview).toMatchObject({
      deleting: [{ id: f.spaceId, name: '우리 집', memberCount: 2 }], leaving: [],
    })
  })
})

describe('탈퇴 요청(A안)', () => {
  it('세션, 토큰, 구성원 역할을 바로 끊고 혼자 소유한 공간의 삭제를 예약한다. 개인정보는 유예 동안 남는다', async () => {
    const f = await fixture(h)
    const phone = new Browser(h)
    await phone.login('owner')
    const agent = token(f.ids.owner)
    const res = await f.owner.request('DELETE', '/api/me')
    expect(res.status).toBe(200)
    expect(res.data).toEqual({ purgeAfter: h.clock.now + SPACE_GRACE_MS, spaceIds: [f.spaceId] })
    expect(f.owner.cookies.size).toBe(0)
    expect(await f.owner.me()).toBeNull()
    expect(await phone.me()).toBeNull()
    expect(createAgentTokenStore(h.store.db).verify(agent.secret, h.clock.now)).toBeNull()
    // 공간은 다른 구성원에게도 없는 공간처럼 보인다.
    expect((await f.writer.get(`/api/spaces/${f.spaceId}`)).status).toBe(404)
    expect(await h.store.memberRole(f.spaceId, f.ids.owner)).toBeNull()
    // 유예 동안 이름과 이메일은 남는다(취소할 수 있어야 한다).
    expect(await h.store.getUser(f.ids.owner)).toMatchObject({ name: 'owner', email: 'owner@example.com', deletedAt: null })
    // 공간 휴지통의 정리는 탈퇴로 예약한 공간을 지우지 않는다.
    h.clock.now += SPACE_GRACE_MS + 1
    expect(trash().purgeExpired()).toEqual([])
  })

  it('공동 소유 공간은 지우지 않고, 탈퇴 중인 소유자는 남은 소유자를 대신하지 못한다', async () => {
    const f = await fixture(h)
    const base = `/api/spaces/${f.spaceId}`
    await f.owner.request('PATCH', `${base}/members/${f.ids.writer}`, { json: { role: 'owner' } })
    const res = await f.owner.request('DELETE', '/api/me')
    expect(res.data.spaceIds).toEqual([])
    expect((await f.writer.get(base)).status).toBe(200)
    const members = (await f.writer.get(`${base}/members`)).data.members
    expect(members.find((m: { userId: string }) => m.userId === f.ids.owner)).toMatchObject({ withdrawing: true })
    // 남은 활동 중인 소유자는 writer 하나라 나가거나 낮출 수 없다.
    expect((await f.writer.request('POST', `${base}/leave`)).status).toBe(409)
    expect((await f.writer.request('PATCH', `${base}/members/${f.ids.writer}`, { json: { role: 'writer' } })).status).toBe(409)
    // 탈퇴 중인 구성원도 소유자가 역할을 바꾸거나 내보낼 수 있다.
    expect((await f.writer.request('PATCH', `${base}/members/${f.ids.owner}`, { json: { role: 'writer' } })).status).toBe(204)
    expect((await f.writer.request('DELETE', `${base}/members/${f.ids.owner}`)).status).toBe(204)
    expect((await h.store.listMembers(f.spaceId)).map((m) => m.userId)).not.toContain(f.ids.owner)
    // 탈퇴 중인 사람은 쓰기 링크 등으로 새로 들어오지 못한다.
    const other = (await f.writer.request('POST', '/api/spaces', { json: { name: '새 집' } })).data.id as string
    expect(await h.store.addMember({ spaceId: other, userId: f.ids.owner, role: 'writer', now: h.clock.now })).toBeNull()
  })

  it('탈퇴한 사람의 연결과, 삭제를 예약한 공간의 다른 구성원 연결을 닫는다', async () => {
    const f = await fixture(h)
    const path = `/api/spaces/${f.spaceId}/branches/main/live`
    const mine = await f.owner.connect(path)
    const theirs = await f.writer.connect(path)
    if (!('socket' in mine) || !('socket' in theirs)) throw new Error('열리지 않았다')
    const closes = [closed(mine.socket), closed(theirs.socket)]
    await f.owner.request('DELETE', '/api/me')
    expect((await Promise.all(closes)).map((c) => c.code)).toEqual([4403, 4403])
  })
})

describe('유예 안에 다시 로그인(A안)', () => {
  it('탈퇴와 삭제 예약을 취소하고 안내를 남긴다. 따로 휴지통에 넣은 공간은 그대로다', async () => {
    const f = await fixture(h)
    const kept = (await f.owner.request('POST', '/api/spaces', { json: { name: '버린 집' } })).data.id as string
    trash().trash(kept, f.ids.owner)
    const agent = token(f.ids.owner)
    const requested = h.clock.now
    await f.owner.request('DELETE', '/api/me')
    h.clock.now += SPACE_GRACE_MS - 1
    await f.owner.login('owner')
    expect((await f.owner.me())!.id).toBe(f.ids.owner)
    expect((await f.writer.get(`/api/spaces/${f.spaceId}`)).status).toBe(200)
    expect((await f.owner.get('/api/spaces')).data.spaces.map((s: { id: string }) => s.id)).toEqual([f.spaceId])
    expect(trash().contains(kept)).toBe(true)
    expect(createAgentTokenStore(h.store.db).verify(agent.secret, h.clock.now)).not.toBeNull()

    const notice = (await f.owner.get('/api/me/withdrawal')).data.notice
    expect(notice).toEqual({ requestedAt: requested, cancelledAt: h.clock.now, restored: [{ id: f.spaceId, name: '우리 집' }] })
    expect((await f.owner.request('DELETE', '/api/me/withdrawal/notice')).status).toBe(204)
    expect((await f.owner.get('/api/me/withdrawal')).data.notice).toBeNull()
    // 취소된 탈퇴는 정리하지 않는다.
    h.clock.now += 10 * SPACE_GRACE_MS
    expect(await h.store.finishWithdrawals(h.clock.now)).toEqual([])
    expect(await h.store.getUser(f.ids.owner)).toMatchObject({ name: 'owner', deletedAt: null })
  })

  it('함께 소유한 사람이 모두 탈퇴 중이면, 먼저 취소한 사람이 공간을 되찾는다', async () => {
    const f = await fixture(h)
    const base = `/api/spaces/${f.spaceId}`
    await f.owner.request('PATCH', `${base}/members/${f.ids.writer}`, { json: { role: 'owner' } })
    expect((await f.owner.request('DELETE', '/api/me')).data.spaceIds).toEqual([])
    // writer가 탈퇴하면 활동 중인 소유자가 없으므로 삭제를 예약한다.
    expect((await f.writer.request('DELETE', '/api/me')).data.spaceIds).toEqual([f.spaceId])
    expect((await f.reader.get(base)).status).toBe(404)
    await f.owner.login('owner')
    expect((await f.reader.get(base)).status).toBe(200)
    // writer의 유예가 끝나도 owner가 있으므로 공간은 남고 writer만 빠진다.
    h.clock.now += SPACE_GRACE_MS
    expect(await h.store.finishWithdrawals(h.clock.now)).toEqual([f.ids.writer])
    // 세션은 30일보다 먼저 끝나므로 저장소로 본다.
    expect(await h.store.memberRole(f.spaceId, f.ids.reader)).toBe('reader')
    expect((await h.store.listMembers(f.spaceId)).map((m) => m.userId)).toEqual([f.ids.owner, f.ids.reader])
  })
})

describe('유예 뒤 정리(A안)', () => {
  it('함께 소유한 사람이 모두 탈퇴 중이면 먼저 끝나는 사람의 정리는 공간을 지우지 않는다', async () => {
    const f = await fixture(h)
    const base = `/api/spaces/${f.spaceId}`
    await f.owner.request('PATCH', `${base}/members/${f.ids.writer}`, { json: { role: 'owner' } })
    await f.owner.request('DELETE', '/api/me')
    h.clock.now += DAY
    expect((await f.writer.request('DELETE', '/api/me')).data.spaceIds).toEqual([f.spaceId])
    h.clock.now += SPACE_GRACE_MS - DAY
    expect(await h.store.finishWithdrawals(h.clock.now)).toEqual([f.ids.owner])
    expect(h.store.db.prepare('SELECT id FROM spaces WHERE id = ?').get(f.spaceId)).toBeDefined()
    // 남은 사람이 유예 안에 돌아오면 소유자로 되찾고 다른 구성원 역할도 그대로다.
    await f.writer.login('writer')
    expect((await f.writer.get(base)).data).toMatchObject({ role: 'owner' })
    expect(await h.store.memberRole(f.spaceId, f.ids.reader)).toBe('reader')
    expect((await h.store.listMembers(f.spaceId)).map((m) => m.userId)).toEqual([f.ids.writer, f.ids.reader])
  })

  it('개인정보와 혼자 소유한 공간을 지우고, 다른 공간의 기록은 남기며 두 번 돌아도 같다', async () => {
    const f = await fixture(h)
    const ownerId = f.ids.owner
    const shared = (await f.writer.request('POST', '/api/spaces', { json: { name: '함께 집' } })).data.id as string
    await h.store.addMember({ spaceId: shared, userId: ownerId, role: 'writer', now: h.clock.now })
    await h.memos.storeFor({ kind: 'user', userId: ownerId, sessionId: '' })
      .create({ id: 'memo-1', homeId: shared, target: { kind: 'home' }, place: null, text: '메모' })
    await addCommit(f.spaceId, ownerId)
    await addCommit(shared, ownerId)
    const extra = (await f.owner.request('POST', '/api/spaces', { json: { name: '버린 집' } })).data.id as string
    trash().trash(extra, ownerId)
    h.store.db.prepare(`INSERT INTO library_items (user_id, item_id, revision, updated_at, body) VALUES (?, 'i1', 'r1', 1, '{}')`).run(ownerId)
    token(ownerId)
    seedPersonalRows(ownerId, f.spaceId, shared)

    await f.owner.request('DELETE', '/api/me')
    h.clock.now += SPACE_GRACE_MS - 1
    expect(await h.store.finishWithdrawals(h.clock.now)).toEqual([])
    h.clock.now += 1
    expect(await h.store.finishWithdrawals(h.clock.now)).toEqual([ownerId])
    expect(await h.store.finishWithdrawals(h.clock.now)).toEqual([])

    const db = h.store.db
    const count = (sql: string, ...args: string[]) => (db.prepare(sql).get(...args) as { n: number }).n
    expect(count('SELECT COUNT(*) AS n FROM spaces WHERE id IN (?, ?)', f.spaceId, extra)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM history_commits WHERE space_id = ?', f.spaceId)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM history_commits WHERE space_id = ?', shared)).toBe(1)
    for (const table of USER_TABLES) {
      expect(count(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`, ownerId), table).toBe(0)
    }
    // AI 결과는 지우고, 비용은 서버 전체 합계에 남기되 사람과의 연결만 끊는다.
    expect(dumpDatabase()).not.toContain('secret-result')
    expect(count('SELECT COALESCE(SUM(cost_micro), 0) AS n FROM ai_ledger WHERE user_id IS NULL')).toBe(123)
    expect(count('SELECT COALESCE(SUM(micro), 0) AS n FROM ai_reservations WHERE user_id IS NULL')).toBe(7)
    expect(await h.store.getUser(ownerId)).toMatchObject({ id: ownerId, name: null, email: null })
    expect((await h.store.getUser(ownerId))!.deletedAt).toBe(h.clock.now)
    // DB 어디에도 이메일과 이름, 지운 공간 id가 남지 않는다(메모, 링크, 이미지 연결, 휴지통 행 포함).
    const dump = dumpDatabase()
    expect(dump).not.toContain('owner@example.com')
    // 이름과 sub는 'owner'이고 역할 값도 'owner'라 전체 덤프 대신 users 표에서 본다. 다른 표는 이름을 두지 않는다.
    expect(JSON.stringify(db.prepare('SELECT * FROM users').all())).not.toContain('"owner"')
    expect(dump).not.toContain(f.spaceId)
    expect(dump).not.toContain(extra)
    // 다른 공간의 메모는 남고 작성자는 '탈퇴한 사용자'(이름 null)다.
    expect(await h.store.displayNames([ownerId])).toEqual(new Map([[ownerId, null]]))
    expect(count('SELECT COUNT(*) AS n FROM memos WHERE id = ?', 'memo-1')).toBe(1)

    // 같은 계정으로 다시 가입하면 새 사용자다.
    const again = new Browser(h)
    await again.login('owner')
    expect((await again.me())!.id).not.toBe(ownerId)
    expect((await again.get(`/api/spaces/${shared}`)).status).toBe(404)
  })

  it('정리 작업 전에 유예가 지난 뒤 로그인하면 정리를 끝내고 새 사용자로 들어온다', async () => {
    const f = await fixture(h)
    await f.owner.request('DELETE', '/api/me')
    h.clock.now += SPACE_GRACE_MS
    await f.owner.login('owner')
    const me = await f.owner.me()
    expect(me!.id).not.toBe(f.ids.owner)
    expect((await h.store.getUser(f.ids.owner))!.deletedAt).not.toBeNull()
    expect((await f.owner.get('/api/spaces')).data.spaces).toEqual([])
    expect((await f.writer.get(`/api/spaces/${f.spaceId}`)).status).toBe(404)
    expect(await h.store.finishWithdrawals(h.clock.now)).toEqual([])
  })
})
