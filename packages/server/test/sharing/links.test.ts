import { readStoredScene } from '@home-renderer/history/core'
import { sceneImages } from '@home-renderer/scene-core'
import { SHARE_NOTICES } from '@home-renderer/sharing'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { authorize, resolveRole, type Principal } from '../../src/access.ts'
import { shareScene } from '../../src/sharing/view.ts'
import { Browser, closed } from '../helpers.ts'
import { sceneWithImages, startSharing, type ShareHarness } from './helpers.ts'

let t: ShareHarness
beforeEach(async () => {
  t = await startSharing()
})
afterEach(async () => {
  await t.close()
})

const live = (spaceId: string) => `/api/spaces/${spaceId}/branches/main/live`

/** 링크를 연 새 브라우저 */
async function visitor(token: string, signedInAs?: string) {
  const b = t.browser()
  if (signedInAs) await b.login(signedInAs)
  const res = await b.request('POST', '/api/share/open', { json: { token } })
  return { b, res }
}

async function head(b: Browser, spaceId = t.f.spaceId): Promise<string> {
  const res = await b.get(t.api('/branches', spaceId))
  expect(res.status).toBe(200)
  return res.data.branches.find((x: { id: string }) => x.id === 'main').head
}

describe('읽기 링크(M3-11 기준 1, 2)', () => {
  it('로그인 없이 마지막 커밋을 보여 주고, 커밋하지 않은 편집은 어떤 응답에도 없다', async () => {
    const { token } = await t.link({ kind: 'read' })
    await t.editWall('uncommitted-wall')
    const { b, res } = await visitor(token)
    expect(res.status).toBe(200)
    expect(res.data).toEqual({ kind: 'read', spaceId: t.f.spaceId, name: '우리 집', options: { photos: false, underlay: false, memos: false } })
    expect(await b.me()).toBeNull()

    const commitId = await head(b)
    const view = await b.get(t.api(`/commits/${commitId}`))
    expect(view.status).toBe(200)
    expect(view.data.commit.id).toBe(commitId)
    expect(Object.keys(view.data.scene.walls)).toEqual(['w1'])
    expect((await b.get('/api/share')).data.links).toEqual([{ spaceId: t.f.spaceId, name: '우리 집', options: res.data.options }])

    // 링크로 열 수 있는 모든 GET 응답에 작업본의 편집이 없다.
    const texts = [
      (await b.get(t.api())).text, (await b.get(t.api('/branches'))).text,
      (await b.get(t.api(`/commits?from=${commitId}`))).text, view.text, (await b.get('/api/share')).text,
    ]
    for (const text of texts) expect(text).not.toContain('uncommitted-wall')
    // 같은 응답을 구성원은 커밋 원본으로 받는다(대조).
    expect((await t.f.owner.get(t.api(`/commits/${commitId}`))).data.scene.photos.p1).toBeDefined()
  })

  it('기본값에서 장면에 사진, 평면도 배경, 사본 대표 사진과 그 이미지 id가 없다. 과거 커밋도 같다', async () => {
    const { token } = await t.link({ kind: 'read' })
    const first = await head(t.f.owner)
    await t.editWall('w2')
    const second = await t.commit('둘째')
    const { b } = await visitor(token)
    for (const commitId of [first, second]) {
      const res = await b.get(t.api(`/commits/${commitId}`))
      expect(res.status).toBe(200)
      expect(res.data.scene.photos).toEqual({})
      expect(Object.values(res.data.scene.levels).every((l: any) => !('underlay' in l))).toBe(true)
      expect(res.data.scene.furnitureVersions.fv1).toBeDefined()
      expect('image' in res.data.scene.furnitureVersions.fv1).toBe(false)
      expect(res.data.images).toEqual({})
      for (const id of Object.values(t.images)) expect(res.text).not.toContain(id)
      // 다른 데는 그대로다.
      expect(res.data.scene.rooms.r1.name).toBe('거실')
    }
  })

  it('기본값에서 이미지 경로로도 받을 수 없다', async () => {
    const { token } = await t.link({ kind: 'read' })
    const { b } = await visitor(token)
    const urls = await b.request('POST', t.api('/images/urls'), { json: { ids: Object.values(t.images) } })
    expect(urls.status).toBe(403)
    // 구성원에게 서명한 주소는 받은 사람이 달라 열리지 않는다.
    const owner = (await t.f.owner.request('POST', t.api('/images/urls'), { json: { ids: [t.images.photo] } })).data.images[t.images.photo].url
    expect((await t.f.owner.get(owner)).status).toBe(200)
    expect((await b.get(owner)).status).toBe(403)
    const hash = t.images.photo.split(':')[0]
    expect((await b.get(t.api(`/images/${hash}`))).status).toBe(403)
  })

  it('사진을 넣기로 고른 링크는 사진과 사본 대표 사진만 받고, 받은 주소로 이미지를 연다', async () => {
    const { token, link } = await t.link({ kind: 'read', include: { photos: true } })
    expect(link.options).toEqual({ photos: true, underlay: false, memos: false })
    const { b } = await visitor(token)
    const res = await b.get(t.api(`/commits/${await head(b)}`))
    expect(res.data.scene.photos.p1.imageId).toBe(t.images.photo)
    expect(res.data.scene.furnitureVersions.fv1.image.imageId).toBe(t.images.product)
    expect(Object.values(res.data.scene.levels).every((l: any) => !('underlay' in l))).toBe(true)
    expect(Object.keys(res.data.images).sort()).toEqual([t.images.photo, t.images.product].sort())
    const image = await b.get(res.data.images[t.images.photo].url)
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/png')
    // 주소 경로 자체는 여전히 못 쓴다.
    expect((await b.request('POST', t.api('/images/urls'), { json: { ids: [t.images.underlay] } })).status).toBe(403)
  })

  it('이미지 주소는 받은 링크에만 열린다. 사진을 뺀 다른 링크의 방문자는 열지 못하고, 받은 링크를 폐기하면 막힌다', async () => {
    const withPhotos = await t.link({ kind: 'read', include: { photos: true } })
    const plain = await t.link({ kind: 'read' })
    const a = (await visitor(withPhotos.token)).b
    const b = (await visitor(plain.token)).b
    const url = (await a.get(t.api(`/commits/${await head(a)}`))).data.images[t.images.photo].url
    expect((await a.get(url)).status).toBe(200)
    expect((await b.get(url)).status).toBe(403)
    await t.f.owner.request('POST', t.api(`/links/${withPhotos.link.id}/revoke`), { json: {} })
    expect((await a.get(url)).status).toBe(404)
    expect((await b.get(url)).status).toBe(403)
    // 같은 브라우저가 두 링크를 가졌어도 폐기한 링크로 받은 주소는 열리지 않는다.
    const both = (await visitor(plain.token)).b
    await both.request('POST', '/api/share/open', { json: { token: withPhotos.token } })
    expect((await both.get(url)).status).toBe(403)
  })

  it('회수된 구성원이 읽기 링크를 열어도 구성원 때 받은 이미지 주소는 열리지 않는다', async () => {
    const plain = await t.link({ kind: 'read' })
    const withPhotos = await t.link({ kind: 'read', include: { photos: true } })
    const writer = t.f.writer
    const old = (await writer.request('POST', t.api('/images/urls'), { json: { ids: [t.images.photo] } })).data.images[t.images.photo].url
    expect((await writer.get(old)).status).toBe(200)
    expect((await t.f.owner.request('DELETE', t.api(`/members/${t.f.ids.writer}`))).status).toBe(204)
    expect((await writer.get(old)).status).toBe(404)
    // 사진을 빼고 공유한 링크: 공간은 볼 수 있지만 사진 주소는 어느 것도 열리지 않는다.
    expect((await writer.request('POST', '/api/share/open', { json: { token: plain.token } })).status).toBe(200)
    expect((await writer.get(t.api())).status).toBe(200)
    expect((await writer.get(old)).status).toBe(403)
    // 사진을 넣은 링크를 열어도 구성원 때 받은 주소는 안 열리고, 링크가 준 주소만 열린다.
    expect((await writer.request('POST', '/api/share/open', { json: { token: withPhotos.token } })).status).toBe(200)
    expect((await writer.get(old)).status).toBe(403)
  })

  it('읽기 링크 주소는 링크가 고른 갈래의 이미지에만 서명되고, 고르지 않은 갈래로 서명한 주소는 받지 않는다', async () => {
    const photos = await t.link({ kind: 'read', include: { photos: true } })
    const both = await t.link({ kind: 'read', include: { photos: true, underlay: true } })
    const a = (await visitor(photos.token)).b
    const b = (await visitor(both.token)).b
    const view = (await b.get(t.api(`/commits/${await head(b)}`))).data
    expect(Object.keys(view.images).sort()).toEqual(Object.values(t.images).sort())
    for (const url of Object.values(view.images) as { url: string }[]) expect((await b.get(url.url)).status).toBe(200)
    // 사진만 고른 링크로 평면도 배경 갈래의 서명을 만들어 보면 서버가 받지 않는다.
    const spaceId = t.f.spaceId
    const link = { linkId: photos.link.id, spaceId, options: { photos: true, underlay: false, memos: false } }
    const hash = t.images.underlay.split(':')[0]!
    const forged = t.h.storage.images.url({ kind: 'space', spaceId }, t.images.underlay, { kind: 'anonymous' }, { ...link, options: { ...link.options, underlay: true } }, 'underlay')!
    expect(forged).toContain(hash)
    expect((await a.get(forged)).status).toBe(403)
    expect(t.h.storage.images.url({ kind: 'space', spaceId }, t.images.underlay, { kind: 'anonymous' }, link, 'underlay')).toBeNull()
    expect(t.h.storage.images.url({ kind: 'space', spaceId }, t.images.photo, { kind: 'anonymous' }, link)).toBeNull()
  })

  it('읽기 링크의 커밋 목록, 커밋, 브랜치 응답에는 사용자 id가 없고 이름만 있다(M3-18 보안)', async () => {
    const { token } = await t.link({ kind: 'read' })
    // 쓰기 구성원의 편집과 에이전트 편집이 든 커밋(공동 작성자)과 쓰기 구성원이 만든 브랜치
    const room = (await t.manager.open(t.f.spaceId, 'main'))!
    await room.serverSubmit({
      userId: t.f.ids.writer, clientId: 'agent:Claude Code', actor: { type: 'agent', name: 'Claude Code' }, label: '에이전트',
      build: () => [{ type: 'patch', kind: 'walls', id: 'w1', set: { thickness: 321 }, unset: [] }],
    })
    const commitId = await t.commit('함께')
    expect((await t.f.writer.request('POST', t.api('/branches'), { json: { name: '다른 안', from: commitId, requestId: 'req-branch-link-1' } })).status).toBe(201)
    const member = await t.f.owner.get(t.api(`/commits/${commitId}`))
    expect(member.data.commit.coAuthors).toEqual([{ userId: t.f.ids.writer, name: 'writer', agent: 'Claude Code' }])
    const { b } = await visitor(token)
    const texts = [
      await b.get(t.api(`/commits?from=${commitId}`)), await b.get(t.api(`/commits/${commitId}`)), await b.get(t.api('/branches')),
    ]
    for (const res of texts) {
      expect(res.status).toBe(200)
      for (const id of Object.values(t.f.ids)) expect(res.text).not.toContain(id)
      expect(res.text).not.toContain('userId')
    }
    const view = texts[1]!.data.commit
    expect(view.author).toEqual({ name: 'owner' })
    expect(view.coAuthors).toEqual([{ name: 'writer', agent: 'Claude Code' }])
    expect(texts[0]!.data.commits[0]).toEqual(view)
    expect(texts[2]!.data.branches.find((x: any) => x.name === '다른 안').createdBy).toEqual({ name: 'writer' })
  })

  it('평면도 배경을 넣기로 고르면 배경만 남는다', async () => {
    const { token } = await t.link({ kind: 'read', include: { underlay: true } })
    const { b } = await visitor(token)
    const res = await b.get(t.api(`/commits/${await head(b)}`))
    expect(res.data.scene.photos).toEqual({})
    expect(Object.keys(res.data.images)).toEqual([t.images.underlay])
  })

  it('shareScene은 빼지 못한 이미지 자리가 있으면 던진다', () => {
    const scene = readStoredScene(sceneWithImages(t.images))
    if (scene.status !== 'ok') throw new Error('장면')
    expect(sceneImages(shareScene(scene.scene, { photos: false, underlay: false, memos: false }))).toEqual([])
    const odd = { ...scene.scene, walls: { w1: { ...scene.scene.walls.w1!, imageId: 'x' } as never } }
    expect(() => shareScene(odd, { photos: true, underlay: true, memos: true })).toThrow(/빼지 못한 이미지/)
  })
})

describe('읽기 링크로 할 수 없는 것(M3-11 기준 3)', () => {
  it('쓰기, 실시간 연결, 구성원 보기, 다른 공간 조회가 되지 않는다', async () => {
    const other = (await t.f.owner.request('POST', '/api/spaces', { json: { name: '다른 집' } })).data.id
    const { token } = await t.link({ kind: 'read' })
    const anonymous = (await visitor(token)).b
    const outsider = (await visitor(token, 'link-outsider')).b
    for (const b of [anonymous, outsider]) {
      expect((await b.get(t.api())).status).toBe(200)
      expect((await b.request('POST', t.api('/branches/main/commits'), { json: { message: 'x', requestId: 'request-xyz-1' } })).status).toBe(403)
      // 병합과 그 미리보기(M5-6)는 받는 쪽 작업본을 보므로 읽기 링크로 할 수 없다.
      expect((await b.request('POST', t.api('/branches/main/merge/preview'), { json: { source: { branchId: 'main' } } })).status).toBe(403)
      expect((await b.request('POST', t.api('/branches/main/merge'), {
        json: { source: { branchId: 'main' }, sourceHead: 'x', expectedHead: null, choices: [], requestId: 'request-xyz-2' },
      })).status).toBe(403)
      expect((await b.get(t.api('/members'))).status).toBe(403)
      expect((await b.get(t.api('/links'))).status).toBe(403)
      expect((await b.get(t.api('', other))).status).toBe(404)
      expect((await b.get(t.api('/branches', other))).status).toBe(404)
    }
    expect(await anonymous.connect(live(t.f.spaceId))).toEqual({ status: 403 })
    const conn = await outsider.connect(live(t.f.spaceId))
    if (!('socket' in conn)) throw new Error('로그인한 사람은 받은 뒤 닫힌다')
    expect((await closed(conn.socket)).code).toBe(4403)
  })

  it('쓰기 링크는 로그인 전에는 공간도 집 내용도 알려 주지 않는다', async () => {
    const { token } = await t.link({ kind: 'write' })
    const { b, res } = await visitor(token)
    expect(res.data).toEqual({ kind: 'write', signedIn: false })
    expect(res.text).not.toContain(t.f.spaceId)
    expect(res.text).not.toContain('우리 집')
    expect((await b.get(t.api())).status).toBe(404)
    expect((await b.get('/api/share')).data).toEqual({ links: [], pendingWrite: 1 })
    // 로그인한 뒤 들어온다.
    await b.login('newcomer')
    expect((await b.get(t.api())).status).toBe(404)
    const joined = await b.request('POST', '/api/share/join')
    expect(joined.data).toEqual({ joined: [{ spaceId: t.f.spaceId, name: '우리 집', role: 'writer' }], refused: [] })
    expect((await b.get(t.api())).data.role).toBe('writer')
    expect((await b.get('/api/share')).data.pendingWrite).toBe(0)
  })

  it('로그인한 채 쓰기 링크를 열면 바로 쓰기 구성원이 되고, 이미 구성원이면 역할을 바꾸지 않는다', async () => {
    const { token } = await t.link({ kind: 'write' })
    const { b, res } = await visitor(token, 'joiner')
    expect(res.data).toMatchObject({ kind: 'write', signedIn: true, spaceId: t.f.spaceId, role: 'writer' })
    expect((await b.get(t.api('/members'))).status).toBe(200)
    const owner = await t.f.owner.request('POST', '/api/share/open', { json: { token } })
    expect(owner.data.role).toBe('owner')
    const reader = await t.f.reader.request('POST', '/api/share/open', { json: { token } })
    expect(reader.data.role).toBe('reader')
  })
})

describe('폐기와 만료(M3-11 기준 4)', () => {
  it('폐기한 읽기 링크는 다음 요청과 이미 받은 이미지 주소에서 막힌다', async () => {
    const { token, link } = await t.link({ kind: 'read', include: { photos: true } })
    const { b } = await visitor(token)
    const commitId = await head(b)
    const url = (await b.get(t.api(`/commits/${commitId}`))).data.images[t.images.photo].url
    expect((await b.get(url)).status).toBe(200)
    const revoked = await t.f.owner.request('POST', t.api(`/links/${link.id}/revoke`), { json: {} })
    expect(revoked.status).toBe(200)
    expect(revoked.data.notice).toBe(SHARE_NOTICES.revoke)
    expect(revoked.data.link.status).toBe('revoked')
    expect((await b.get(t.api(`/commits/${commitId}`))).status).toBe(404)
    expect((await b.get(t.api())).status).toBe(404)
    expect((await b.get(url)).status).toBe(404)
    expect((await b.get('/api/share')).data.links).toEqual([])
    // 다시 열어도 막힌다.
    expect((await visitor(token)).res).toMatchObject({ status: 410, data: { error: 'GONE' } })
  })

  it('만료된 링크는 다음 요청부터 막히고, 만료일을 늦추면 다시 열린다', async () => {
    const expiresAt = t.h.clock.now + 60_000
    const { token, link } = await t.link({ kind: 'read', expiresAt })
    const { b } = await visitor(token)
    expect((await b.get(t.api())).status).toBe(200)
    t.h.clock.now = expiresAt
    expect((await b.get(t.api())).status).toBe(404)
    expect((await visitor(token)).res.status).toBe(410)
    const listed = (await t.f.owner.get(t.api('/links'))).data.links.find((l: { id: string }) => l.id === link.id)
    expect(listed.status).toBe('expired')
    const later = await t.f.owner.request('PATCH', t.api(`/links/${link.id}`), { json: { expiresAt: expiresAt + 60_000 } })
    expect(later.data.link.status).toBe('active')
    expect((await b.get(t.api())).status).toBe(200)
  })

  it('만료일은 미래이고 정해진 기간 안이어야 한다. 쓰기 링크에는 포함할 것을 고를 수 없다', async () => {
    const now = t.h.clock.now
    for (const body of [
      { kind: 'read', expiresAt: now }, { kind: 'read', expiresAt: now + 400 * 86_400_000 }, { kind: 'write', include: { photos: true } },
    ]) {
      expect((await t.f.owner.request('POST', t.api('/links'), { json: body })).status, JSON.stringify(body)).toBe(422)
    }
    expect((await t.f.owner.request('POST', t.api('/links'), { json: { kind: 'admin' } })).status).toBe(400)
  })

  it('휴지통에 든 공간의 링크는 막힌다', async () => {
    const { token } = await t.link({ kind: 'read' })
    const { b } = await visitor(token)
    expect((await t.f.owner.request('DELETE', t.api())).status).toBe(200)
    expect((await b.get(t.api())).status).toBe(404)
    expect((await visitor(token)).res.status).toBe(404)
  })
})

describe('회수와 다시 허용(M3-11 기준 5)', () => {
  it('내보낸 사람은 같은 쓰기 링크로 다시 들어올 수 없고, 소유자가 다시 허용하면 들어온다', async () => {
    const { token } = await t.link({ kind: 'write' })
    const { b } = await visitor(token, 'kicked')
    const userId = (await b.me())!.id
    expect((await t.f.owner.request('DELETE', t.api(`/members/${userId}`))).status).toBe(204)
    expect((await b.get(t.api())).status).toBe(404)
    expect((await b.request('POST', '/api/share/open', { json: { token } })).data).toEqual({ error: 'REVOKED' })
    // 새 쓰기 링크로도 안 된다.
    const fresh = await t.link({ kind: 'write' })
    expect((await b.request('POST', '/api/share/open', { json: { token: fresh.token } })).status).toBe(403)
    const blocks = (await t.f.owner.get(t.api('/blocks'))).data.blocks
    expect(blocks).toMatchObject([{ userId, name: 'kicked', blockedBy: t.f.ids.owner }])

    expect((await t.f.owner.request('DELETE', t.api(`/blocks/${userId}`))).status).toBe(204)
    expect((await t.f.owner.request('DELETE', t.api(`/blocks/${userId}`))).status).toBe(404)
    expect((await b.request('POST', '/api/share/open', { json: { token } })).data.role).toBe('writer')
  })

  it('스스로 나간 사람은 막히지 않는다. 내보내기가 실패하면 막지 않는다', async () => {
    const { token } = await t.link({ kind: 'write' })
    const { b } = await visitor(token, 'leaver')
    expect((await b.request('POST', t.api('/leave'))).status).toBe(204)
    expect((await b.request('POST', '/api/share/open', { json: { token } })).data.role).toBe('writer')
    // 구성원이 아닌 사람 내보내기(404)는 기록을 남기지 않는다.
    expect((await t.f.owner.request('DELETE', t.api(`/members/${t.f.ids.outsider}`))).status).toBe(404)
    expect((await t.f.owner.get(t.api('/blocks'))).data.blocks).toEqual([])
  })
})

describe('쓰기 링크 폐기와 함께 내보내기(M3-11 기준 6)', () => {
  it('기본은 그 링크로 들어온 사람을 내보내고 편집 연결과 토큰 권한도 끊는다. 소유자가 된 사람은 남긴다', async () => {
    const a = await t.link({ kind: 'write' })
    const other = await t.link({ kind: 'write' })
    const joiner = (await visitor(a.token, 'joiner')).b
    const promoted = (await visitor(a.token, 'promoted')).b
    const elsewhere = (await visitor(other.token, 'elsewhere')).b
    const joinerId = (await joiner.me())!.id
    const promotedId = (await promoted.me())!.id
    await t.f.owner.request('PATCH', t.api(`/members/${promotedId}`), { json: { role: 'owner' } })

    const conn = await joiner.connect(live(t.f.spaceId))
    if (!('socket' in conn)) throw new Error(`연결 ${conn.status}`)
    const socket = closed(conn.socket)
    // 에이전트 토큰(M3-16)은 쓰기 범위의 user principal이다. 권한은 요청마다 구성원 역할에서 다시 구한다.
    const agent: Principal = { kind: 'user', userId: joinerId, sessionId: 'token-1', scope: 'writer' }
    expect(await authorize(t.h.store, agent, t.f.spaceId, 'edit')).toMatchObject({ ok: true, role: 'writer' })

    const listed = (await t.f.owner.get(t.api('/links'))).data.links.find((l: { id: string }) => l.id === a.link.id)
    expect(listed.joined.map((j: { userId: string }) => j.userId).sort()).toEqual([joinerId, promotedId].sort())

    const res = await t.f.owner.request('POST', t.api(`/links/${a.link.id}/revoke`), { json: {} })
    expect(res.data).toMatchObject({ removed: [joinerId], kept: [promotedId] })
    expect((await socket).code).toBe(4403)
    expect(await resolveRole(t.h.store, agent, t.f.spaceId)).toBeNull()
    expect(await authorize(t.h.store, agent, t.f.spaceId, 'view')).toMatchObject({ ok: false, status: 404 })
    expect((await joiner.get(t.api())).status).toBe(404)
    expect((await promoted.get(t.api())).data.role).toBe('owner')
    expect((await elsewhere.get(t.api())).data.role).toBe('writer')
    // 내보낸 사람은 다른 쓰기 링크로도 다시 들어오지 못한다.
    expect((await joiner.request('POST', '/api/share/open', { json: { token: other.token } })).status).toBe(403)
    const after = (await t.f.owner.get(t.api('/links'))).data.links.find((l: { id: string }) => l.id === a.link.id)
    expect(after.joined.find((j: { userId: string }) => j.userId === joinerId)).toMatchObject({ role: null, blocked: true })
  })

  it('함께 내보내지 않기를 고르면 들어온 사람은 남고 새 참여만 막힌다', async () => {
    const a = await t.link({ kind: 'write' })
    const joiner = (await visitor(a.token, 'stayer')).b
    const res = await t.f.owner.request('POST', t.api(`/links/${a.link.id}/revoke`), { json: { removeJoined: false } })
    expect(res.data).toMatchObject({ removed: [], kept: [] })
    expect((await joiner.get(t.api())).data.role).toBe('writer')
    expect((await visitor(a.token, 'late')).res.status).toBe(410)
    // 나중에 같은 링크로 다시 불러 내보낼 수 있다.
    const again = await t.f.owner.request('POST', t.api(`/links/${a.link.id}/revoke`), { json: { removeJoined: true } })
    expect(again.data.removed).toEqual([(await joiner.me())!.id])
  })
})

describe('토큰의 비밀 유지와 추측 제한(M3-11 기준 7)', () => {
  it('토큰은 기록, 오류 응답, 이동 주소, DB에 남지 않고 쿠키는 스크립트가 읽을 수 없다', async () => {
    const read = await t.link({ kind: 'read' })
    const write = await t.link({ kind: 'write' })
    const tokens = [read.token, write.token]
    const b = t.browser()
    const responses = []
    responses.push(await b.request('POST', '/api/share/open', { json: { token: read.token } }))
    responses.push(await b.request('POST', '/api/share/open', { json: { token: write.token } }))
    const cookie = b.lastSetCookie.join('\n')
    expect(cookie).toMatch(/HttpOnly/)
    expect(cookie).toMatch(/SameSite=Lax/)
    expect(cookie).toMatch(/Path=\//)
    responses.push(await b.login('secret-keeper', '/shared'))
    responses.push(await b.request('POST', '/api/share/join'))
    await t.f.owner.request('POST', t.api(`/links/${read.link.id}/revoke`), { json: {} })
    responses.push(await b.request('POST', '/api/share/open', { json: { token: read.token } }))
    responses.push(await b.request('POST', '/api/share/open', { json: { token: read.token.slice(1) + 'x' } }))
    responses.push(await b.get(t.api()))
    for (const res of responses) {
      for (const token of tokens) {
        expect(res.text).not.toContain(token)
        expect(res.location ?? '').not.toContain(token)
      }
      expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    }
    const logged = JSON.stringify(t.logs)
    expect(t.logs.some((l) => l.event === 'share.open.rejected')).toBe(true)
    for (const token of tokens) expect(logged).not.toContain(token)
    // DB의 모든 문자열 칸에 토큰이 없다(해시만).
    const tables = (t.h.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
    for (const table of tables) {
      const dump = JSON.stringify(t.h.store.db.prepare(`SELECT * FROM "${table}"`).all())
      for (const token of tokens) expect(dump, table).not.toContain(token)
    }
  })

  it('모르는 토큰, 형식이 틀린 토큰은 같은 응답이고, 주소별로 열기 시도를 제한한다', async () => {
    await t.close()
    t = await startSharing({ openPerMinute: 5 })
    const b = t.browser()
    const a = await b.request('POST', '/api/share/open', { json: { token: 'x'.repeat(43) } })
    const c = await b.request('POST', '/api/share/open', { json: { token: 'short' } })
    expect({ status: a.status, text: a.text }).toEqual({ status: 404, text: c.text })
    for (let i = 0; i < 3; i++) await b.request('POST', '/api/share/open', { json: { token: 'y'.repeat(43) } })
    const { token } = await t.link({ kind: 'read' })
    // 맞는 토큰도 제한에 걸린다(추측과 구별하지 않는다). 다음 1분에 다시 열린다.
    expect((await b.request('POST', '/api/share/open', { json: { token } })).status).toBe(429)
    t.h.clock.now += 60_000
    expect((await b.request('POST', '/api/share/open', { json: { token } })).status).toBe(200)
  })

  it('쿠키에 넣은 토큰도 추측 제한을 받는다. 한도를 넘은 주소는 맞는 토큰도 쓰지 못하다가 다음 1분에 다시 쓴다', async () => {
    await t.close()
    t = await startSharing({ missesPerMinute: 10 })
    const { token } = await t.link({ kind: 'read' })
    const b = t.browser()
    const fakes = (n: number, from = 0) => Array.from({ length: n }, (_, i) => String(from + i).padStart(43, 'q'))
    const cookieName = 'hr_share'
    b.cookies.set(cookieName, fakes(8).join('.'))
    expect((await b.get('/api/share')).status).toBe(200)
    // 같은 값을 다시 보내는 것은 세지 않는다.
    expect((await b.get('/api/share')).status).toBe(200)
    // 다른 8개를 더 맞춰 보면 한도(10)를 넘는다.
    b.cookies.set(cookieName, fakes(8, 8).join('.'))
    expect((await b.get('/api/share')).status).toBe(429)
    // 이제 맞는 토큰을 섞어도 어느 경로로도 알 수 없다.
    b.cookies.set(cookieName, [token, ...fakes(7, 16)].join('.'))
    const listed = await b.get('/api/share')
    expect(listed.status).toBe(429)
    expect(listed.text).not.toContain(t.f.spaceId)
    expect((await b.get(t.api())).status).toBe(404)
    expect((await b.request('POST', '/api/share/open', { json: { token } })).status).toBe(429)
    await b.login('guesser')
    expect((await b.request('POST', '/api/share/join')).status).toBe(429)
    // 시간 창이 지나면 맞는 토큰만 있는 쿠키는 다시 쓴다.
    t.h.clock.now += 60_000
    b.cookies.set(cookieName, token)
    expect((await b.get(t.api())).status).toBe(200)
    expect((await b.get('/api/share')).data.links).toHaveLength(1)
  })

  it('모르는 토큰은 쿠키에서 지운다', async () => {
    const { token } = await t.link({ kind: 'read' })
    const b = t.browser()
    b.cookies.set('hr_share', [token, 'q'.repeat(43)].join('.'))
    const res = await b.get('/api/share')
    expect(res.data.links).toHaveLength(1)
    expect(b.cookies.get('hr_share')).toBe(token)
  })

  it('다른 사이트에서는 링크를 열 수 없고(Origin), 토큰은 주소로 받지 않는다', async () => {
    const { token } = await t.link({ kind: 'read' })
    const b = t.browser()
    expect((await b.request('POST', '/api/share/open', { json: { token }, origin: 'https://evil.example' })).status).toBe(403)
    expect((await b.get(`/api/share/open?token=${token}`)).status).toBe(404)
    expect((await b.get(`/api/share?token=${token}`)).data.links).toEqual([])
  })
})

describe('권한 함수와 링크', () => {
  it('구성원 역할이 링크보다 먼저이고, 에이전트 토큰은 링크로 넓어지지 않는다', async () => {
    const pass = { linkId: 'l', spaceId: t.f.spaceId, options: { photos: false, underlay: false, memos: false } }
    const outsider: Principal = { kind: 'user', userId: t.f.ids.outsider, sessionId: 's', links: [pass] }
    expect(await authorize(t.h.store, outsider, t.f.spaceId, 'view')).toMatchObject({ ok: true, role: 'reader', link: pass })
    const token: Principal = { kind: 'user', userId: t.f.ids.outsider, sessionId: 's', scope: 'reader', links: [pass] }
    expect(await resolveRole(t.h.store, token, t.f.spaceId)).toBeNull()
    const writer: Principal = { kind: 'user', userId: t.f.ids.writer, sessionId: 's', links: [pass] }
    expect(await authorize(t.h.store, writer, t.f.spaceId, 'viewImages')).toMatchObject({ ok: true, role: 'writer', link: null })
    // 링크는 그 공간에만
    expect(await resolveRole(t.h.store, { kind: 'anonymous', links: [pass] }, 'other-space')).toBeNull()
  })
})

describe('링크 경로의 경계', () => {
  it('읽기 링크로 열리는 공간 경로는 보기, 이력 보기, (고른 경우) 메모 읽기뿐이다', () => {
    const open = t.h.app.routes.filter((r) => r.access.kind === 'space' && ['view', 'viewHistory', 'viewMemos'].includes(r.access.action))
      .map((r) => `${r.method} ${r.path}`).sort()
    // 이 목록이 바뀌면 새 경로가 읽기 링크에 무엇을 보여 주는지(SH-6) 확인하고 고친다.
    expect(open).toEqual([
      'GET /api/spaces/:spaceId',
      'GET /api/spaces/:spaceId/branches',
      'GET /api/spaces/:spaceId/commits',
      'GET /api/spaces/:spaceId/commits/:commitId',
      'GET /api/spaces/:spaceId/images/:hash',
      'GET /api/spaces/:spaceId/memos',
      'POST /api/spaces/:spaceId/leave',
    ].sort())
  })
})

const memoPlace = { levelId: 'level', point: { x: 100, y: 200 }, rooms: [{ id: 'room', name: '거실' }], label: '소파' }
const SECRET = '비밀 메모 본문'

/** 쓰기 권한자가 메모를 하나 쓴다. */
async function writeMemo(id = 'm1') {
  const res = await t.f.writer.request('POST', '/api/memos', {
    json: { memo: { id, homeId: t.f.spaceId, target: { kind: 'placement', id: 'sofa' }, place: memoPlace, text: SECRET } },
  })
  expect(res.status).toBe(200)
  return res.data.memo
}

/** 메모 경로(M3-12)를 링크 방문자로 하나씩 불러 본다. 본문은 메모를 바꾸려는 실제 요청이다. */
function memoAttempts(memoId: string): { method: string; path: string; json?: unknown }[] {
  const q = `?id=${memoId}&space=${t.f.spaceId}`
  return [
    { method: 'GET', path: '/api/memos' },
    { method: 'GET', path: `/api/memos?space=${t.f.spaceId}` },
    { method: 'GET', path: '/api/memos/spaces' },
    { method: 'GET', path: `/api/memos/item${q}` },
    { method: 'POST', path: '/api/memos', json: { memo: { id: 'm-new', homeId: t.f.spaceId, target: { kind: 'home' }, place: null, text: 'x' } } },
    { method: 'PATCH', path: `/api/memos/item${q}`, json: { patch: { text: '고침' } } },
    { method: 'POST', path: `/api/memos/item/done${q}`, json: { done: true } },
    { method: 'POST', path: `/api/memos/item/place${q}`, json: { place: null } },
    { method: 'DELETE', path: `/api/memos/item${q}` },
    { method: 'POST', path: `/api/memos/restore?space=${t.f.spaceId}`, json: { memos: [] } },
  ]
}

describe('메모와 읽기 링크(SH-6)', () => {
  it('메모 경로가 모두 서버에 있고 시험이 그 경로를 빠짐없이 부른다', () => {
    const memoRoutes = t.h.app.routes.filter((r) => r.path.startsWith('/api/memos')).map((r) => `${r.method} ${r.path}`).sort()
    const tried = [...new Set(memoAttempts('m1').map((a) => `${a.method} ${a.path.split('?')[0]}`))].sort()
    expect(memoRoutes.length).toBeGreaterThan(0)
    expect(tried).toEqual(memoRoutes)
    expect(t.h.app.liveRoutes.map((r) => r.path)).toContain('/api/spaces/:spaceId/memos/live')
  })

  for (const memos of [false, true]) {
    it(`메모 ${memos ? '포함' : '제외'} 링크 방문자는 메모 경로(M3-12)로 읽지도 쓰지도 못한다`, async () => {
      const written = await writeMemo()
      const { token } = await t.link({ kind: 'read', include: { memos } })
      const anonymous = (await visitor(token)).b
      const outsider = (await visitor(token, `memo-outsider-${memos}`)).b
      for (const b of [anonymous, outsider]) {
        for (const a of memoAttempts(written.id)) {
          const res = await b.request(a.method, a.path, a.json === undefined ? {} : { json: a.json })
          expect(res.text, `${a.method} ${a.path}`).not.toContain(SECRET)
          // 볼 수 없는 메모 지우기는 없는 메모처럼 204다(M3-12). 지워지지 않았는지는 아래에서 본다.
          if (a.method !== 'GET' && a.method !== 'DELETE') expect(res.status, `${a.method} ${a.path}`).toBeGreaterThanOrEqual(400)
        }
        // 로그인하지 않았으면 업그레이드 거절, 로그인했으면 받은 뒤 closed(FORBIDDEN)로 닫힌다.
        const conn = await b.connect(`/api/spaces/${t.f.spaceId}/memos/live`)
        if ('status' in conn) expect(conn.status).toBe(403)
        else expect((await closed(conn.socket)).code).toBe(4403)
      }
      // 메모는 그대로다.
      const after = (await t.f.writer.get(`/api/memos/item?id=${written.id}&space=${t.f.spaceId}`)).data.memo
      expect(after).toMatchObject({ text: SECRET, done: false })
      expect((await t.f.writer.get(`/api/memos?space=${t.f.spaceId}`)).data.memos).toHaveLength(1)
    })
  }

  it('메모를 넣기로 고른 링크만 공간 메모 읽기 경로로 읽고, 작성자는 이름만 받는다', async () => {
    await writeMemo()
    const off = (await visitor((await t.link({ kind: 'read' })).token)).b
    const on = (await visitor((await t.link({ kind: 'read', include: { memos: true } })).token)).b
    const path = t.api('/memos')
    const denied = await off.get(path)
    expect(denied.status).toBe(403)
    expect(denied.text).not.toContain(SECRET)
    const res = await on.get(path)
    expect(res.status).toBe(200)
    expect(res.data.memos).toHaveLength(1)
    const memo = res.data.memos[0]
    expect(memo).toMatchObject({ id: 'm1', homeId: t.f.spaceId, text: SECRET, done: false, author: { name: 'writer' } })
    expect(Object.keys(memo.author)).toEqual(['name'])
    expect(res.text).not.toContain(t.f.ids.writer)
    expect(res.text).not.toContain('@example.com')
    // 읽기 권한자(로그인 구성원)에게는 지금처럼 보이지 않고, 쓰기 권한자는 원래 모양으로 본다.
    expect((await t.f.reader.get(path)).status).toBe(403)
    expect((await t.f.writer.get(path)).data.memos[0].author).toEqual({ id: t.f.ids.writer, name: 'writer' })
    // 링크 옵션은 그 공간에만이다.
    const other = (await t.f.owner.request('POST', '/api/spaces', { json: { name: '다른 집' } })).data.id
    expect((await on.get(t.api('/memos', other))).status).toBe(404)
  })

  it('동작 단위로도 메모 쓰기는 어떤 링크에도 열리지 않는다', async () => {
    for (const memos of [false, true]) {
      const pass = { linkId: 'l', spaceId: t.f.spaceId, options: { photos: true, underlay: true, memos } }
      const p: Principal = { kind: 'anonymous', links: [pass] }
      expect((await authorize(t.h.store, p, t.f.spaceId, 'viewMemos')).ok).toBe(memos)
      expect(await authorize(t.h.store, p, t.f.spaceId, 'writeMemo')).toMatchObject({ ok: false, status: 403 })
      expect(await authorize(t.h.store, p, t.f.spaceId, 'viewImages')).toMatchObject({ ok: false, status: 403 })
    }
  })
})
