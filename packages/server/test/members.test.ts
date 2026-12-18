import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Browser, fixture, startServer, type Harness } from './helpers.ts'

let h: Harness
beforeEach(async () => {
  h = await startServer()
})
afterEach(async () => {
  await h.close()
})

describe('공간과 구성원', () => {
  it('만든 사람이 소유자이고 내 공간 목록에 보인다', async () => {
    const a = new Browser(h)
    await a.login('a')
    const created = await a.request('POST', '/api/spaces', { json: { name: '  우리 집  ' } })
    expect(created.status).toBe(201)
    expect(created.data).toMatchObject({ name: '우리 집', role: 'owner' })
    expect((await a.get('/api/spaces')).data.spaces).toEqual([created.data])
    expect((await a.get(`/api/spaces/${created.data.id}`)).data).toEqual(created.data)
    const b = new Browser(h)
    await b.login('b')
    expect((await b.get('/api/spaces')).data.spaces).toEqual([])
  })

  it('이름이 비거나 너무 길면 거절한다', async () => {
    const a = new Browser(h)
    await a.login('a')
    for (const name of ['', '   ', 'x'.repeat(101), 3]) {
      expect((await a.request('POST', '/api/spaces', { json: { name } })).status).toBe(400)
    }
  })

  it('구성원 목록의 이메일은 소유자에게만 보인다', async () => {
    const f = await fixture(h)
    const asOwner = (await f.owner.get(`/api/spaces/${f.spaceId}/members`)).data.members
    expect(asOwner.map((m: { role: string }) => m.role)).toEqual(['owner', 'writer', 'reader'])
    expect(asOwner[1]).toMatchObject({ userId: f.ids.writer, name: 'writer', email: 'writer@example.com' })
    const asWriter = (await f.writer.get(`/api/spaces/${f.spaceId}/members`)).data.members
    expect(asWriter).toHaveLength(3)
    for (const m of asWriter) expect(m).not.toHaveProperty('email')
  })

  it('마지막 소유자는 나가거나 낮추거나 내보낼 수 없다(M3-5 기준 5)', async () => {
    const f = await fixture(h)
    const base = `/api/spaces/${f.spaceId}`
    expect((await f.owner.request('POST', `${base}/leave`)).status).toBe(409)
    expect((await f.owner.request('PATCH', `${base}/members/${f.ids.owner}`, { json: { role: 'writer' } })).status).toBe(409)
    expect((await f.owner.request('DELETE', `${base}/members/${f.ids.owner}`)).status).toBe(409)
    expect(await h.store.memberRole(f.spaceId, f.ids.owner)).toBe('owner')

    // 소유자가 둘이면 하나는 나갈 수 있고, 남은 하나는 다시 마지막 소유자다.
    expect((await f.owner.request('PATCH', `${base}/members/${f.ids.writer}`, { json: { role: 'owner' } })).status).toBe(204)
    expect((await f.owner.request('POST', `${base}/leave`)).status).toBe(204)
    expect(await h.store.memberRole(f.spaceId, f.ids.owner)).toBeNull()
    expect((await f.owner.get(base)).status).toBe(404)
    expect((await f.writer.request('POST', `${base}/leave`)).status).toBe(409)
  })

  it('쓰기와 읽기 구성원은 스스로 나갈 수 있다', async () => {
    const f = await fixture(h)
    const base = `/api/spaces/${f.spaceId}`
    expect((await f.reader.request('POST', `${base}/leave`)).status).toBe(204)
    expect((await f.reader.get(base)).status).toBe(404)
    expect((await f.writer.request('POST', `${base}/leave`)).status).toBe(204)
  })

  it('없는 구성원의 역할을 바꾸거나 내보내면 404다', async () => {
    const f = await fixture(h)
    const base = `/api/spaces/${f.spaceId}`
    expect((await f.owner.request('PATCH', `${base}/members/${f.ids.outsider}`, { json: { role: 'writer' } })).status).toBe(404)
    expect((await f.owner.request('DELETE', `${base}/members/${f.ids.outsider}`)).status).toBe(404)
    expect((await f.owner.request('PATCH', `${base}/members/${f.ids.reader}`, { json: { role: 'admin' } })).status).toBe(400)
  })

  it('동시에 나가도 소유자가 하나는 남는다', async () => {
    const f = await fixture(h)
    const base = `/api/spaces/${f.spaceId}`
    await f.owner.request('PATCH', `${base}/members/${f.ids.writer}`, { json: { role: 'owner' } })
    const results = await Promise.all([f.owner.request('POST', `${base}/leave`), f.writer.request('POST', `${base}/leave`)])
    expect(results.map((r) => r.status).sort()).toEqual([204, 409])
    const owners = (await h.store.listMembers(f.spaceId)).filter((m) => m.role === 'owner')
    expect(owners).toHaveLength(1)
  })
})

describe('탈퇴(M3-5 기준 5)', () => {
  it('혼자 소유한 공간이 있으면 탈퇴하지 못하고 그 공간을 알려 준다', async () => {
    const f = await fixture(h)
    const res = await f.owner.request('DELETE', '/api/me')
    expect(res.status).toBe(409)
    expect(res.data).toEqual({ error: 'LAST_OWNER', spaceIds: [f.spaceId] })
    expect(await f.owner.me()).not.toBeNull()
  })

  it('탈퇴하면 이메일과 이름을 지우고 작성자는 이름 없는 사용자가 된다', async () => {
    const f = await fixture(h)
    const writerId = f.ids.writer
    const phone = new Browser(h)
    await phone.login('writer')
    // 커밋과 메모는 작성자 id를 남긴다(history Author.userId, memo author.id). 이름은 읽을 때 지금 값으로 바꾼다.
    expect(await h.store.displayNames([writerId])).toEqual(new Map([[writerId, 'writer']]))

    const res = await f.writer.request('DELETE', '/api/me')
    expect(res.status).toBe(204)
    expect(await f.writer.me()).toBeNull()
    expect(await phone.me()).toBeNull()
    const user = await h.store.getUser(writerId)
    expect(user).toMatchObject({ id: writerId, name: null, email: null })
    expect(user!.deletedAt).not.toBeNull()
    expect(await h.store.displayNames([writerId, 'unknown-id'])).toEqual(new Map([[writerId, null], ['unknown-id', null]]))
    expect((await h.store.listMembers(f.spaceId)).map((m) => m.userId)).not.toContain(writerId)

    // DB 어디에도 이름과 이메일이 남지 않는다.
    const dump = JSON.stringify(h.store.db.prepare('SELECT * FROM users').all())
      + JSON.stringify(h.store.db.prepare('SELECT * FROM sessions').all())
    expect(dump).not.toContain('writer@example.com')
    expect(dump).not.toContain('"writer"')

    // 같은 Google 계정으로 다시 로그인하면 새 사용자다. 예전 공간의 권한이 되살아나지 않는다.
    const again = new Browser(h)
    await again.login('writer')
    const me = await again.me()
    expect(me!.id).not.toBe(writerId)
    expect((await again.get(`/api/spaces/${f.spaceId}`)).status).toBe(404)
  })

  it('탈퇴한 사람의 실시간 연결을 닫는다', async () => {
    const s = await startServer({ live: () => {} })
    try {
      const f = await fixture(s)
      const result = await f.writer.connect(`/api/spaces/${f.spaceId}/branches/main/live`)
      if (!('socket' in result)) throw new Error('열리지 않았다')
      const done = new Promise<number>((resolve) => result.socket.once('close', (code) => resolve(code)))
      await f.writer.request('DELETE', '/api/me')
      expect(await done).toBe(4403)
    } finally {
      await s.close()
    }
  })
})
