import {
  HistoryService, RoomManager, SpaceTrash, createFakeLoginProvider, createHistoryStores, createMemoService, createMemoryImageFiles,
  createServerApp, createSqliteStore, createStorage, historyBranches, historyFirstScene, historyRoutes, loadConfig, moveRoutes,
  type ServerApp, type SqliteStore, type Storage,
} from '@home-renderer/server'
import { deflateSync } from 'node:zlib'

/** 시험 서버가 믿는 앱 주소. 실제로 띄운 주소와 다르며, 요청의 Origin에만 쓴다. */
export const ORIGIN = 'http://localhost:5338'

export interface TestServer {
  base: string
  app: ServerApp
  store: SqliteStore
  storage: Storage
  rooms: RoomManager
  trash: SpaceTrash
  /** 로그인한 사람 하나. 쿠키를 기억하는 fetch를 준다. */
  login(sub: string): Promise<{ fetch: typeof fetch; userId: string }>
  close(): Promise<void>
}

/** 앱이 쓰는 경로를 모두 붙인 서버를 빈 포트에 띄운다(실제 실행 main.ts와 같은 조립). env는 설정에 더한다(웹뷰 앱 출처 등). */
export async function startTestServer(env: Record<string, string> = {}): Promise<TestServer> {
  const config = loadConfig({
    HOME_RENDERER_ENV: 'test', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_PUBLIC_ORIGIN: ORIGIN, HOME_RENDERER_APP_ORIGIN: ORIGIN, ...env,
  })
  const store = createSqliteStore(':memory:')
  const fake = createFakeLoginProvider({ publicOrigin: config.publicOrigin })
  const storage = createStorage({ db: store.db, files: createMemoryImageFiles() })
  const historyStores = createHistoryStores(store.db)
  const rooms = new RoomManager({ db: store.db, firstScene: historyFirstScene(historyStores) })
  const history = new HistoryService({ db: store.db, rooms, stores: historyStores, noticeMs: 0 })
  const trash = new SpaceTrash({ db: store.db })
  const memos = createMemoService({ db: store.db, accounts: store, branches: historyBranches(store.db, historyStores) })
  const app = createServerApp({
    config, store, provider: fake, loginRatePerMinute: 100_000,
    routes: (deps) => [
      ...storage.routes(), ...historyRoutes({ history, trash, rooms })(deps), ...memos.routes(),
      ...moveRoutes({ db: store.db, rooms, history, images: storage.images })(deps),
    ],
    live: rooms.handler, liveRoutes: [memos.live],
  })
  const address = await app.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${address.port}`

  return {
    base, app, store, storage, rooms, trash,
    async login(sub) {
      const jar = new Map<string, string>()
      const cookieFetch: typeof fetch = async (input, init = {}) => {
        const headers = new Headers(init.headers)
        if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
        if ((init.method ?? 'GET') !== 'GET') headers.set('origin', ORIGIN)
        const res = await fetch(input, { ...init, headers, redirect: 'manual' })
        for (const line of res.headers.getSetCookie()) {
          const [pair] = line.split(';')
          const at = pair!.indexOf('=')
          const value = pair!.slice(at + 1)
          if (/max-age=0/i.test(line)) jar.delete(pair!.slice(0, at))
          else jar.set(pair!.slice(0, at), value)
        }
        return res
      }
      const start = await cookieFetch(`${base}/auth/login`)
      const url = new URL(start.headers.get('location')!)
      const request = {
        state: url.searchParams.get('state')!, nonce: url.searchParams.get('nonce')!,
        codeChallenge: url.searchParams.get('code_challenge')!, redirectUri: url.searchParams.get('redirect_uri')!,
      }
      const code = fake.approve(request, { sub, name: sub, email: `${sub}@example.com` })
      const done = await cookieFetch(`${base}/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(request.state)}`)
      if (done.status !== 303) throw new Error(`로그인 실패 ${done.status}`)
      const me = await (await cookieFetch(`${base}/api/me`)).json() as { id: string }
      return { fetch: cookieFetch, userId: me.id }
    },
    async close() {
      await rooms.close()
      await app.close()
      await store.close()
    },
  }
}

const u32 = (n: number) => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
const crc = (bytes: Uint8Array) => {
  let c = 0xffffffff
  for (const b of bytes) c = TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, body: Uint8Array = new Uint8Array()) => {
  const content = Buffer.concat([Buffer.from(type, 'latin1'), body])
  return Buffer.concat([u32(body.length), content, u32(crc(content))])
}

/**
 * 그릴 수 있는 작은 PNG. seed로 다른 파일을 만든다. text를 주면 설명(tEXt) 구간이 붙는다(서버가 METADATA로 거절하는 것).
 * trailing은 끝 뒤에 붙는 바이트다(서버가 CORRUPT로 거절하는 것).
 */
export function pngBlob(options: { width?: number; height?: number; seed?: number; text?: string; trailing?: number[] } = {}): Blob {
  const { width = 4, height = 3, seed = 0 } = options
  const rows: number[] = []
  for (let y = 0; y < height; y++) {
    rows.push(0)
    for (let x = 0; x < width; x++) rows.push((x * 40 + seed) & 255, (y * 60 + seed * 7) & 255, (seed * 13) & 255)
  }
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([...u32(width), ...u32(height), 8, 2, 0, 0, 0])),
    ...(options.text ? [chunk('tEXt', Buffer.from(`Comment\0${options.text}`, 'latin1'))] : []),
    chunk('IDAT', deflateSync(Buffer.from(rows))),
    chunk('IEND'),
    Buffer.from(options.trailing ?? []),
  ])
  return new Blob([bytes], { type: 'image/png' })
}
