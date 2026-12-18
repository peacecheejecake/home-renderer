import type { Scene } from '@home-renderer/scene-core'
import { historyRoutes } from '../../src/history/routes.ts'
import { HistoryService, historyFirstScene } from '../../src/history/service.ts'
import { createHistoryStores } from '../../src/history/store.ts'
import { SpaceTrash } from '../../src/history/trash.ts'
import { SPACE_IMAGE_LIMITS } from '../../src/images/format.ts'
import { RoomManager } from '../../src/rooms/manager.ts'
import { sharingRoutes } from '../../src/sharing/routes.ts'
import { SharingService } from '../../src/sharing/service.ts'
import { linkCommitView } from '../../src/sharing/view.ts'
import { Browser, fixture, startServer, type Harness } from '../helpers.ts'
import { png } from '../image-fixtures.ts'
import { putWall, smallScene } from '../rooms/helpers.ts'

export interface ShareHarness {
  h: Harness
  manager: RoomManager
  history: HistoryService
  sharing: SharingService
  f: Awaited<ReturnType<typeof fixture>>
  logs: { event: string; detail?: Record<string, unknown> }[]
  api(path?: string, spaceId?: string): string
  /** 소유자가 링크를 만든다. 토큰과 링크 */
  link(body: Record<string, unknown>, spaceId?: string): Promise<{ token: string; link: any }>
  /** 새 브라우저(로그인하지 않음) */
  browser(): Browser
  /** 작업본을 바꾼다(커밋하지 않은 편집) */
  editWall(id: string, spaceId?: string): Promise<void>
  /** 소유자가 main에 커밋한다. 커밋 id */
  commit(message: string, spaceId?: string): Promise<string>
  /** 이미지 세 장(사진, 평면도 배경, 가구 대표 사진)이 든 장면을 커밋했을 때의 이미지 id */
  images: { photo: string; underlay: string; product: string }
  close(): Promise<void>
}

let seed = 1000

/** 사진, 평면도 배경, 가구 대표 사진이 든 장면 */
export function sceneWithImages(ids: { photo: string; underlay: string; product: string }): Scene {
  const scene = smallScene()
  const level = Object.values(scene.levels)[0]!
  return {
    ...scene,
    levels: {
      [level.id]: { ...level, underlay: { imageId: ids.underlay, width: 4, height: 4, position: { x: 0, y: 0 }, mmPerPixel: 10 } },
    },
    rooms: { r1: { id: 'r1', levelId: level.id, name: '거실', type: 'living', anchor: { x: 1000, y: 1000 } } },
    photos: { p1: { id: 'p1', roomId: 'r1', imageId: ids.photo, width: 4, height: 4 } },
    furnitureVersions: {
      fv1: {
        id: 'fv1', furnitureId: 'sofa-1', name: '소파', category: 'sofa', options: [], size: { width: 2000, depth: 900, height: 800 },
        estimated: { width: false, depth: false, height: false }, image: { imageId: ids.product, width: 4, height: 4 },
        mount: 'floor', rug: false,
      },
    },
  }
}

/**
 * 이력, 실시간 방, 이미지, 공유를 붙인 시험 서버. 공간을 처음 열면 이미지 세 장이 든 장면이 main 작업본이 된다.
 * f.spaceId의 main에는 그 장면으로 첫 커밋이 있다.
 */
export async function startSharing(options: { openPerMinute?: number; missesPerMinute?: number } = {}): Promise<ShareHarness> {
  let manager!: RoomManager
  let history!: HistoryService
  let sharing!: SharingService
  const logs: ShareHarness['logs'] = []
  const images: Record<string, { photo: string; underlay: string; product: string }> = {}
  const h = await startServer({
    live: (socket, ctx) => manager.handler(socket, ctx),
    extra: {
      log: (event, detail) => logs.push({ event, ...(detail && { detail }) }),
      sharing: { passes: (c, a) => sharing.passes(c, a), revokeMember: (...a) => sharing.revokeMember(...a) },
    },
    withRoutes: (store, now) => {
      const stores = createHistoryStores(store.db, { now })
      const first = historyFirstScene(stores, smallScene)
      manager = new RoomManager({
        db: store.db, now,
        firstScene: (spaceId, branchId) => {
          const ids = images[spaceId]
          return ids && branchId === 'main' && stores.forSpace(spaceId).branchNow('main')?.head === null ? sceneWithImages(ids) : first(spaceId, branchId)
        },
      })
      history = new HistoryService({ db: store.db, rooms: manager, stores, now, noticeMs: 0 })
      const trash = new SpaceTrash({ db: store.db, now })
      sharing = new SharingService({ db: store.db, now, ...(options.missesPerMinute !== undefined && { missesPerMinute: options.missesPerMinute }) })
      return (deps) => [
        ...historyRoutes({ history, trash, rooms: manager, linkView: (ctx, found) => linkCommitView(h.storage.images)(ctx, found) })(deps),
        ...sharingRoutes({ sharing, log: (event, detail) => logs.push({ event, ...(detail && { detail }) }), openPerMinute: options.openPerMinute ?? 100_000 })(deps),
      ]
    },
  })
  const f = await fixture(h)
  const upload = async (spaceId: string) => {
    const one = async () => (await h.storage.images.upload({ kind: 'space', spaceId }, png({ seed: ++seed }), SPACE_IMAGE_LIMITS)).id
    images[spaceId] = { photo: await one(), underlay: await one(), product: await one() }
  }
  await upload(f.spaceId)
  const api = (path = '', spaceId = f.spaceId) => `/api/spaces/${spaceId}${path}`
  let requestNo = 0
  const self: ShareHarness = {
    h, manager, history, sharing, f, logs, api,
    images: images[f.spaceId]!,
    async link(body, spaceId = f.spaceId) {
      const res = await f.owner.request('POST', api('/links', spaceId), { json: body })
      if (res.status !== 201) throw new Error(`링크 만들기 ${res.status} ${res.text}`)
      return res.data
    },
    browser: () => new Browser(h),
    async editWall(id, spaceId = f.spaceId) {
      const room = (await manager.open(spaceId, 'main'))!
      const result = await room.serverSubmit({
        userId: f.ids.owner, clientId: 'test', actor: { type: 'user' }, label: '편집', build: () => [putWall(id, 5000)],
      })
      if (!result.ok) throw new Error('편집 거절')
    },
    async commit(message, spaceId = f.spaceId) {
      const result = await history.commit(spaceId, 'main', { message, requestId: `req-share-${++requestNo}`, author: { userId: f.ids.owner, name: 'owner' } })
      if (result.status !== 'created') throw new Error('커밋되지 않았다')
      return result.commit.id
    },
    async close() {
      await manager.close()
      await h.close()
    },
  }
  await self.commit('처음')
  return self
}
