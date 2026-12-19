import 'fake-indexeddb/auto'
import { sampleItem } from '@home-renderer/furniture/testing'
import { documentLibraryStore } from '@home-renderer/furniture'
import { createMemoryMemoStore, type MemoStore } from '@home-renderer/memo/core'
import type { Platform } from '@home-renderer/platform'
import { createMemoryPlatform } from '@home-renderer/platform/web'
import {
  addEntity, applyChanges, boxVersion, parseScene, placeFurniture, sceneImages, updateEntity, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { createHttpLibraryStore } from '@home-renderer/server/library-client'
import { createHttpMemoStore } from '@home-renderer/server/memo-client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { documentName, toDocument } from '../src/state/homes.ts'
import { Account } from '../src/state/server/account.ts'
import { OfflineError, ServerApi } from '../src/state/server/api.ts'
import { withoutMetadata } from '../src/state/server/clean-image.ts'
import { moveLibrary } from '../src/state/server/library-move.ts'
import { MoveMismatchError, listMoveRecords, moveDocumentName, moveHome, sameValue, type MemoMove } from '../src/state/server/move.ts'
import { pngBlob, startTestServer, type TestServer } from './server-support.ts'

let server: TestServer
let platform: Platform
let api: ServerApi
let user: { id: string }
let fetcher: typeof fetch
let localMemos: MemoStore

beforeEach(async () => {
  server = await startTestServer()
  platform = createMemoryPlatform()
  const login = await server.login('mover')
  fetcher = login.fetch
  user = { id: login.userId }
  api = new ServerApi({ baseUrl: server.base, fetch: fetcher })
  localMemos = createMemoryMemoStore()
})
afterEach(async () => {
  await server.close()
})

const memos = (): MemoMove => ({
  local: localMemos,
  server: (spaceId) => createHttpMemoStore({ spaceId, baseUrl: server.base, fetch: fetcher, retryFor: 0 }),
})
const deps = (over: Partial<Parameters<typeof moveHome>[0]> = {}) => ({
  documents: platform.documents, assets: platform.assets, api, user, memos: memos(), ...over,
})

/** 평면도 배경, 방 사진, 사진이 든 가구 사본과 그 배치가 있는 집 */
async function richScene(options: { photoText?: string } = {}): Promise<Scene> {
  const plan = await platform.assets.put(pngBlob({ seed: 1, width: 8, height: 6 }))
  const photo = await platform.assets.put(pngBlob({ seed: 2, ...(options.photoText !== undefined && { text: options.photoText }) }))
  const product = await platform.assets.put(pngBlob({ seed: 3, width: 8, height: 6 }))
  let scene = applyChanges(homeScene, updateEntity(homeScene, 'levels', 'level-1', {
    underlay: { imageId: plan, width: 8, height: 6, position: { x: 0, y: 0 }, mmPerPixel: 10 },
  }))
  scene = applyChanges(scene, addEntity(scene, 'photos', { id: 'p', roomId: 'room-living', imageId: photo, width: 4, height: 3 }))
  const version = { ...boxVersion({ width: 400, depth: 400, height: 800 }, '의자'), image: { imageId: product, width: 8, height: 6 } }
  scene = applyChanges(scene, placeFurniture(scene, version, { id: 'chair', levelId: 'level-1', position: { x: 1500, y: 1500, elevation: 0 }, rotation: 0 }))
  return scene
}

async function storeHome(id: string, scene: Scene, title = '우리 집') {
  return platform.documents.save(documentName(id), toDocument({ title, scene }), null)
}

/** 서버 집의 첫 커밋 장면 */
async function serverScene(spaceId: string): Promise<Scene> {
  const moves = await api.moves()
  const move = moves.find((m) => m.spaceId === spaceId)!
  return parseScene((await api.commit(spaceId, move.commitId!)).scene)
}

const imageIds = (scene: Scene) => sceneImages(scene).map((i) => i.imageId).sort()

describe('집 옮기기(M3-13)', () => {
  it('장면, 이미지, 가구 사본, 메모가 모두 같고 요소 id가 유지된다(기준 1)', async () => {
    const scene = await richScene()
    await storeHome('h1', scene)
    await localMemos.create({ id: 'memo-1', homeId: 'h1', target: { kind: 'room', id: 'room-living' }, place: null, text: '창가에 화분' })
    await localMemos.create({ id: 'memo-other', homeId: 'h2', target: { kind: 'home' }, place: null, text: '다른 집' })
    const steps: string[] = []
    const outcome = await moveHome(deps(), 'h1', { onProgress: (p) => { if (!steps.includes(p.step)) steps.push(p.step) } })
    expect(outcome).toMatchObject({ status: 'done', dropped: [], skippedMemos: 0 })
    if (outcome.status !== 'done') throw new Error()
    expect(steps).toEqual(['prepare', 'images', 'scene', 'memos', 'finish', 'verify'])

    const onServer = await serverScene(outcome.spaceId)
    expect(sameValue(onServer, scene)).toBe(true)
    expect(Object.keys(onServer.placements)).toContain('chair')
    expect(onServer.furnitureVersions).toEqual(scene.furnitureVersions)
    // 이미지 바이트가 서버에 그대로 있다.
    const urls = await api.imageUrls(outcome.spaceId, imageIds(scene))
    for (const id of imageIds(scene)) {
      const entry = urls[id]!
      expect(entry.status).toBe('ok')
      const res = await fetcher(server.base + (entry as { url: string }).url)
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(await (await platform.assets.get(id))!.arrayBuffer()))
    }
    const serverMemos = await memos().server(outcome.spaceId).list({ homeId: outcome.spaceId })
    expect(serverMemos.map((m) => [m.id, m.text, m.target])).toEqual([['memo-1', '창가에 화분', { kind: 'room', id: 'room-living' }]])

    // 서버 목록에 한 집, 이 기기에는 옮긴 기록이 남고 집은 그대로다.
    expect((await api.spaces()).map((s) => s.name)).toEqual(['우리 집'])
    expect((await listMoveRecords(platform.documents, user.id)).get('h1')).toMatchObject({ state: 'done', spaceId: outcome.spaceId })
    expect((await platform.documents.load(documentName('h1')))!.data).toEqual(toDocument({ title: '우리 집', scene }))
    // 다시 불러도 같은 집이다.
    expect(await moveHome(deps(), 'h1')).toMatchObject({ status: 'done', spaceId: outcome.spaceId })
    expect(await api.spaces()).toHaveLength(1)
  })

  it('메타데이터가 있는 옛 사진은 빼고 새 id로 바꿔 보내고, 보낸 장면의 참조를 모두 고친다', async () => {
    const scene = await richScene({ photoText: 'GPS 37.5,127.0' })
    await storeHome('h1', scene)
    const old = scene.photos.p!.imageId
    const outcome = await moveHome(deps(), 'h1')
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    const onServer = await serverScene(outcome.spaceId)
    const renamed = onServer.photos.p!.imageId
    expect(renamed).not.toBe(old)
    const bytes = new Uint8Array(await (await platform.assets.get(renamed))!.arrayBuffer())
    expect(Buffer.from(bytes).includes(Buffer.from('GPS'))).toBe(false)
    expect(imageIds(onServer)).not.toContain(old)
    // 사진만 다르고 나머지는 같다.
    expect(sameValue({ ...onServer, photos: {} }, { ...scene, photos: {} })).toBe(true)
  })

  it('이미지 전송 중 끊겨도 이어서 하면 집은 하나이고, 이미 올린 이미지는 다시 보내지 않는다(기준 2)', async () => {
    await storeHome('h1', await richScene())
    let uploads = 0
    let failAt = 2
    const flaky: typeof fetch = async (input, init) => {
      if (String(input).endsWith('/images') && init?.method === 'POST') {
        uploads += 1
        if (uploads === failAt) throw new TypeError('끊김')
      }
      return fetcher(input, init)
    }
    const flakyApi = new ServerApi({ baseUrl: server.base, fetch: flaky })
    await expect(moveHome(deps({ api: flakyApi }), 'h1')).rejects.toBeInstanceOf(OfflineError)
    expect((await listMoveRecords(platform.documents, user.id)).get('h1')?.state).toBe('started')
    expect(await api.moves()).toMatchObject([{ state: 'pending' }])
    failAt = -1
    uploads = 0
    const outcome = await moveHome(deps({ api: flakyApi }), 'h1')
    expect(outcome.status).toBe('done')
    // 앞서 올린 한 장은 건너뛰고 남은 두 장만 보낸다.
    expect(uploads).toBe(2)
    expect(await api.spaces()).toHaveLength(1)
  })

  it('서버 오류로 끝내지 못해도 이어서 하면 같은 집으로 끝난다(기준 2)', async () => {
    await storeHome('h1', await richScene())
    let broken = true
    const failing: typeof fetch = async (input, init) => {
      if (broken && String(input).endsWith('/move/finish')) return new Response(JSON.stringify({ error: 'INTERNAL' }), { status: 500, headers: { 'content-type': 'application/json' } })
      return fetcher(input, init)
    }
    await expect(moveHome(deps({ api: new ServerApi({ baseUrl: server.base, fetch: failing }) }), 'h1')).rejects.toMatchObject({ status: 500 })
    broken = false
    const outcome = await moveHome(deps({ api: new ServerApi({ baseUrl: server.base, fetch: failing }) }), 'h1')
    expect(outcome.status).toBe('done')
    expect(await api.spaces()).toHaveLength(1)
  })

  it('끝낸 뒤 이 기기에 적기 전에 끊겼으면 다시 불렀을 때 서버의 옮긴 집으로 끝난다', async () => {
    await storeHome('h1', await richScene())
    const lost: typeof fetch = async (input, init) => {
      const res = await fetcher(input, init)
      if (String(input).endsWith('/move/finish')) throw new TypeError('응답을 잃음')
      return res
    }
    await expect(moveHome(deps({ api: new ServerApi({ baseUrl: server.base, fetch: lost }) }), 'h1')).rejects.toBeInstanceOf(OfflineError)
    const outcome = await moveHome(deps(), 'h1')
    expect(outcome.status).toBe('done')
    expect(await api.spaces()).toHaveLength(1)
  })

  it('옮기는 사이 다른 탭에서 저장하면 완료로 처리하지 않고 저장된 새 내용으로 다시 맞춘다(기준 3)', async () => {
    const scene = await richScene()
    await storeHome('h1', scene)
    let edited: Scene | null = null
    const meddling: typeof fetch = async (input, init) => {
      const res = await fetcher(input, init)
      // 첫 장면을 보낸 직후 다른 탭이 벽 두께를 바꿔 저장한다.
      if (!edited && String(input).includes('/move/scene?')) {
        const stored = (await platform.documents.load(documentName('h1')))!
        const wall = Object.keys(scene.walls)[0]!
        edited = applyChanges(scene, updateEntity(scene, 'walls', wall, { thickness: 321 }))
        await platform.documents.save(documentName('h1'), toDocument({ title: '우리 집', scene: edited }), stored.revision)
      }
      return res
    }
    const outcome = await moveHome(deps({ api: new ServerApi({ baseUrl: server.base, fetch: meddling }) }), 'h1')
    if (outcome.status !== 'done') throw new Error()
    expect(sameValue(await serverScene(outcome.spaceId), edited)).toBe(true)
  })

  it('없는 이미지는 무엇이 빠지는지 알리고, 사용자가 빼기로 하면 빼고 옮긴다(기준 4)', async () => {
    const scene = await richScene()
    await storeHome('h1', scene)
    // 다른 기기의 백업에서 이미지만 빠진 경우와 같다.
    const ghost = 'f'.repeat(64) + ':image/png'
    const withGhost = applyChanges(scene, updateEntity(scene, 'levels', 'level-1', { underlay: { ...scene.levels['level-1']!.underlay!, imageId: ghost } }))
    const stored = (await platform.documents.load(documentName('h1')))!
    await platform.documents.save(documentName('h1'), toDocument({ title: '우리 집', scene: withGhost }), stored.revision)

    const first = await moveHome(deps(), 'h1')
    expect(first).toEqual({ status: 'needsDecision', problems: [{ imageId: ghost, reason: 'missing', uses: ['underlay'] }] })
    // 묻는 동안에는 서버에 아무것도 만들지 않는다.
    expect(await api.spaces()).toEqual([])
    const outcome = await moveHome(deps(), 'h1', { drop: new Set([ghost]) })
    if (outcome.status !== 'done') throw new Error()
    expect(outcome.dropped).toEqual([ghost])
    const onServer = await serverScene(outcome.spaceId)
    expect(onServer.levels['level-1']!.underlay).toBeUndefined()
    expect(onServer.photos.p).toBeDefined()
  })

  it('서버가 받지 않는 이미지(너무 큼)도 무엇인지 알리고 사용자가 정한다(기준 4)', async () => {
    const huge = await platform.assets.put(pngBlob({ seed: 5, width: 5000, height: 1 }))
    const scene = applyChanges(homeScene, addEntity(homeScene, 'photos', { id: 'p', roomId: 'room-living', imageId: huge, width: 5000, height: 1 }))
    await storeHome('h1', scene)
    const first = await moveHome(deps(), 'h1')
    expect(first).toEqual({ status: 'needsDecision', problems: [{ imageId: huge, reason: 'rejected', code: 'TOO_LARGE', uses: ['photo'] }] })
    const outcome = await moveHome(deps(), 'h1', { drop: new Set([huge]) })
    if (outcome.status !== 'done') throw new Error()
    expect((await serverScene(outcome.spaceId)).photos).toEqual({})
    // 서버 공간은 처음 만든 것 하나다.
    expect(await api.spaces()).toHaveLength(1)
  })

  it('옮기던 서버 집을 지웠으면 다시 옮길 때 새 집으로 옮긴다', async () => {
    await storeHome('h1', await richScene())
    const failing: typeof fetch = async (input, init) => {
      if (String(input).includes('/move/scene?')) throw new TypeError('끊김')
      return fetcher(input, init)
    }
    await expect(moveHome(deps({ api: new ServerApi({ baseUrl: server.base, fetch: failing }) }), 'h1')).rejects.toBeInstanceOf(OfflineError)
    const [pending] = await api.moves()
    server.trash.trash(pending!.spaceId, user.id)
    const outcome = await moveHome(deps(), 'h1')
    if (outcome.status !== 'done') throw new Error()
    expect(outcome.spaceId).not.toBe(pending!.spaceId)
    expect((await api.spaces()).map((s) => s.id)).toEqual([outcome.spaceId])
  })

  it('남이 쓴 메모는 서버가 건너뛰고 그 수를 알린다', async () => {
    await storeHome('h1', homeScene)
    await localMemos.restore([{
      id: 'theirs', homeId: 'h1', target: { kind: 'home' }, place: null, text: '남의 메모', done: false,
      author: { id: 'someone', name: '누군가' }, origin: null, createdAt: 1, updatedAt: 1,
    }])
    await localMemos.create({ id: 'mine', homeId: 'h1', target: { kind: 'home' }, place: null, text: '내 메모' })
    const outcome = await moveHome(deps(), 'h1')
    expect(outcome).toMatchObject({ status: 'done', skippedMemos: 1 })
    if (outcome.status !== 'done') throw new Error()
    expect((await memos().server(outcome.spaceId).list()).map((m) => m.id)).toEqual(['mine'])
  })

  it('서버의 집이 다르면 완료로 적지 않고, 다시 불러도 대조하며, 새로 옮기기를 골라야 끝난다', async () => {
    await storeHome('h1', await richScene())
    // 서버가 돌려준 첫 커밋의 장면이 보낸 것과 다르다(벽 두께가 다름).
    const altered: typeof fetch = async (input, init) => {
      const res = await fetcher(input, init)
      if (!/\/commits\//.test(String(input))) return res
      const body = await res.json() as { scene: Scene }
      const wall = Object.keys(body.scene.walls)[0]!
      body.scene.walls[wall] = { ...body.scene.walls[wall]!, thickness: 999 }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const wrong = deps({ api: new ServerApi({ baseUrl: server.base, fetch: altered }) })
    await expect(moveHome(wrong, 'h1')).rejects.toBeInstanceOf(MoveMismatchError)
    expect((await listMoveRecords(platform.documents, user.id)).get('h1')?.state).toBe('started')
    // 서버 쪽은 이미 끝났지만, 다시 불러도 대조해서 완료로 적지 않는다.
    await expect(moveHome(wrong, 'h1')).rejects.toBeInstanceOf(MoveMismatchError)
    expect((await listMoveRecords(platform.documents, user.id)).get('h1')?.state).toBe('started')
    const [first] = await api.spaces()
    const outcome = await moveHome(deps(), 'h1', { fresh: true })
    if (outcome.status !== 'done') throw new Error()
    expect(outcome.spaceId).not.toBe(first!.id)
    expect(await api.spaces()).toHaveLength(2)
  })

  it('서버의 메모가 다르면 완료로 적지 않는다', async () => {
    await storeHome('h1', homeScene)
    await localMemos.create({ id: 'm1', homeId: 'h1', target: { kind: 'home' }, place: null, text: '처음' })
    // 끝낸 뒤 서버의 메모가 사라진 경우와 같다.
    let finished = false
    const vanished: MemoMove = {
      local: localMemos,
      server: (spaceId) => {
        const store = memos().server(spaceId)
        return { ...store, restore: async (list) => { finished = true; return store.restore(list) }, list: async (q) => (finished ? [] : store.list(q)) }
      },
    }
    await expect(moveHome(deps({ memos: vanished }), 'h1')).rejects.toBeInstanceOf(MoveMismatchError)
    expect((await listMoveRecords(platform.documents, user.id)).get('h1')?.state).toBe('started')
  })

  it('끊긴 뒤 이 기기에서 메모를 고치거나 지워도 이어서 옮기면 서버 메모가 지금 것과 같아진다(기준 2)', async () => {
    await storeHome('h1', homeScene)
    await localMemos.create({ id: 'm1', homeId: 'h1', target: { kind: 'home' }, place: null, text: '처음' })
    await localMemos.create({ id: 'm2', homeId: 'h1', target: { kind: 'home' }, place: null, text: '지울 것' })
    await localMemos.create({ id: 'm3', homeId: 'h1', target: { kind: 'home' }, place: null, text: '끝낼 것' })
    const failing: typeof fetch = async (input, init) => {
      if (String(input).endsWith('/move/finish')) throw new TypeError('끊김')
      return fetcher(input, init)
    }
    await expect(moveHome(deps({ api: new ServerApi({ baseUrl: server.base, fetch: failing }) }), 'h1')).rejects.toBeInstanceOf(OfflineError)
    await localMemos.update('m1', { text: '고친 것', target: { kind: 'room', id: 'room-living' }, place: null })
    await localMemos.remove('m2')
    await localMemos.setDone('m3', true)
    await localMemos.create({ id: 'm4', homeId: 'h1', target: { kind: 'home' }, place: null, text: '새 것' })
    const outcome = await moveHome(deps(), 'h1')
    if (outcome.status !== 'done') throw new Error()
    const there = await memos().server(outcome.spaceId).list({ homeId: outcome.spaceId })
    expect(there.map((m) => [m.id, m.text, m.target, m.done])).toEqual([
      ['m1', '고친 것', { kind: 'room', id: 'room-living' }, false],
      ['m3', '끝낼 것', { kind: 'home' }, true],
      ['m4', '새 것', { kind: 'home' }, false],
    ])
  })

  it('옮기는 사이 바뀐 메모를 잡아 서버에도 바뀐 내용을 넣는다(기준 3)', async () => {
    await storeHome('h1', homeScene)
    await localMemos.create({ id: 'm1', homeId: 'h1', target: { kind: 'home' }, place: null, text: '옛 내용' })
    let edited = false
    const meddling: typeof fetch = async (input, init) => {
      const res = await fetcher(input, init)
      // 메모를 서버에 넣은 직후 다른 탭이 메모를 고친다.
      if (!edited && String(input).includes('/memos/restore')) {
        edited = true
        await localMemos.update('m1', { text: '새 내용' })
      }
      return res
    }
    const outcome = await moveHome(deps({ memos: { local: localMemos, server: (spaceId) => createHttpMemoStore({ spaceId, baseUrl: server.base, fetch: meddling, retryFor: 0 }) } }), 'h1')
    expect(edited).toBe(true)
    if (outcome.status !== 'done') throw new Error()
    expect((await memos().server(outcome.spaceId).list()).map((m) => m.text)).toEqual(['새 내용'])
  })

  it('이미 옮긴 집은 다시 불러도 같은 집이고, 새로 옮기기를 고르면 서버에 집을 하나 더 만든다', async () => {
    const scene = await richScene()
    await storeHome('h1', scene)
    const first = await moveHome(deps(), 'h1')
    if (first.status !== 'done') throw new Error()
    // 옮긴 뒤 이 기기에서 고치고, 서버의 집은 지운다.
    const stored = (await platform.documents.load(documentName('h1')))!
    const wall = Object.keys(scene.walls)[0]!
    const edited = applyChanges(scene, updateEntity(scene, 'walls', wall, { thickness: 222 }))
    await platform.documents.save(documentName('h1'), toDocument({ title: '우리 집', scene: edited }), stored.revision)
    server.trash.trash(first.spaceId, user.id)
    expect(await moveHome(deps(), 'h1')).toMatchObject({ status: 'done', spaceId: first.spaceId })
    const again = await moveHome(deps(), 'h1', { fresh: true })
    if (again.status !== 'done') throw new Error()
    expect(again.spaceId).not.toBe(first.spaceId)
    expect(sameValue(await serverScene(again.spaceId), edited)).toBe(true)
    expect((await listMoveRecords(platform.documents, user.id)).get('h1')).toMatchObject({ state: 'done', spaceId: again.spaceId })
  })

  it('같은 탭에서 두 번 불러도 서버 집은 하나다', async () => {
    await storeHome('h1', await richScene())
    const results = await Promise.allSettled([moveHome(deps(), 'h1'), moveHome(deps(), 'h1')])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await api.spaces()).toHaveLength(1)
  })

  it('로그아웃하거나 서버에 닿지 않아도 이 기기의 집과 옮긴 기록은 그대로다(기준 5)', async () => {
    await storeHome('h1', homeScene)
    const outcome = await moveHome(deps(), 'h1')
    expect(outcome.status).toBe('done')
    const account = new Account(new ServerApi({ baseUrl: server.base, fetch: fetcher }), platform.auth)
    await account.refresh()
    expect(account.get()).toMatchObject({ status: 'signedIn', user: { name: 'mover' } })
    await account.signOut()
    expect(account.get()).toEqual({ status: 'signedOut' })
    await account.refresh()
    expect(account.get()).toEqual({ status: 'signedOut' })
    const down = new Account(new ServerApi({ baseUrl: 'http://127.0.0.1:1' }), platform.auth)
    await down.refresh()
    expect(down.get()).toEqual({ status: 'offline' })
    expect(await platform.documents.load(documentName('h1'))).toBeDefined()
    expect(await platform.documents.load(moveDocumentName('h1', user.id))).toBeDefined()
  })
})

describe('메타데이터 빼기', () => {
  it('설명 구간이 있는 PNG는 빼고, 깨끗한 것은 그대로 둔다', async () => {
    const dirty = pngBlob({ seed: 1, text: 'secret' })
    const clean = await withoutMetadata(dirty)
    expect(clean).not.toBe(dirty)
    expect(clean.size).toBeLessThan(dirty.size)
    expect(await withoutMetadata(clean)).toBe(clean)
    const plain = pngBlob({ seed: 1 })
    expect(await withoutMetadata(plain)).toBe(plain)
    expect(new Uint8Array(await clean.arrayBuffer())).toEqual(new Uint8Array(await plain.arrayBuffer()))
  })
})

describe('라이브러리 옮기기(M3-13)', () => {
  it('가구와 사진을 서버 라이브러리로 옮기고, 다시 해도 같은 가구가 둘 생기지 않는다', async () => {
    const local = documentLibraryStore(platform.documents)
    const dirty = await platform.assets.put(pngBlob({ seed: 7, text: 'GPS' }))
    const plain = await platform.assets.put(pngBlob({ seed: 8 }))
    const item = { ...sampleItem('desk-1'), photos: [{ imageId: dirty, width: 4, height: 3 }, { imageId: plain, width: 4, height: 3 }], primaryPhoto: dirty }
    await local.save(item, null)
    await local.save(sampleItem('desk-2'), null)
    const target = createHttpLibraryStore({ baseUrl: server.base, fetch: fetcher })
    const result = await moveLibrary({ local, assets: platform.assets, api, server: target })
    // desk-2의 사진(img-1)은 이 기기에 없어 빼고 옮긴다.
    expect(result).toEqual({ moved: 2, kept: 0, failed: [], droppedPhotos: 1 })
    expect((await target.load('desk-2'))!.item.photos).toEqual([])
    const moved = (await target.load('desk-1'))!.item
    expect(moved.photos[1]!.imageId).toBe(plain)
    expect(moved.photos[0]!.imageId).not.toBe(dirty)
    expect(moved.primaryPhoto).toBe(moved.photos[0]!.imageId)
    const urls = await api.imageUrls(null, moved.photos.map((p) => p.imageId))
    expect(Object.values(urls).map((u) => u.status)).toEqual(['ok', 'ok'])
    // 이 기기의 라이브러리는 그대로다.
    expect((await local.load('desk-1'))!.item.photos[0]!.imageId).toBe(dirty)
    expect(await moveLibrary({ local, assets: platform.assets, api, server: target })).toEqual({ moved: 0, kept: 2, failed: [], droppedPhotos: 0 })
    expect(await target.list()).toHaveLength(2)
  })

  it('메타데이터만 다른 두 사진이 하나로 합쳐져도 대표 사진이 남은 사진을 가리킨다', async () => {
    const local = documentLibraryStore(platform.documents)
    const plain = await platform.assets.put(pngBlob({ seed: 9 }))
    const dirty = await platform.assets.put(pngBlob({ seed: 9, text: 'GPS' }))
    await local.save({ ...sampleItem('desk-1'), photos: [{ imageId: plain, width: 4, height: 3 }, { imageId: dirty, width: 4, height: 3 }], primaryPhoto: dirty }, null)
    const target = createHttpLibraryStore({ baseUrl: server.base, fetch: fetcher })
    expect(await moveLibrary({ local, assets: platform.assets, api, server: target })).toEqual({ moved: 1, kept: 0, failed: [], droppedPhotos: 0 })
    const moved = (await target.load('desk-1'))!.item
    expect(moved.photos.map((p) => p.imageId)).toEqual([plain])
    expect(moved.primaryPhoto).toBe(plain)
  })
})
