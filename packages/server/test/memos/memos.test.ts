import type { Memo, MemoStore, NewMemo } from '@home-renderer/memo/core'
import { MemoError } from '@home-renderer/memo/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { createHttpMemoStore } from '../../src/memos/client.ts'
import { MemoHub } from '../../src/memos/hub.ts'
import { createMemoService } from '../../src/memos/routes.ts'
import { createServerMemoStore, DELETED_AUTHOR_NAME, MEMO_SPACE_LIMIT, UNNAMED_AUTHOR_NAME } from '../../src/memos/store.ts'
import { createSqliteStore, type SqliteStore } from '../../src/sqlite-store.ts'
import { Browser, closed, fixture, partialRequest, startServer, type Harness } from '../helpers.ts'
import { addSpace, connectAs, fetchAs, httpStore, until } from './helpers.ts'

const place = (label = '소파', x = 100): NonNullable<NewMemo['place']> =>
  ({ levelId: 'level', point: { x, y: 200 }, rooms: [{ id: 'room', name: '거실' }], label })
const memo = (id: string, homeId: string, override: Partial<NewMemo> = {}): NewMemo =>
  ({ id, homeId, target: { kind: 'placement', id: 'sofa' }, place: place(), text: '메모', ...override })

async function code(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => null, (e: unknown) => e)
  expect(error).toBeInstanceOf(MemoError)
  return (error as MemoError).code
}

/** 작업본(M3-7)이 있는 브랜치를 만든다. 메모는 이것으로 브랜치가 있는지와 작성 당시 번호를 안다. */
function addBranch(store: SqliteStore, spaceId: string, branchId: string, seq = 0, epoch = 1) {
  store.db.prepare(`INSERT INTO room_branches (space_id, branch_id, seq, epoch, log_floor, head, updated_at)
    VALUES (?, ?, ?, ?, 0, '{}', 0)`).run(spaceId, branchId, seq, epoch)
}

describe('HTTP 경로', () => {
  let h: Harness
  let f: Awaited<ReturnType<typeof fixture>>
  beforeEach(async () => {
    h = await startServer()
    f = await fixture(h)
  })
  afterEach(async () => {
    await h.close()
  })

  it('남의 메모 본문을 고치면 403 NOT_AUTHOR, 완료 처리는 된다', async () => {
    const res = await f.owner.request('POST', '/api/memos', { json: { memo: memo('m1', f.spaceId) } })
    expect(res.status).toBe(200)
    const edit = await f.writer.request('PATCH', '/api/memos/item?id=m1', { json: { patch: { text: '남이 고침' } } })
    expect({ status: edit.status, data: edit.data }).toEqual({ status: 403, data: { error: 'NOT_AUTHOR' } })
    const remove = await f.writer.request('DELETE', '/api/memos/item?id=m1')
    expect({ status: remove.status, data: remove.data }).toEqual({ status: 403, data: { error: 'NOT_AUTHOR' } })
    const done = await f.writer.request('POST', '/api/memos/item/done?id=m1', { json: { done: true } })
    expect(done.status).toBe(200)
    expect(done.data.memo).toMatchObject({ text: '메모', done: true })
    // 앱 쪽 구현은 메모 모듈의 FORBIDDEN으로 알린다.
    expect(await code(httpStore(h, f.writer, f.spaceId).update('m1', { text: '고침' }))).toBe('FORBIDDEN')
  })

  it('소유자는 남의 메모를 지울 수 있다', async () => {
    await f.writer.request('POST', '/api/memos', { json: { memo: memo('m1', f.spaceId) } })
    expect((await f.owner.request('DELETE', '/api/memos/item?id=m1')).status).toBe(204)
    expect((await f.writer.get('/api/memos/item?id=m1')).status).toBe(404)
  })

  it('작성자는 보낸 값이 아니라 로그인한 사람이다', async () => {
    const res = await f.writer.request('POST', '/api/memos', {
      json: { memo: { ...memo('m1', f.spaceId), author: { id: f.ids.owner, name: '소유자' }, origin: { branchId: 'x', commitId: 'c' } } },
    })
    expect(res.status).toBe(200)
    expect(res.data.memo).toMatchObject({ author: { id: f.ids.writer, name: 'writer' }, origin: { branchId: 'main', commitId: null } })
  })

  it('읽기 권한자와 구성원 아닌 사람에게 메모를 보이지 않고, 둘의 응답은 없는 메모와 같다', async () => {
    await f.owner.request('POST', '/api/memos', { json: { memo: memo('m1', f.spaceId) } })
    for (const who of [f.reader, f.outsider]) {
      expect((await who.get(`/api/memos?space=${f.spaceId}`)).data).toEqual({ memos: [] })
      expect((await who.get('/api/memos')).data).toEqual({ memos: [] })
      expect((await who.get('/api/memos/spaces')).data).toEqual({ spaces: [] })
      const hidden = await who.get('/api/memos/item?id=m1')
      const missing = await who.get('/api/memos/item?id=none')
      expect({ status: hidden.status, body: hidden.text }).toEqual({ status: missing.status, body: missing.text })
      expect(hidden.status).toBe(404)
      const patch = await who.request('PATCH', '/api/memos/item?id=m1', { json: { patch: { text: 'x' } } })
      expect(patch.status).toBe(404)
      expect((await who.request('DELETE', '/api/memos/item?id=m1')).status).toBe(204)
    }
    expect((await f.owner.get('/api/memos/item?id=m1')).data.memo.text).toBe('메모')
    expect((await f.reader.request('POST', '/api/memos', { json: { memo: memo('m2', f.spaceId) } })).data).toEqual({ error: 'FORBIDDEN' })
    expect((await f.outsider.request('POST', '/api/memos', { json: { memo: memo('m2', f.spaceId) } })).status).toBe(404)
    expect((await f.outsider.request('POST', '/api/memos', { json: { memo: memo('m2', 'no-such-space') } })).status).toBe(404)
    expect((await f.writer.get('/api/memos/spaces')).data).toEqual({ spaces: [f.spaceId] })
  })

  it('앱 쪽 구현은 지금 보는 브랜치(branchOf)를 화면이 넘긴 옛 origin보다 먼저 보낸다', async () => {
    addBranch(h.store, f.spaceId, 'b1')
    const store = httpStore(h, f.owner, f.spaceId, { branch: () => 'b1' })
    const saved = await store.create(memo('m1', f.spaceId, { origin: { branchId: 'main', commitId: null } }))
    expect(saved.origin).toEqual({ branchId: 'b1', commitId: null })
    const ghost = await f.owner.request('POST', '/api/memos', { json: { memo: memo('m2', f.spaceId), branch: 'ghost-branch' } })
    expect(ghost.data.memo.origin).toBeNull()
  })

  it('가져오기는 본문을 읽기 전에 공간 권한을 본다', async () => {
    const send = (who: Browser, space: string) => who.request('POST', `/api/memos/restore?space=${space}`, { body: '{깨진', contentType: 'application/json' })
    expect((await send(f.outsider, f.spaceId)).status).toBe(404)
    expect((await send(f.reader, f.spaceId)).status).toBe(403)
    expect((await send(f.writer, f.spaceId)).status).toBe(400)
    const other = await f.writer.request('POST', `/api/memos/restore?space=${f.spaceId}`, {
      json: { memos: [{ id: 'x', homeId: 'elsewhere', target: { kind: 'home' }, place: null, text: 't', done: false, author: null, origin: null, createdAt: 1, updatedAt: 1 }] },
    })
    expect(other.status).toBe(422)
  })

  it('가져오기는 본문을 받는 동시 수를 사람마다 묶는다(M3-18 보안)', async () => {
    const path = `/api/memos/restore?space=${f.spaceId}`
    const body = JSON.stringify({ memos: [] })
    const small = () => f.owner.request('POST', path, { json: { memos: [] } })
    // 본문을 다 보내지 않은 가져오기 둘이 자리를 잡고 있으면 셋째는 본문을 읽지 않고 429다.
    const held = [0, 1].map(() => partialRequest(f.owner, path, body.slice(0, 3), Buffer.byteLength(body)))
    let status = 0
    for (let i = 0; i < 200 && status !== 429; i++) status = (await small()).status
    expect(status).toBe(429)
    // 다른 사람은 받는다.
    expect((await f.writer.request('POST', path, { json: { memos: [] } })).status).toBe(200)
    held[0]!.finish(body.slice(3))
    expect((await held[0]!.response).status).toBe(200)
    held[1]!.abort()
    for (let i = 0; i < 200 && status !== 200; i++) status = (await small()).status
    expect(status).toBe(200)
  })

  it('앱 쪽 구현은 집 하나에 묶여, 같은 id가 다른 집에 있어도 그 집의 메모만 읽고 바꾼다', async () => {
    const mine = httpStore(h, f.owner, f.spaceId)
    await mine.create(memo('X', f.spaceId, { text: '우리 집' }))
    const theirs = (await f.outsider.request('POST', '/api/spaces', { json: { name: '남의 집' } })).data.id as string
    const other = httpStore(h, f.outsider, theirs)
    await other.create(memo('X', theirs, { text: '남의 집' }))
    await h.store.addMember({ spaceId: f.spaceId, userId: f.ids.outsider, role: 'writer', now: 0 })
    // 두 집을 모두 볼 수 있게 된 사람의 저장소도 자기 집의 X만 다룬다.
    expect((await other.list()).map((m) => m.text)).toEqual(['남의 집'])
    expect(await other.list({ homeId: f.spaceId })).toEqual([])
    expect((await other.setDone('X', true)).text).toBe('남의 집')
    expect((await other.setPlace('X', place('남의 위치'))).text).toBe('남의 집')
    expect((await other.update('X', { text: '남의 집 고침' })).homeId).toBe(theirs)
    expect(await mine.get('X')).toMatchObject({ text: '우리 집', done: false, place: place() })
    expect(await code(other.create(memo('Y', f.spaceId)))).toBe('INVALID')
    // id만 아는 요청에 집이 없으면 서버는 어느 집인지 짐작하지 않는다.
    expect((await f.outsider.request('POST', '/api/memos/item/done?id=X', { json: { done: false } })).status).toBe(422)
  })

  it('앱 쪽 가져오기는 다른 집의 메모가 섞이면 아무것도 넣지 않는다', async () => {
    const base: Memo = {
      id: 'r1', homeId: f.spaceId, target: { kind: 'home' }, place: null, text: '옛 메모', done: false,
      author: null, origin: null, createdAt: 1, updatedAt: 1,
    }
    const store = httpStore(h, f.owner, f.spaceId)
    expect(await code(store.restore([base, { ...base, id: 'r2', homeId: 'elsewhere' }]))).toBe('INVALID')
    expect(await store.list()).toEqual([])
  })

  it('긴 글과 기대 본문을 함께 보내도 받는다', async () => {
    const long = '가'.repeat(4000)
    const store = httpStore(h, f.owner, f.spaceId)
    await store.create(memo('m1', f.spaceId, { text: long }))
    const edited = await store.update('m1', { text: `${'나'.repeat(3999)}다` }, { text: long })
    expect(edited.text.length).toBe(4000)
  })

  it('잘못된 요청 본문은 422이고 아무것도 바꾸지 않는다', async () => {
    await f.owner.request('POST', '/api/memos', { json: { memo: memo('m1', f.spaceId) } })
    for (const json of [{ patch: { text: 1 } }, { patch: {}, expect: { text: 3 } }, { patch: { target: { kind: 'wall' } } }, { patch: {}, extra: 1 }]) {
      const res = await f.owner.request('PATCH', '/api/memos/item?id=m1', { json })
      expect(res.status, JSON.stringify(json)).toBe(422)
    }
    expect((await f.owner.request('POST', '/api/memos/item/done?id=m1', { json: { done: 'yes' } })).status).toBe(422)
    expect((await f.owner.get(`/api/memos/item?id=${'x'.repeat(201)}`)).status).toBe(422)
    expect((await f.owner.get('/api/memos/item?id=m1')).data.memo).toMatchObject({ text: '메모', done: false })
  })
})

describe('서버 저장소', () => {
  let store: SqliteStore
  let hub: MemoHub
  let owner: string
  let writer: string
  const SPACE = 'space-1'
  const as = (userId: string, branch = 'main', now = () => 1000) => createServerMemoStore({
    db: store.db, accounts: store, hub, now, principal: { kind: 'user', userId, sessionId: '' }, branchOf: () => branch,
  })
  beforeEach(async () => {
    store = createSqliteStore(':memory:')
    hub = new MemoHub()
    owner = (await store.upsertUser({ provider: 'fake', subject: 'o', email: null, name: '소유자' }, 0)).id
    writer = (await store.upsertUser({ provider: 'fake', subject: 'w', email: null, name: '쓰기' }, 0)).id
    await addSpace(store, SPACE, { [owner]: 'owner', [writer]: 'writer' })
  })
  afterEach(async () => {
    await store.close()
  })

  it('작성 당시 브랜치, 커밋, 방의 세대와 번호를 서버가 적는다', async () => {
    addBranch(store, SPACE, 'b1', 7, 2)
    const saved = await as(writer, 'b1').create(memo('m1', SPACE, { origin: { branchId: 'main', commitId: 'forged' } }))
    expect(saved.origin).toEqual({ branchId: 'b1', commitId: null })
    expect(store.db.prepare('SELECT origin_epoch, origin_seq FROM memos WHERE id = ?').get('m1')).toEqual({ origin_epoch: 2, origin_seq: 7 })
    // 커밋을 아는 구현(M3-10)을 끼우면 그 커밋을 적는다.
    const withCommit = createServerMemoStore({
      db: store.db, accounts: store, hub, principal: { kind: 'user', userId: writer, sessionId: '' },
      branches: { exists: () => true, origin: () => ({ commitId: 'c9', epoch: null, seq: null }) },
    })
    expect((await withCommit.create(memo('m2', SPACE))).origin).toEqual({ branchId: 'main', commitId: 'c9' })
  })

  it('탈퇴한 작성자는 "탈퇴한 사용자", 이름이 없는 사람은 "이름 없는 사용자"로 보인다', async () => {
    await as(writer).create(memo('m1', SPACE))
    const nameless = (await store.upsertUser({ provider: 'fake', subject: 'n', email: null, name: null }, 0)).id
    await store.addMember({ spaceId: SPACE, userId: nameless, role: 'writer', now: 0 })
    await as(nameless).create(memo('m2', SPACE))
    // 탈퇴는 유예(A안) 뒤 정리 작업이 끝낸다.
    expect((await store.requestWithdrawal(writer, 5)).ok).toBe(true)
    expect(await store.finishWithdrawals(Number.MAX_SAFE_INTEGER)).toEqual([writer])
    const memos = await as(owner).list({ homeId: SPACE })
    expect(memos.map((m) => m.author)).toEqual([
      { id: writer, name: DELETED_AUTHOR_NAME }, { id: nameless, name: UNNAMED_AUTHOR_NAME },
    ])
    // 탈퇴한 사람의 메모도 소유자는 완료 처리하고 지울 수 있다.
    expect((await as(owner).setDone('m1', true)).done).toBe(true)
    await as(owner).remove('m1')
    expect(await as(owner).get('m1')).toBeUndefined()
  })

  it('위치는 맡은 브랜치에서 온 것만 적어, 다른 브랜치의 두 사람이 번갈아 덮어쓰지 않는다', async () => {
    addBranch(store, SPACE, 'b1')
    await as(owner, 'main').create(memo('m1', SPACE, { place: place('main 위치', 1) }))
    // b1을 보는 사람의 계산은 저장하지 않고 저장된 것을 돌려준다.
    expect((await as(writer, 'b1').setPlace('m1', place('b1 위치', 2))).place?.label).toBe('main 위치')
    expect((await as(writer, 'main').setPlace('m1', place('main 새 위치', 3))).place?.label).toBe('main 새 위치')
    // 대상을 바꾸면 바꾼 사람의 브랜치가 위치를 맡는다.
    await as(owner, 'b1').update('m1', { target: { kind: 'wall', id: 'w' }, place: place('b1 벽', 4) })
    expect((await as(writer, 'main').setPlace('m1', place('main 벽', 5))).place?.label).toBe('b1 벽')
    expect((await as(writer, 'b1').setPlace('m1', place('b1 벽 2', 6))).place?.label).toBe('b1 벽 2')
    // 맡은 브랜치가 없어지면 다른 브랜치가 넘겨받는다.
    store.db.prepare('DELETE FROM room_branches WHERE branch_id = ?').run('b1')
    expect((await as(writer, 'main').setPlace('m1', place('main 벽', 7))).place?.label).toBe('main 벽')
    addBranch(store, SPACE, 'b1')
    expect((await as(writer, 'b1').setPlace('m1', place('b1 다시', 8))).place?.label).toBe('main 벽')
  })

  it('위치를 모르는 메모는 처음 적는 브랜치가 맡는다', async () => {
    addBranch(store, SPACE, 'b1')
    await as(owner, 'main').create(memo('m1', SPACE, { place: null }))
    expect((await as(writer, 'b1').setPlace('m1', place('b1', 1))).place?.label).toBe('b1')
    expect((await as(writer, 'main').setPlace('m1', place('main', 2))).place?.label).toBe('b1')
  })

  it('다른 브랜치에서 온 잘못된 위치도 INVALID로 알린다', async () => {
    addBranch(store, SPACE, 'b1')
    await as(owner, 'main').create(memo('m1', SPACE))
    expect(await code(as(writer, 'b1').setPlace('m1', { ...place(), point: { x: 0.5, y: 0 } }))).toBe('INVALID')
  })

  it('메모는 장면, 변경 기록과 별개라 브랜치를 지우거나 되돌려도 남고, 공간을 지우면 함께 지워진다', async () => {
    addBranch(store, SPACE, 'b1', 3)
    const s = as(owner, 'b1')
    await s.create(memo('m1', SPACE))
    await s.update('m1', { text: '고침' })
    await s.setDone('m1', true)
    await s.setPlace('m1', place('새', 9))
    expect(store.db.prepare('SELECT seq FROM room_branches WHERE branch_id = ?').get('b1')).toEqual({ seq: 3 })
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_log').get()).toEqual({ n: 0 })
    store.db.prepare('DELETE FROM room_branches').run()
    expect(await s.get('m1')).toMatchObject({ text: '고침', done: true, origin: { branchId: 'b1' } })
    store.db.prepare('DELETE FROM spaces WHERE id = ?').run(SPACE)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM memos').get()).toEqual({ n: 0 })
  })

  it('에이전트 토큰처럼 범위가 읽기면 메모를 보거나 쓰지 못한다', async () => {
    await as(owner).create(memo('m1', SPACE))
    const scoped = createServerMemoStore({
      db: store.db, accounts: store, hub, principal: { kind: 'user', userId: owner, sessionId: '', scope: 'reader' },
    })
    expect(await scoped.list()).toEqual([])
    expect(await scoped.get('m1')).toBeUndefined()
    expect(await code(scoped.create(memo('m2', SPACE)))).toBe('FORBIDDEN')
  })

  it('가져오기는 남이 쓴 메모를 건너뛰고 알리며, 작성자 없는 메모는 가져온 사람의 것이 된다', async () => {
    const old: Memo = {
      id: 'r1', homeId: SPACE, target: { kind: 'home' }, place: null, text: '옛 메모', done: false,
      author: null, origin: null, createdAt: 5, updatedAt: 6,
    }
    expect(await as(writer).restore([old, { ...old, id: 'r2', author: { id: owner, name: '소유자' } }])).toEqual({ skipped: ['r2'] })
    expect((await as(owner).get('r1'))?.author).toEqual({ id: writer, name: '쓰기' })
    expect(await as(owner).get('r2')).toBeUndefined()
    // 같은 것을 다시 가져와도 한 번만 들어간다.
    expect(await as(writer).restore([old])).toEqual({ skipped: [] })
    expect(await as(owner).list()).toHaveLength(1)
  })

  it('가져오기는 그 공간에 없는 브랜치를 비우고 미래 시각을 지금으로 맞춘다', async () => {
    addBranch(store, SPACE, 'b1')
    const base: Memo = {
      id: 'r1', homeId: SPACE, target: { kind: 'home' }, place: null, text: '옛 메모', done: false,
      author: null, origin: { branchId: 'b1', commitId: 'c1' }, createdAt: 5, updatedAt: 6,
    }
    await as(owner, 'main', () => 1000).restore([
      base,
      { ...base, id: 'r2', origin: { branchId: 'ghost', commitId: 'c2' }, createdAt: 9e15, updatedAt: 9e15 },
    ])
    expect(await as(owner).get('r1')).toMatchObject({ origin: { branchId: 'b1', commitId: 'c1' }, createdAt: 5, updatedAt: 6 })
    expect(await as(owner).get('r2')).toMatchObject({ origin: null, createdAt: 1000, updatedAt: 1000 })
  })

  it('없는 브랜치를 보내면 작성 당시 브랜치를 비우고, 그 브랜치의 위치는 적지 않는다', async () => {
    const saved = await as(writer, 'ghost').create(memo('m1', SPACE, { place: null }))
    expect(saved.origin).toBeNull()
    expect(store.db.prepare('SELECT place_branch_id FROM memos WHERE id = ?').get('m1')).toEqual({ place_branch_id: null })
    expect((await as(writer, 'ghost').setPlace('m1', place('유령', 1))).place).toBeNull()
    expect((await as(writer, 'main').setPlace('m1', place('main', 2))).place?.label).toBe('main')
    // 대상을 바꾼 사람이 없는 브랜치에 있으면 위치를 맡지 않아, 다음에 적는 브랜치가 맡는다.
    await as(writer, 'ghost').update('m1', { target: { kind: 'home' }, place: place('유령 대상', 3) })
    expect((await as(owner, 'main').setPlace('m1', place('main 2', 4))).place?.label).toBe('main 2')
  })

  it('메모의 열쇠는 공간과 id다. 볼 수 없는 공간의 같은 id는 드러나지 않고, 볼 수 있으면 DUPLICATE다', async () => {
    const stranger = (await store.upsertUser({ provider: 'fake', subject: 's', email: null, name: '남남' }, 0)).id
    await addSpace(store, 'space-2', { [stranger]: 'owner' })
    await as(owner).create(memo('m1', SPACE, { text: '우리 집' }))
    // 같은 로컬 백업을 다른 사람이 자기 공간에 가져오는 경우
    expect((await as(stranger).create(memo('m1', 'space-2', { text: '남의 집' }))).text).toBe('남의 집')
    expect((await as(owner).get('m1'))?.text).toBe('우리 집')
    expect((await as(stranger).get('m1'))?.text).toBe('남의 집')
    // 두 집을 모두 볼 수 있게 되면 집을 알려야 고를 수 있다.
    await store.addMember({ spaceId: 'space-2', userId: owner, role: 'writer', now: 0 })
    expect(await code(as(owner).get('m1'))).toBe('INVALID')
    const pick = (space: string) => createServerMemoStore({
      db: store.db, accounts: store, hub, principal: { kind: 'user', userId: owner, sessionId: '' }, spaceOf: () => space,
    })
    expect((await pick('space-2').get('m1'))?.text).toBe('남의 집')
    expect((await pick(SPACE).update('m1', { text: '고침' })).text).toBe('고침')
    expect((await pick('space-2').get('m1'))?.text).toBe('남의 집')
    expect(await code(as(owner).create(memo('m3', 'space-2')).then(() => as(owner).create(memo('m3', SPACE))))).toBe('DUPLICATE')
  })

  it('권한을 확인하는 사이 다른 사람이 같은 글을 고쳤으면 충돌로 알리고 덮어쓰지 않는다', async () => {
    await as(owner).create(memo('m1', SPACE, { text: '처음' }))
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let held = false
    // 첫 번째 고치기의 권한 조회를 멈춰 두고, 그사이 두 번째 고치기를 끝낸다.
    const slow = {
      ...store,
      async memberRole(spaceId: string, userId: string) {
        if (!held) {
          held = true
          await gate
        }
        return store.memberRole(spaceId, userId)
      },
    }
    const first = createServerMemoStore({ db: store.db, accounts: slow, hub, principal: { kind: 'user', userId: owner, sessionId: '' } })
    const pending = first.update('m1', { text: '먼저 시작' }, { text: '처음' }).then(() => null, (e: unknown) => e)
    await until(() => held)
    expect((await as(owner).update('m1', { text: '나중 시작' }, { text: '처음' })).text).toBe('나중 시작')
    release()
    const error = await pending
    expect(error).toBeInstanceOf(MemoError)
    expect((error as MemoError).code).toBe('CONFLICT')
    expect((error as MemoError).current?.text).toBe('나중 시작')
    expect((await as(owner).get('m1'))?.text).toBe('나중 시작')
  })

  it(`한 집의 메모는 ${MEMO_SPACE_LIMIT}개까지다`, async () => {
    const memos: Memo[] = Array.from({ length: MEMO_SPACE_LIMIT }, (_, i) => ({
      id: `r${i}`, homeId: SPACE, target: { kind: 'home' }, place: null, text: '메모', done: false,
      author: null, origin: null, createdAt: i, updatedAt: i,
    }))
    await as(owner).restore(memos)
    expect(await code(as(owner).create(memo('one-more', SPACE)))).toBe('INVALID')
    expect(await code(as(owner).restore([{ ...memos[0]!, id: 'more' }]))).toBe('INVALID')
  })
})

describe('실시간 반영', () => {
  let h: Harness
  let f: Awaited<ReturnType<typeof fixture>>
  beforeEach(async () => {
    h = await startServer()
    f = await fixture(h)
  })
  afterEach(async () => {
    await h.close()
  })

  function listen(store: MemoStore) {
    const heard: string[][] = []
    const stop = store.subscribe((ids) => heard.push(ids))
    return { heard, stop }
  }

  it('작성, 수정, 완료, 지우기가 다른 사람에게 바로 알려진다', async () => {
    const a = httpStore(h, f.owner, f.spaceId)
    const b = httpStore(h, f.writer, f.spaceId)
    const { heard, stop } = listen(b)
    await until(() => heard.length > 0)
    expect(heard).toEqual([[]])
    const steps: [string, () => Promise<unknown>][] = [
      ['작성', () => a.create(memo('m1', f.spaceId))],
      ['수정', () => a.update('m1', { text: '고침' })],
      ['완료', () => b.setDone('m1', true)],
      ['지우기', () => a.remove('m1')],
    ]
    for (const [name, step] of steps) {
      heard.length = 0
      const start = performance.now()
      await step()
      await until(() => heard.some((ids) => ids.includes('m1')), 1000)
      expect(performance.now() - start, name).toBeLessThan(300)
    }
    expect(await b.get('m1')).toBeUndefined()
    stop()
  })

  it('바뀌지 않은 쓰기는 알리지 않는다', async () => {
    const a = httpStore(h, f.owner, f.spaceId)
    await a.create(memo('m1', f.spaceId))
    const { heard, stop } = listen(httpStore(h, f.writer, f.spaceId))
    await until(() => heard.length > 0)
    heard.length = 0
    await a.create(memo('m1', f.spaceId))
    await a.update('m1', { text: '메모' })
    await a.setDone('m1', false)
    await a.setPlace('m1', place())
    await a.create(memo('m2', f.spaceId))
    await until(() => heard.length > 0)
    expect(heard).toEqual([['m2']])
    stop()
  })

  it('같은 글을 동시에 고치면 나중 사람이 충돌을 받고 저장된 글을 본다', async () => {
    const tab1 = httpStore(h, f.owner, f.spaceId)
    const tab2 = httpStore(h, f.owner, f.spaceId)
    await tab1.create(memo('m1', f.spaceId, { text: '처음' }))
    const results = await Promise.allSettled([
      tab1.update('m1', { text: '탭 1' }, { text: '처음' }),
      tab2.update('m1', { text: '탭 2' }, { text: '처음' }),
    ])
    const ok = results.filter((r) => r.status === 'fulfilled')
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(ok).toHaveLength(1)
    expect(failed).toHaveLength(1)
    const error = failed[0]!.reason as MemoError
    expect(error.code).toBe('CONFLICT')
    expect(error.current?.text).toBe((await tab1.get('m1'))!.text)
    expect(error.current?.author?.name).toBe('owner')
  })

  it('읽기 권한자는 알림을 열 수 없다', async () => {
    const res = await f.reader.connect(`/api/spaces/${f.spaceId}/memos/live`)
    expect('socket' in res).toBe(true)
    const result = await closed((res as { socket: WebSocket }).socket)
    expect(result.code).toBe(4403)
  })

  it('구성원에서 내보내면 알림 연결이 1초 안에 닫히고, 앱 쪽은 다시 읽게 한 뒤 그 집의 알림을 멈춘다', async () => {
    let sockets = 0
    const b = createHttpMemoStore({
      spaceId: f.spaceId, baseUrl: h.base, fetch: fetchAs(f.writer),
      connect: (url) => {
        sockets++
        return connectAs(f.writer)(url)
      },
    })
    const { heard, stop } = listen(b)
    await until(() => heard.length > 0)
    heard.length = 0
    const start = performance.now()
    expect((await f.owner.request('DELETE', `/api/spaces/${f.spaceId}/members/${f.ids.writer}`)).status).toBe(204)
    await until(() => heard.some((ids) => ids.length === 0), 1000)
    expect(performance.now() - start).toBeLessThan(1000)
    expect(await b.list()).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(sockets).toBe(1)
    stop()
  })

  it('서버가 다시 시작해 끊기면 다시 연결하고 전부 다시 읽게 한다', async () => {
    const b = httpStore(h, f.writer, f.spaceId)
    const { heard, stop } = listen(b)
    await until(() => heard.length > 0)
    heard.length = 0
    h.app.connections.closeAll()
    await until(() => heard.some((ids) => ids.length === 0), 3000)
    heard.length = 0
    await httpStore(h, f.owner, f.spaceId).create(memo('m1', f.spaceId))
    await until(() => heard.some((ids) => ids.includes('m1')))
    stop()
  })

  it('구성원이 아닐 때 연 구독은 한 번 다시 읽게 하고 멈추며, 들어간 뒤 새로 구독하면 알림을 받는다', async () => {
    const b = httpStore(h, f.outsider, f.spaceId)
    const before = listen(b)
    await until(() => before.heard.length > 0)
    expect(before.heard).toEqual([[]])
    before.stop()
    await h.store.addMember({ spaceId: f.spaceId, userId: f.ids.outsider, role: 'writer', now: 0 })
    const after = listen(b)
    await until(() => after.heard.length > 0)
    after.heard.length = 0
    await httpStore(h, f.owner, f.spaceId).create(memo('m1', f.spaceId))
    await until(() => after.heard.some((ids) => ids.includes('m1')))
    after.stop()
  })
})

describe('끊긴 동안 쓴 메모', () => {
  let h: Harness
  let f: Awaited<ReturnType<typeof fixture>>
  beforeEach(async () => {
    h = await startServer()
    f = await fixture(h)
  })
  afterEach(async () => {
    await h.close()
  })

  /** 처음 몇 번은 연결이 안 되거나(down), 보낸 뒤 응답을 잃는(lost) fetch */
  function flaky(mode: 'down' | 'lost', times: number) {
    const real = fetchAs(f.owner)
    let left = times
    let sent = 0
    const wrapped: typeof fetch = async (input, init) => {
      if (left > 0) {
        left--
        if (mode === 'lost') {
          sent++
          await real(input, init)
        }
        throw new TypeError('fetch failed')
      }
      sent++
      return real(input, init)
    }
    return { fetch: wrapped, sent: () => sent }
  }

  it('연결이 돌아오면 다시 보내 한 번만 저장한다', async () => {
    const net = flaky('down', 3)
    const store = createHttpMemoStore({ spaceId: f.spaceId, baseUrl: h.base, fetch: net.fetch, retryFor: 5000 })
    const saved = await store.create(memo('m1', f.spaceId))
    expect(saved.text).toBe('메모')
    expect((await httpStore(h, f.owner, f.spaceId).list({ homeId: f.spaceId })).map((m) => m.id)).toEqual(['m1'])
  })

  it('응답만 잃었으면 다시 보내도 한 번만 저장하고, 고치기는 충돌로 보지 않는다', async () => {
    const net = flaky('lost', 1)
    const store = createHttpMemoStore({ spaceId: f.spaceId, baseUrl: h.base, fetch: net.fetch, retryFor: 5000 })
    await store.create(memo('m1', f.spaceId, { text: '처음' }))
    expect(net.sent()).toBe(2)
    expect(await httpStore(h, f.owner, f.spaceId).list({ homeId: f.spaceId })).toHaveLength(1)
    const lost = flaky('lost', 1)
    const again = createHttpMemoStore({ spaceId: f.spaceId, baseUrl: h.base, fetch: lost.fetch, retryFor: 5000 })
    expect((await again.update('m1', { text: '고침' }, { text: '처음' })).text).toBe('고침')
    expect(lost.sent()).toBe(2)
  })

  it('정해진 시간 안에 돌아오지 않으면 STORAGE로 알리고, 같은 id로 다시 보내면 한 번만 저장한다', async () => {
    const store = createHttpMemoStore({ spaceId: f.spaceId, baseUrl: h.base, fetch: flaky('down', 100).fetch, retryFor: 300 })
    expect(await code(store.create(memo('m1', f.spaceId)))).toBe('STORAGE')
    const online = httpStore(h, f.owner, f.spaceId)
    await online.create(memo('m1', f.spaceId))
    await online.create(memo('m1', f.spaceId))
    expect(await online.list({ homeId: f.spaceId })).toHaveLength(1)
  })

  it('남의 응답은 다시 보내도 충돌을 성공으로 바꾸지 않는다', async () => {
    const mine = httpStore(h, f.owner, f.spaceId)
    await mine.create(memo('m1', f.spaceId, { text: '처음' }))
    await mine.update('m1', { text: '다른 탭' })
    const net = flaky('down', 1)
    const store = createHttpMemoStore({ spaceId: f.spaceId, baseUrl: h.base, fetch: net.fetch, retryFor: 5000 })
    expect(await code(store.update('m1', { text: '내 글' }, { text: '처음' }))).toBe('CONFLICT')
  })

  it('브라우저처럼 Origin이 없는 쓰기는 거절된다(쿠키만으로 쓰지 못한다)', async () => {
    const res = await fetch(`${h.base}/api/memos`, {
      method: 'POST', headers: { cookie: f.owner.cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ memo: memo('m1', f.spaceId) }),
    })
    expect(res.status).toBe(403)
  })
})

describe('조립', () => {
  it('createMemoService는 HTTP 경로와 알림 경로를 내놓는다', () => {
    const store = createSqliteStore(':memory:')
    const service = createMemoService({ db: store.db, accounts: store })
    expect(service.live.route.path).toBe('/api/spaces/:spaceId/memos/live')
    expect(service.routes().map((r) => `${r.method} ${r.path}`)).toContain('POST /api/memos')
    void store.close()
  })

})

describe('알림 연결의 주기 확인(M3-18 보안)', () => {
  let h: Harness
  afterEach(async () => {
    await h.close()
  })

  it('세션이 만료되면 메시지가 없어도 알림 연결을 4403으로 닫는다', async () => {
    let service: ReturnType<typeof createMemoService>
    h = await startServer({
      withRoutes: (store, now) => {
        service = createMemoService({ db: store.db, accounts: store, now, recheckMs: 50 })
        return () => []
      },
      extra: { get liveRoutes() { return [service.live] } },
    })
    const f = await fixture(h)
    const res = await f.writer.connect(`/api/spaces/${f.spaceId}/memos/live`)
    const socket = (res as { socket: WebSocket }).socket
    // 만료 전에는 열려 있다.
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(socket.readyState).toBe(WebSocket.OPEN)
    h.clock.now += 31 * 24 * 60 * 60 * 1000
    const result = await closed(socket)
    expect(result.code).toBe(4403)
    expect(result.messages.map((m) => JSON.parse(m))).toContainEqual({ type: 'closed', reason: 'FORBIDDEN' })
  })
})
