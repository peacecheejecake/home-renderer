import { createServerApp } from './app.ts'
import { RoomManager } from './rooms/manager.ts'
import { createFakeLoginProvider } from './auth/fake.ts'
import { createGoogleLoginProvider } from './auth/google.ts'
import { ConfigError, loadConfig } from './config.ts'
import { loadImageConfig } from './images/config.ts'
import { createDiskImageFiles } from './images/files.ts'
import { createSqliteStore } from './sqlite-store.ts'
import { createStorage } from './storage.ts'

/** 서버 실행: `pnpm --filter @home-renderer/server start`(운영 설정) 또는 `dev`(가짜 로그인). 설정은 환경 변수로만 받는다. */
let config
let imageConfig
try {
  config = loadConfig(process.env)
  imageConfig = loadImageConfig(process.env, config.env)
} catch (error) {
  if (!(error instanceof ConfigError)) throw error
  console.error(`설정 오류: ${error.message}`)
  process.exit(1)
}

const log = (event: string, detail?: Record<string, unknown>) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...detail }))
const store = createSqliteStore(config.dbPath)
if (store.migrations.applied.length > 0) log('db.migrated', { applied: store.migrations.applied })
if (store.migrations.unknown.length > 0) log('db.newer', { unknown: store.migrations.unknown })
const provider = config.login.provider === 'google'
  ? createGoogleLoginProvider({ clientId: config.login.clientId, clientSecret: config.login.clientSecret })
  : createFakeLoginProvider({ publicOrigin: config.publicOrigin })
const rooms = new RoomManager({ db: store.db, log })
const storage = createStorage({
  db: store.db, files: createDiskImageFiles(imageConfig.dir), signingKey: imageConfig.signingKey,
  onPurged: (spaceId, hash) => rooms.imagePurged(spaceId, hash),
})
const app = createServerApp({ config, store, provider, log, routes: () => storage.routes(), live: rooms.handler, liveMaxPayload: rooms.limits.maxMessageBytes })
// 공간 참조는 실시간 방의 작업본과 변경 기록이다. 커밋의 이미지(M3-10)는 아직 없으므로 그때 combineReferences로 더한다.
const cleanup = () => storage.cleanup(rooms.imageReferences).then(
  (result) => log('images.cleanup', { unlinked: result.unlinked, deleted: result.deleted.length, stray: result.strayFiles.length }),
  (error: unknown) => log('images.cleanup.error', { message: error instanceof Error ? error.message : String(error) }),
)
setInterval(cleanup, 6 * 60 * 60 * 1000).unref()
const address = await app.listen()
log('server.listening', { host: address.address, port: address.port, env: config.env, login: config.login.provider })

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    // 방이 남은 일을 저장한 뒤에 연결과 DB를 닫는다.
    void rooms.close().then(() => app.close()).then(() => store.close()).then(() => process.exit(0))
  })
}
