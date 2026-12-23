import type { Scene } from '@home-renderer/scene-core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { historyRoutes } from '../src/history/routes.ts'
import { HistoryService, historyFirstScene } from '../src/history/service.ts'
import { createHistoryStores } from '../src/history/store.ts'
import { SpaceTrash } from '../src/history/trash.ts'
import { MOVE_COMMIT_MESSAGE, moveRoutes } from '../src/moves/routes.ts'
import { RoomManager } from '../src/rooms/manager.ts'
import { createRoomStores } from '../src/rooms/store.ts'
import { BodySlots } from '../src/http/io.ts'
import { Browser, partialRequest, startServer, type Harness } from './helpers.ts'
import { png } from './image-fixtures.ts'
import { LEVEL, smallScene } from './rooms/helpers.ts'

let h: Harness
let rooms: RoomManager
let trash: SpaceTrash
let owner: Browser
let other: Browser
let slots: BodySlots
/** 디스크 부족 흉내(M3-17) */
let diskLow = false
let seq = 0
const requestId = () => `move-test-${++seq}-abcdef`

beforeEach(async () => {
  diskLow = false
  h = await startServer({
    withRoutes: (store, now) => {
      const stores = createHistoryStores(store.db, { now })
      rooms = new RoomManager({ db: store.db, now, firstScene: historyFirstScene(stores) })
      const history = new HistoryService({ db: store.db, rooms, stores, now, noticeMs: 0 })
      trash = new SpaceTrash({ db: store.db, now })
      const historyPart = historyRoutes({ history, trash, rooms })
      slots = new BodySlots(1, 2)
      const movePart = moveRoutes({ db: store.db, rooms, history, images: { status: (s, i) => h.storage.images.status(s, i) }, slots, bodyTiming: { idleMs: 300, totalMs: 1500 }, disk: { allowsUploads: () => !diskLow } })
      return (deps) => [...historyPart(deps), ...movePart(deps)]
    },
  })
  owner = new Browser(h)
  other = new Browser(h)
  await owner.login('owner')
  await other.login('other')
})
afterEach(async () => {
  await rooms.close()
  await h.close()
})

/** 평면도 배경 이미지가 깔린 장면 */
function sceneWithPhoto(imageId: string): Scene {
  const scene = smallScene()
  scene.levels[LEVEL] = { ...scene.levels[LEVEL]!, underlay: { imageId, width: 4, height: 3, position: { x: 0, y: 0 }, mmPerPixel: 10 } }
  return scene
}

async function upload(b: Browser, spaceId: string, bytes: Buffer) {
  const res = await b.request('POST', `/api/spaces/${spaceId}/images`, { body: bytes, contentType: 'image/png' })
  expect([200, 201]).toContain(res.status)
  return res.data.id as string
}

describe('집 옮기기(M3-13)', () => {
  it('같은 요청 id로 여러 번 시작해도 공간은 하나다', async () => {
    const id = requestId()
    const results = await Promise.all([1, 2, 3].map(() => owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })))
    const spaceIds = new Set(results.map((r) => r.data.spaceId))
    expect(spaceIds.size).toBe(1)
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201])
    const spaces = await owner.get('/api/spaces')
    expect(spaces.data.spaces).toHaveLength(1)
    expect(spaces.data.spaces[0]).toMatchObject({ name: '우리 집', role: 'owner' })
    // 다른 사람의 같은 요청 id는 다른 옮기기다.
    const theirs = await other.request('POST', '/api/moves', { json: { requestId: id, name: '남의 집' } })
    expect(theirs.status).toBe(201)
    expect(theirs.data.spaceId).not.toBe([...spaceIds][0])
  })

  it('디스크가 부족하면 첫 장면을 본문을 읽기 전에 507로 거절하고, 공간이 생기면 같은 요청으로 이어 간다(M3-17)', async () => {
    const id = requestId()
    const spaceId = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data.spaceId as string
    diskLow = true
    const pending = partialRequest(owner, `/api/spaces/${spaceId}/move/scene?requestId=${id}`, '{', 1024 * 1024)
    const refused = await pending.response
    pending.abort()
    expect(refused.status).toBe(507)
    expect(JSON.parse(refused.body)).toEqual({ error: 'DISK_FULL' })
    diskLow = false
    const put = await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene: smallScene() } })
    expect(put.status).toBe(200)
  })

  it('장면을 넣고 끝내면 첫 커밋에 같은 장면이 있고, 끝낸 뒤 다시 보내도 같은 결과다', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    const imageId = await upload(owner, spaceId, png({ seed: 3 }))
    const scene = sceneWithPhoto(imageId)
    const put = await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene } })
    expect(put.status).toBe(200)
    const finish = await owner.request('POST', `/api/spaces/${spaceId}/move/finish`, { json: { requestId: id, sceneToken: put.data.sceneToken } })
    expect(finish.status).toBe(200)
    expect(finish.data).toMatchObject({ state: 'done', spaceId })
    const commit = await owner.get(`/api/spaces/${spaceId}/commits/${finish.data.commitId}`)
    expect(commit.data.commit.message).toBe(MOVE_COMMIT_MESSAGE)
    expect(commit.data.scene).toEqual(scene)
    const again = await owner.request('POST', `/api/spaces/${spaceId}/move/finish`, { json: { requestId: id, sceneToken: put.data.sceneToken } })
    expect(again.data).toEqual(finish.data)
    // 끝난 뒤에는 장면을 바꿀 수 없다.
    const late = await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene } })
    expect(late.status).toBe(409)
    expect(late.data.error).toBe('DONE')
    const moves = await owner.get('/api/moves')
    expect(moves.data.moves).toEqual([finish.data])
    expect((await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data).toEqual(finish.data)
  })

  it('끝내기 전에는 장면을 다시 보내 바꿀 수 있고, 마지막에 보낸 장면이 아니면 끝내지 않는다', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    const first = await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene: smallScene() } })
    // 첫 장면이 들어간 뒤 방이 열려 있어도 바꾼다.
    expect(await rooms.open(spaceId, 'main')).not.toBeNull()
    const changed = smallScene()
    changed.walls.w2 = { id: 'w2', levelId: LEVEL, start: { x: 0, y: 1000 }, end: { x: 3000, y: 1000 }, thickness: 100 }
    const second = await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene: changed } })
    expect(second.status).toBe(200)
    expect(second.data.sceneToken).not.toBe(first.data.sceneToken)
    // 작업본 교체의 원인은 이사(move)다. 그사이 연 탭은 되돌리기가 아니라 이 원인으로 알린다(M5-8 후속).
    expect(await createRoomStores(h.store.db).forSpace(spaceId).logRange('main')).toMatchObject({ cause: 'move' })
    const stale = await owner.request('POST', `/api/spaces/${spaceId}/move/finish`, { json: { requestId: id, sceneToken: first.data.sceneToken } })
    expect(stale.status).toBe(409)
    expect(stale.data.error).toBe('SCENE_CHANGED')
    const done = await owner.request('POST', `/api/spaces/${spaceId}/move/finish`, { json: { requestId: id, sceneToken: second.data.sceneToken } })
    const commit = await owner.get(`/api/spaces/${spaceId}/commits/${done.data.commitId}`)
    expect(Object.keys(commit.data.scene.walls).sort()).toEqual(['w1', 'w2'])
  })

  it('장면이 가리키는 이미지가 공간에 없으면 받지 않는다', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    // 다른 공간에 올린 이미지는 이 공간의 것이 아니다(M3-6 기준 3).
    const elsewhere = (await other.request('POST', '/api/moves', { json: { requestId: requestId(), name: '남의 집' } })).data.spaceId
    const foreign = await upload(other, elsewhere, png({ seed: 9 }))
    const res = await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene: sceneWithPhoto(foreign) } })
    expect(res.status).toBe(409)
    expect(res.data).toEqual({ error: 'MISSING_IMAGES', ids: [foreign] })
  })

  it('형식이 틀리거나 층이 없거나 너무 큰 장면은 받지 않는다', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    const send = (scene: unknown) => owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene } })
    expect((await send({ schemaVersion: 2 })).data.error).toBe('INVALID_SCENE')
    expect((await send({ ...smallScene(), levels: {}, walls: {} })).data.error).toBe('INVALID_SCENE')
    expect((await send({ ...smallScene(), schemaVersion: 99 })).data.error).toBe('NEWER')
    const big = smallScene()
    for (let i = 0; i < 700; i++) big.walls[`x${i}`] = { id: `x${i}`, levelId: LEVEL, start: { x: i * 10, y: 5000 }, end: { x: i * 10, y: 6000 }, thickness: 100 }
    const res = await send(big)
    expect(res.status).toBe(422)
    expect(res.data).toEqual({ error: 'TOO_BIG', problem: 'lines' })
  })

  it('남의 옮기기에는 장면을 넣거나 끝낼 수 없다', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    // 구성원이 아니면 공간이 없는 것과 같다.
    const res = await other.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene: smallScene() } })
    expect(res.status).toBe(404)
    // 다른 요청 id로는 이 공간을 옮기지 않는다.
    const wrong = await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${requestId()}`, { json: { requestId: requestId(), scene: smallScene() } })
    expect(wrong.status).toBe(409)
    expect(wrong.data.error).toBe('NOT_MOVING')
  })

  it('옮기던 공간을 지우면 같은 요청으로 이어 가지 않고 목록에서도 빠진다', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    trash.trash(spaceId, (await owner.me())!.id)
    const res = await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })
    expect(res.status).toBe(410)
    expect((await owner.get('/api/moves')).data.moves).toEqual([])
  })

  it('첫 장면 요청은 기본 본문 한도(16KB)보다 커도 받는다', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    const scene = smallScene()
    for (let i = 0; i < 300; i++) scene.walls[`x${i}`] = { id: `x${i}`, levelId: LEVEL, start: { x: i * 10, y: 5000 }, end: { x: i * 10 + 5, y: 5000 }, thickness: 100 }
    expect(JSON.stringify(scene).length).toBeGreaterThan(16 * 1024)
    const res = await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { requestId: id, scene } })
    expect(res.status).toBe(200)
  })

  it('큰 본문을 읽기 전에 이 사람의 끝나지 않은 옮기기인지 본다(M3-18 보안)', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    const big = 15 * 1024 * 1024
    // 요청 id가 없거나, 내 옮기기가 아니면 본문을 다 보내지 않아도 바로 답한다.
    for (const [query, status] of [['', 400], [`?requestId=${requestId()}`, 409]] as const) {
      const r = partialRequest(owner, `/api/spaces/${spaceId}/move/scene${query}`, '{"scene":', big)
      expect((await r.response).status).toBe(status)
      r.abort()
    }
    expect(slots.inUse).toBe(0)
    // 끝낸 옮기기도 읽기 전에 거절한다.
    const scene = smallScene()
    const token = (await owner.request('POST', `/api/spaces/${spaceId}/move/scene?requestId=${id}`, { json: { scene } })).data.sceneToken
    expect((await owner.request('POST', `/api/spaces/${spaceId}/move/finish`, { json: { requestId: id, sceneToken: token } })).status).toBe(200)
    const done = partialRequest(owner, `/api/spaces/${spaceId}/move/scene?requestId=${id}`, '{"scene":', big)
    expect(await done.response).toMatchObject({ status: 409, body: expect.stringContaining('DONE') })
    done.abort()
    // 본문의 요청 id가 쿼리와 다르면 받지 않는다.
    const other = requestId()
    const second = (await owner.request('POST', '/api/moves', { json: { requestId: other, name: '둘째' } })).data.spaceId
    expect((await owner.request('POST', `/api/spaces/${second}/move/scene?requestId=${other}`, { json: { requestId: id, scene } })).status).toBe(400)
  })

  it('첫 장면을 받는 동시 수를 사람마다, 서버 전체로 묶는다(M3-18 보안)', async () => {
    const third = new Browser(h)
    await third.login('third')
    const start = async (b: Browser) => {
      const id = requestId()
      const { spaceId } = (await b.request('POST', '/api/moves', { json: { requestId: id, name: '집' } })).data
      return `/api/spaces/${spaceId}/move/scene?requestId=${id}`
    }
    const body = JSON.stringify({ scene: smallScene() })
    const waitFor = async (n: number) => {
      for (let i = 0; i < 200 && slots.inUse !== n; i++) await new Promise((r) => setTimeout(r, 5))
      expect(slots.inUse).toBe(n)
    }
    const a = partialRequest(owner, await start(owner), body.slice(0, 10), Buffer.byteLength(body))
    await waitFor(1)
    // 같은 사람의 둘째 요청은 본문을 읽지 않고 429
    const mine = partialRequest(owner, await start(owner), body.slice(0, 10), Buffer.byteLength(body))
    expect(await mine.response).toMatchObject({ status: 429, body: expect.stringContaining('BUSY') })
    mine.abort()
    const b = partialRequest(other, await start(other), body.slice(0, 10), Buffer.byteLength(body))
    await waitFor(2)
    // 서버 전체 자리가 차면 다른 사람도 429
    const full = partialRequest(third, await start(third), body.slice(0, 10), Buffer.byteLength(body))
    expect((await full.response).status).toBe(429)
    full.abort()
    // 다 받으면 자리를 놓는다. 끊긴 요청도 놓는다.
    a.finish(body.slice(10))
    expect((await a.response).status).toBe(200)
    b.abort()
    await waitFor(0)
    expect((await third.request('POST', await start(third), { json: { scene: smallScene() } })).status).toBe(200)
  })

  it('본문을 느리게 보내거나 멈춘 연결은 시간 제한으로 끊고 자리를 놓는다(M3-18 보안)', async () => {
    const id = requestId()
    const { spaceId } = (await owner.request('POST', '/api/moves', { json: { requestId: id, name: '우리 집' } })).data
    const path = `/api/spaces/${spaceId}/move/scene?requestId=${id}`
    const body = JSON.stringify({ scene: smallScene() })
    // 멈춘 연결: 쉬는 시간(300ms)이 지나면 408
    const stalled = partialRequest(owner, path, body.slice(0, 10), Buffer.byteLength(body))
    const started = performance.now()
    expect(await stalled.response).toMatchObject({ status: 408, body: expect.stringContaining('TIMEOUT') })
    expect(performance.now() - started).toBeLessThan(1200)
    stalled.abort()
    expect(slots.inUse).toBe(0)
    // 조금씩 계속 보내는 연결: 전체 기한(1.5초)이 지나면 408
    const trickle = partialRequest(owner, path, body.slice(0, 1), Buffer.byteLength(body) + 10_000)
    let sent = 1
    const timer = setInterval(() => { trickle.write(' '); sent++ }, 100)
    try {
      expect((await trickle.response).status).toBe(408)
    } finally {
      clearInterval(timer)
      trickle.abort()
    }
    expect(sent).toBeGreaterThan(5)
    expect(slots.inUse).toBe(0)
    // 그 뒤 정상 요청은 받는다.
    expect((await owner.request('POST', path, { json: { scene: smallScene() } })).status).toBe(200)
  })

  it('옮길 집의 이름도 공간 이름과 같이 제어 문자와 글 방향을 바꾸는 문자를 거절한다(M3-18 보안)', async () => {
    for (const name of ['a\u0007b', '\u202e집', '첫\n둘']) {
      expect((await owner.request('POST', '/api/moves', { json: { requestId: requestId(), name } })).status).toBe(400)
    }
    expect((await owner.request('POST', '/api/moves', { json: { requestId: requestId(), name: '우리 집 🏠' } })).status).toBe(201)
  })

  it('로그인 상태는 로그인하지 않아도 200으로 알린다', async () => {
    const anonymous = new Browser(h)
    expect(await anonymous.get('/api/session')).toMatchObject({ status: 200, data: { user: null } })
    const me = await owner.get('/api/session')
    expect(me.data.user).toMatchObject({ name: 'owner', email: 'owner@example.com' })
  })
})
