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

// 탈퇴(M3-5 기준 5)는 A안(유예)으로 바뀌어 withdrawal.test.ts에서 시험한다.
