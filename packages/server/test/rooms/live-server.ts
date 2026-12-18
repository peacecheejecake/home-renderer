/**
 * 실시간 방을 붙인 서버를 따로 띄운다. 강제 종료 시험(기준 1)과 측정(bench/live-bench.ts)이 쓴다.
 * 사용: node test/rooms/live-server.ts <DB 경로> <포트> <사용자 수> [장면 JSON 파일]
 * 사용자와 세션, 공간을 저장소에 직접 만들고, 준비되면 한 줄 JSON(port, spaceId, origin, cookies)을 출력한다.
 */
import { readFileSync } from 'node:fs'
import { createServerApp } from '../../src/app.ts'
import { createFakeLoginProvider } from '../../src/auth/fake.ts'
import { loadConfig } from '../../src/config.ts'
import { RoomManager } from '../../src/rooms/manager.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'
import { hashToken, newToken } from '../../src/tokens.ts'

const [dbPath = ':memory:', portArg = '0', usersArg = '2', scenePath] = process.argv.slice(2)
const origin = 'http://localhost:5331'
const config = loadConfig({
  HOME_RENDERER_ENV: 'test', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_PUBLIC_ORIGIN: origin, HOME_RENDERER_DB: dbPath,
})
const store = createSqliteStore(dbPath)
const now = Date.now()
const cookies: string[] = []
let spaceId = ''
for (let i = 0; i < Number(usersArg); i++) {
  const user = await store.upsertUser({ provider: 'fake', subject: `bench-${i}-${now}`, email: null, name: `사용자 ${i}` }, now)
  const token = newToken()
  await store.createSession({ tokenHash: hashToken(token), userId: user.id, createdAt: now, expiresAt: now + 86_400_000 })
  cookies.push(`hr_session=${token}`)
  if (i === 0) spaceId = (await store.createSpace({ name: '측정', ownerId: user.id, now })).id
  else await store.addMember({ spaceId, userId: user.id, role: 'writer', now })
}
const rooms = new RoomManager({
  db: store.db,
  limits: { messagesPerSecond: 1000, messageBurst: 2000 },
  ...(scenePath && { firstScene: () => JSON.parse(readFileSync(scenePath, 'utf8')) }),
})
const app = createServerApp({
  config, store, provider: createFakeLoginProvider({ publicOrigin: origin }), live: rooms.handler,
})
const address = await app.listen(Number(portArg), '127.0.0.1')
process.stdout.write(`${JSON.stringify({ port: address.port, spaceId, origin, cookies, pid: process.pid })}\n`)

process.on('SIGTERM', () => {
  void rooms.close().then(() => app.close()).then(() => store.close()).then(() => process.exit(0))
})
