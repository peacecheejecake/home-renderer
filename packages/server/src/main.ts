import { createServerApp } from './app.ts'
import { createFakeLoginProvider } from './auth/fake.ts'
import { createGoogleLoginProvider } from './auth/google.ts'
import { ConfigError, loadConfig } from './config.ts'
import { createSqliteStore } from './sqlite-store.ts'

/** 서버 실행: `pnpm --filter @home-renderer/server start`(운영 설정) 또는 `dev`(가짜 로그인). 설정은 환경 변수로만 받는다. */
let config
try {
  config = loadConfig(process.env)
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
const app = createServerApp({ config, store, provider, log })
const address = await app.listen()
log('server.listening', { host: address.address, port: address.port, env: config.env, login: config.login.provider })

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    void app.close().then(() => store.close()).then(() => process.exit(0))
  })
}
