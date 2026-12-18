import type { MemoStore } from '@home-renderer/memo/core'
import { WebSocket } from 'ws'
import { createHttpMemoStore, type HttpMemoOptions, type MemoSocket } from '../../src/memos/client.ts'
import type { SqliteStore } from '../../src/sqlite-store.ts'
import { APP_ORIGIN, Browser, type Harness } from '../helpers.ts'

/** 쿠키와 Origin을 붙이는 fetch. 브라우저의 같은 출처 요청과 같다. */
export const fetchAs = (browser: Browser): typeof fetch => (input, init = {}) => fetch(String(input), {
  ...init,
  headers: { ...(init.headers as Record<string, string> | undefined), cookie: browser.cookieHeader, origin: APP_ORIGIN },
})

/** 쿠키와 Origin을 붙여 알림 연결을 연다. */
export const connectAs = (browser: Browser) => (url: string): MemoSocket =>
  new WebSocket(url, { headers: { cookie: browser.cookieHeader, origin: APP_ORIGIN } }) as unknown as MemoSocket

/** 그 사람으로 서버 집 하나에 붙는 앱 쪽 저장소 */
export function httpStore(h: Harness, browser: Browser, spaceId: string, options: Partial<HttpMemoOptions> = {}): MemoStore {
  return createHttpMemoStore({ spaceId, baseUrl: h.base, fetch: fetchAs(browser), connect: connectAs(browser), ...options })
}

/** id를 정한 공간을 만든다(계약 시험은 집 id를 정해 쓴다). */
export async function addSpace(store: SqliteStore, id: string, members: Record<string, 'owner' | 'writer' | 'reader'>): Promise<void> {
  store.db.prepare('INSERT INTO spaces (id, name, created_by, created_at) VALUES (?, ?, NULL, 0)').run(id, id)
  for (const [userId, role] of Object.entries(members)) await store.addMember({ spaceId: id, userId, role, now: 0 })
}

/** 조건이 참이 될 때까지 기다린다. */
export async function until(check: () => boolean, timeout = 2000): Promise<void> {
  const end = Date.now() + timeout
  while (!check()) {
    if (Date.now() > end) throw new Error('기다리는 일이 일어나지 않았다')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
