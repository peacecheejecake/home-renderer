import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spaceNameRoutes } from '../src/routes/space-name.ts'
import { SharingService } from '../src/sharing/service.ts'
import { sharingRoutes } from '../src/sharing/routes.ts'
import { Browser, fixture, startServer, type Harness } from './helpers.ts'

let h: Harness
let sharing: SharingService
beforeEach(async () => {
  h = await startServer({
    extra: {
      sharing: {
        passes: (cookie, address) => sharing.passes(cookie, address),
        revokeMember: (...args) => sharing.revokeMember(...args),
      },
    },
    withRoutes: (store, now) => {
      sharing = new SharingService({ db: store.db, now })
      const share = sharingRoutes({ sharing, openPerMinute: 100_000 })
      return (deps) => [...share(deps), ...spaceNameRoutes({ db: store.db })]
    },
  })
})
afterEach(async () => {
  await h.close()
})

describe('서버 집 이름 바꾸기(M3-15)', () => {
  it('쓰기 권한자가 바꾸면 모든 구성원의 목록과 공간 정보에 새 이름이 보인다', async () => {
    const f = await fixture(h)
    const res = await f.writer.request('PATCH', `/api/spaces/${f.spaceId}`, { json: { name: '  바꾼 이름  ' } })
    expect(res.status).toBe(200)
    expect(res.data).toEqual({ id: f.spaceId, name: '바꾼 이름' })
    expect((await f.reader.get(`/api/spaces/${f.spaceId}`)).data.name).toBe('바꾼 이름')
    const spaces = (await f.owner.get('/api/spaces')).data.spaces as { id: string; name: string }[]
    expect(spaces.find((s) => s.id === f.spaceId)?.name).toBe('바꾼 이름')
  })

  it('빈 이름, 너무 긴 이름, 줄바꿈이 든 이름은 거절하고 이름을 그대로 둔다', async () => {
    const f = await fixture(h)
    for (const name of ['   ', 'a'.repeat(101), '첫 줄\n둘째 줄', '탭\t이름']) {
      const res = await f.owner.request('PATCH', `/api/spaces/${f.spaceId}`, { json: { name } })
      expect(res.status, JSON.stringify(name)).toBe(400)
    }
    expect((await f.owner.request('PATCH', `/api/spaces/${f.spaceId}`, { json: { name: '이름', extra: 1 } })).status).toBe(400)
    expect((await f.owner.get(`/api/spaces/${f.spaceId}`)).data.name).toBe('우리 집')
  })

  it('만들기와 이름 바꾸기 모두 제어 문자와 글 방향을 바꾸는 문자를 거절한다(M3-18 보안)', async () => {
    const f = await fixture(h)
    const bad = ['a\u0000b', 'a\u007fb', '줄\u2028바꿈', '\u202e텍스트', 'a\u2066b\u2069', 'a\u200fb', 'a\u061cb', 'a\u202ab']
    for (const name of bad) {
      expect((await f.owner.request('POST', '/api/spaces', { json: { name } })).status, JSON.stringify(name)).toBe(400)
      expect((await f.owner.request('PATCH', `/api/spaces/${f.spaceId}`, { json: { name } })).status, JSON.stringify(name)).toBe(400)
    }
    // 이모지의 이음 문자(U+200D)와 보통의 한글·기호는 받는다.
    for (const name of ['우리 집 🏠', '👨\u200d👩\u200d👧 집', 'A동 101호 (새 집)']) {
      expect((await f.owner.request('POST', '/api/spaces', { json: { name } })).status, name).toBe(201)
    }
  })

  it('읽기 권한자와 읽기 링크는 403, 구성원이 아니면 없는 집과 같은 404다', async () => {
    const f = await fixture(h)
    expect((await f.reader.request('PATCH', `/api/spaces/${f.spaceId}`, { json: { name: 'x' } })).status).toBe(403)
    expect((await f.outsider.request('PATCH', `/api/spaces/${f.spaceId}`, { json: { name: 'x' } })).status).toBe(404)
    expect((await f.outsider.request('PATCH', '/api/spaces/no-such-space', { json: { name: 'x' } })).status).toBe(404)
    // 읽기 링크로 연 브라우저(로그인하지 않음)
    const { token } = sharing.createLink(f.spaceId, { kind: 'read' }, f.ids.owner)
    const visitor = new Browser(h)
    expect((await visitor.request('POST', '/api/share/open', { json: { token } })).status).toBe(200)
    expect((await visitor.get(`/api/spaces/${f.spaceId}`)).status).toBe(200)
    expect((await visitor.request('PATCH', `/api/spaces/${f.spaceId}`, { json: { name: 'x' } })).status).toBe(403)
    expect((await f.owner.get(`/api/spaces/${f.spaceId}`)).data.name).toBe('우리 집')
  })
})
