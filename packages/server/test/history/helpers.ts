import type { Branch, Commit } from '@home-renderer/history/core'
import type { Scene } from '@home-renderer/scene-core'
import type { MergeRunner } from '../../src/history/merge-runner.ts'
import type { BodySlots } from '../../src/http/io.ts'
import { historyRoutes } from '../../src/history/routes.ts'
import type { RoomLimits } from '../../src/rooms/limits.ts'
import { HistoryService, historyFirstScene } from '../../src/history/service.ts'
import { createHistoryStores } from '../../src/history/store.ts'
import { SpaceTrash } from '../../src/history/trash.ts'
import { RoomManager } from '../../src/rooms/manager.ts'
import { fixture, startServer, type Browser, type Harness } from '../helpers.ts'
import { smallScene } from '../rooms/helpers.ts'

export interface HistoryHarness {
  h: Harness
  manager: RoomManager
  history: HistoryService
  trash: SpaceTrash
  f: Awaited<ReturnType<typeof fixture>>
  live(branchId?: string, spaceId?: string): string
  api(path?: string, spaceId?: string): string
  commit(b: Browser, message: string, options?: { branchId?: string; requestId?: string; spaceId?: string }): Promise<{ status: number; data: any }>
  branches(b?: Browser): Promise<Branch[]>
  /** 작업본(방이 열려 있으면 방의 장면) */
  working(branchId?: string): Promise<Scene>
  commits(head: string, b?: Browser): Promise<Commit[]>
  close(): Promise<void>
}

let requestNo = 0
export const newRequestId = () => `req-${Date.now().toString(36)}-${++requestNo}`

/** 이력과 실시간 방을 붙인 시험 서버. main의 첫 작업본은 smallScene이다. */
export async function startHistory(options: {
  noticeMs?: number; graceMs?: number; roomLimits?: Partial<RoomLimits>; merges?: MergeRunner; mergeSlots?: BodySlots
} = {}): Promise<HistoryHarness> {
  let manager!: RoomManager
  let history!: HistoryService
  let trash!: SpaceTrash
  const h = await startServer({
    live: (socket, ctx) => manager.handler(socket, ctx),
    withRoutes: (store, now) => {
      const stores = createHistoryStores(store.db, { now })
      manager = new RoomManager({
        db: store.db, now, firstScene: historyFirstScene(stores, smallScene), ...(options.roomLimits && { limits: options.roomLimits }),
      })
      history = new HistoryService({
        db: store.db, rooms: manager, stores, now, noticeMs: options.noticeMs ?? 0, ...(options.merges && { merges: options.merges }),
      })
      trash = new SpaceTrash({ db: store.db, now, ...(options.graceMs !== undefined && { graceMs: options.graceMs }) })
      return historyRoutes({ history, trash, rooms: manager, ...(options.mergeSlots && { mergeSlots: options.mergeSlots }) })
    },
  })
  const f = await fixture(h)
  const api = (path = '', spaceId = f.spaceId) => `/api/spaces/${spaceId}${path}`
  const self: HistoryHarness = {
    h, manager, history, trash, f,
    live: (branchId = 'main', spaceId = f.spaceId) => `/api/spaces/${spaceId}/branches/${branchId}/live`,
    api,
    async commit(b, message, o = {}) {
      return b.request('POST', api(`/branches/${o.branchId ?? 'main'}/commits`, o.spaceId), { json: { message, requestId: o.requestId ?? newRequestId() } })
    },
    async branches(b = f.owner) {
      const res = await b.get(api('/branches'))
      if (res.status !== 200) throw new Error(`브랜치 목록 ${res.status}`)
      return res.data.branches
    },
    async working(branchId = 'main') {
      const room = await manager.open(f.spaceId, branchId)
      if (!room) throw new Error('방이 없다')
      return room.view.scene
    },
    async commits(head, b = f.owner) {
      const res = await b.get(api(`/commits?from=${head}&limit=200`))
      if (res.status !== 200) throw new Error(`커밋 목록 ${res.status}`)
      return res.data.commits
    },
    async close() {
      await history.close()
      await manager.close()
      await h.close()
    },
  }
  return self
}
