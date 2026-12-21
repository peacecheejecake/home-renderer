import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createServerApp } from './app.ts'
import { RoomManager } from './rooms/manager.ts'
import { createFakeLoginProvider } from './auth/fake.ts'
import { createGoogleLoginProvider } from './auth/google.ts'
import { ConfigError, loadConfig, proxyWarning, webviewWarning } from './config.ts'
import { loadImageConfig } from './images/config.ts'
import { createDiskImageFiles } from './images/files.ts'
import { combineReferences } from './images/service.ts'
import { loadHistoryConfig } from './history/config.ts'
import { historyRoutes } from './history/routes.ts'
import { moveRoutes } from './moves/routes.ts'
import { BIG_BODY_SLOTS, BodySlots } from './http/io.ts'
import { MergeWorkers } from './history/merge-runner.ts'
import { HistoryService, historyFirstScene } from './history/service.ts'
import { createHistoryStores } from './history/store.ts'
import { SpaceTrash } from './history/trash.ts'
import { linkCommitView, sharingRoutes, SharingService } from './sharing/index.ts'
import { createSqliteStore } from './sqlite-store.ts'
import { createStorage } from './storage.ts'
import { createMemoService } from './memos/routes.ts'
import { historyBranches } from './memos/branches.ts'
import { createAgentService } from './agents/service.ts'
import { spaceNameRoutes } from './routes/space-name.ts'
import { loadOpsConfig } from './ops/config.ts'
import { DiskGuard } from './ops/disk.ts'
import { logAlertSink, OpsMonitor } from './ops/status.ts'
import { createAnthropicTransport } from '@home-renderer/ai'
import { AiFeatureRegistry, aiRoutes, AiService, aiState, aiTransportOptions, createDiskAiInputFiles, loadAiConfig, SERVER_AI_FEATURES } from './ai/index.ts'
import { createSafeFetcher, loadProductImportConfig, ProductImportService, productImportRoutes } from './fetch/index.ts'

/** 서버 실행: `pnpm --filter @home-renderer/server start`(운영 설정) 또는 `dev`(가짜 로그인). 설정은 환경 변수로만 받는다. */
let config
let imageConfig
let historyConfig
let opsConfig
let aiConfig
let importConfig
try {
  config = loadConfig(process.env)
  imageConfig = loadImageConfig(process.env, config.env)
  historyConfig = loadHistoryConfig(process.env)
  opsConfig = loadOpsConfig(process.env)
  aiConfig = loadAiConfig(process.env)
  importConfig = loadProductImportConfig(process.env)
} catch (error) {
  if (!(error instanceof ConfigError)) throw error
  console.error(`설정 오류: ${error.message}`)
  process.exit(1)
}

const log = (event: string, detail?: Record<string, unknown>) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...detail }))
/** 배포가 release 폴더에 남긴 id(M3-17). 배포의 건강 확인이 새 버전이 떴는지 이것으로 본다. 개발 실행에는 없다. */
const release = (() => {
  try {
    return (JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'release.json'), 'utf8')) as { id?: string }).id ?? null
  } catch {
    return null
  }
})()
// 디스크가 부족하면 업로드부터 막는다(M3-17 기준 4).
const disk = new DiskGuard({ paths: [dirname(config.dbPath), imageConfig.dir], minFreeBytes: opsConfig.diskMinFreeBytes })
// 백업 실패·오래됨과 디스크 부족을 서버 기록과 건강 확인 경로로 알린다. 바깥 발송은 승인 뒤 AlertSink에 붙인다.
const monitor = new OpsMonitor({
  sink: logAlertSink(log),
  input: () => ({
    stateDir: opsConfig.backupStateDir, staleMs: opsConfig.staleMs, now: Date.now(), production: config.env === 'production',
    disk: disk.state,
  }),
})
const store = createSqliteStore(config.dbPath, { withdrawalGraceMs: historyConfig.spaceGraceMs })
if (store.migrations.applied.length > 0) log('db.migrated', { applied: store.migrations.applied })
if (store.migrations.unknown.length > 0) log('db.newer', { unknown: store.migrations.unknown })
const provider = config.login.provider === 'google'
  ? createGoogleLoginProvider({ clientId: config.login.clientId, clientSecret: config.login.clientSecret })
  : createFakeLoginProvider({ publicOrigin: config.publicOrigin })
const historyStores = createHistoryStores(store.db)
const rooms = new RoomManager({ db: store.db, log, firstScene: historyFirstScene(historyStores), names: async (userId) => (await store.displayNames([userId])).get(userId) ?? null })
// 병합 계산(계획과 검사)은 큰 집에서 수 초가 걸릴 수 있어 작업자 스레드에서 한다(M5-6 기준 7).
const history = new HistoryService({ db: store.db, rooms, stores: historyStores, noticeMs: historyConfig.noticeMs, log, merges: new MergeWorkers() })
const trash = new SpaceTrash({ db: store.db, graceMs: historyConfig.spaceGraceMs })
const storage = createStorage({
  db: store.db, files: createDiskImageFiles(imageConfig.dir), signingKey: imageConfig.signingKey, disk,
  onPurged: (spaceId, hash) => rooms.imagePurged(spaceId, hash),
})
// 메모 알림은 장면 방과 따로 연결한다(M3-12). 메모는 공간에 속하고 브랜치에 매이지 않기 때문이다.
// 큰 본문 경로(집 옮기기의 첫 장면, 메모 가져오기)는 동시에 받는 수를 서버 전체로 함께 센다.
const bigBodies = new BodySlots(BIG_BODY_SLOTS.perUser, BIG_BODY_SLOTS.total)
const memos = createMemoService({ db: store.db, accounts: store, branches: historyBranches(store.db, historyStores), slots: bigBodies })
const sharing = new SharingService({ db: store.db })
// 서버 MCP(M3-16). 에이전트는 /mcp에 토큰으로 붙는다. 편집 계산은 작업자 스레드에서 한다.
const agents = createAgentService({ db: store.db, accounts: store, rooms, memos, publicOrigin: config.publicOrigin, trustProxy: config.trustProxy, log })
// 서버 AI 작업(M4-3). 키가 없으면 AI 경로만 AI_DISABLED이고 나머지는 그대로다. 키는 전송 안에만 두고 기록하지 않는다.
// 이 기기의 집에서 올린 분석 입력은 이미지 폴더 아래 ai-inputs에 잠시 두며 백업하지 않는다.
// HOME_RENDERER_AI_AUTH=sign-in(로컬·집 컴퓨터 서버 전용)이면 키 대신 `ant auth login` 로그인 자격을 쓴다. 프로필이 없으면 서버는 뜨고 첫 AI 요청이 실패한다.
// 개발 설정에서 HOME_RENDERER_AI_FAKE=1이면 바깥으로 요청하지 않는 가짜 전송과 시험 기능을 쓴다(앱 브라우저 시험, M4-5). 키는 보지 않는다.
const fakeAi = config.env === 'development' && process.env.HOME_RENDERER_AI_FAKE === '1' ? await import('./ai/testing.ts') : null
const ai = new AiService({
  db: store.db, accounts: store, images: storage.images, inputs: createDiskAiInputFiles(join(imageConfig.dir, 'ai-inputs')),
  config: aiConfig, loginProvider: config.login.provider,
  features: new AiFeatureRegistry(fakeAi ? [...SERVER_AI_FEATURES, ...fakeAi.TEST_AI_FEATURES] : SERVER_AI_FEATURES),
  transport: fakeAi ? fakeAi.echoTransport() : createAnthropicTransport(aiTransportOptions(aiConfig)), log,
})
// 상품 주소 가져오기(M4-12). 기본은 꺼짐이다. 켜면 서버가 사용자가 준 바깥 주소에 직접 연결한다(SSRF 방어는 fetch/).
// 개발 설정에서 HOME_RENDERER_PRODUCT_IMPORT_FAKE=1이면 어디에도 연결하지 않는 가짜 쇼핑몰을 쓴다(앱 브라우저 시험, M4-12b).
const fakeShop = config.env === 'development' && process.env.HOME_RENDERER_PRODUCT_IMPORT_FAKE === '1' ? await import('./fetch/testing.ts') : null
const imports = new ProductImportService({
  db: store.db, images: storage.images, fetcher: fakeShop ? fakeShop.fakeShopFetcher() : createSafeFetcher({ deny: importConfig.deny }), enabled: importConfig.enabled, disk, log,
})
// 가짜 로그인에서만 로그인 요청 한도(기본 분당 30)를 바꾼다. 브라우저 시험은 서버 하나에 짧은 사이 여러 번 로그인한다.
// 가짜 로그인은 운영에서 켤 수 없으므로 운영의 한도는 늘 기본값이다.
const fakeLoginRate = config.login.provider === 'fake' ? process.env.HOME_RENDERER_FAKE_LOGIN_RATE : undefined
const loginRatePerMinute = fakeLoginRate === undefined ? undefined : Number(fakeLoginRate)
if (loginRatePerMinute !== undefined && !(Number.isInteger(loginRatePerMinute) && loginRatePerMinute > 0)) {
  throw new Error('HOME_RENDERER_FAKE_LOGIN_RATE는 1 이상의 정수다')
}
const app = createServerApp({
  config, store, provider, log, sharing, raw: [agents.endpoint], ...(loginRatePerMinute && { loginRatePerMinute }),
  routes: (deps) => [
    ...storage.routes(),
    ...historyRoutes({ history, trash, rooms, linkView: linkCommitView(storage.images) })(deps),
    ...sharingRoutes({ sharing, log })(deps),
    ...memos.routes(),
    ...moveRoutes({ db: store.db, rooms, history, images: storage.images, slots: bigBodies, disk })(deps),
    ...agents.routes(deps),
    ...spaceNameRoutes({ db: store.db }),
    ...aiRoutes({ ai, disk }),
    ...productImportRoutes({ imports }),
  ],
  live: rooms.handler, liveRoutes: [memos.live], liveMaxPayload: rooms.limits.maxMessageBytes,
  health: () => ({ release, alerts: monitor.codes }),
})
// 공간 참조는 실시간 방의 작업본과 변경 기록, 그리고 모든 커밋의 이미지다.
const cleanup = () => storage.cleanup(combineReferences(rooms.imageReferences, history.imageReferences)).then(
  (result) => log('images.cleanup', { unlinked: result.unlinked, deleted: result.deleted.length, stray: result.strayFiles.length }),
  (error: unknown) => log('images.cleanup.error', { message: error instanceof Error ? error.message : String(error) }),
)
setInterval(cleanup, 6 * 60 * 60 * 1000).unref()
// 유예 기간이 지난 공간을 완전히 지운다(M3-10 기준 7). 이미지 파일은 다음 이미지 정리가 지운다.
const purgeSpaces = () => {
  try {
    const purged = trash.purgeExpired()
    if (purged.length > 0) log('spaces.purged', { count: purged.length })
  } catch (error) {
    log('spaces.purge.error', { message: error instanceof Error ? error.message : String(error) })
  }
  // 유예가 지난 탈퇴를 끝낸다(A안). 혼자 소유한 공간도 함께 지운다. 이미지 파일은 다음 이미지 정리가 지운다.
  store.finishWithdrawals(Date.now()).then(
    (ids) => { if (ids.length > 0) log('users.withdrawn', { count: ids.length }) },
    (error: unknown) => log('users.withdraw.error', { message: error instanceof Error ? error.message : String(error) }),
  )
}
purgeSpaces()
setInterval(purgeSpaces, 60 * 60 * 1000).unref()
// AI 결과 90일, 비용 장부 1년, 남은 분석 입력을 정리한다.
setInterval(() => {
  ai.sweep().catch((error: unknown) => log('ai.sweep.error', { message: error instanceof Error ? error.message : String(error) }))
  try {
    imports.sweep()
  } catch (error) {
    log('product.import.sweep.error', { message: error instanceof Error ? error.message : String(error) })
  }
}, 60 * 60 * 1000).unref()
const checkOps = () => monitor.check().catch((error: unknown) => log('ops.alert.error', { message: error instanceof Error ? error.message : String(error) }))
void checkOps()
setInterval(checkOps, 10 * 60 * 1000).unref()
const address = await app.listen()
const warning = proxyWarning(config)
if (warning) log('config.warning', { message: warning })
const appLoginWarning = webviewWarning(config)
if (appLoginWarning) log('config.warning', { message: appLoginWarning })
if (!fakeAi && aiConfig.auth === 'sign-in') log('config.warning', { message: "AI가 'ant auth login' 로그인 자격으로 요청한다. 로컬·집 컴퓨터 서버 전용이며, 바깥 운영 서버는 ANTHROPIC_API_KEY를 쓴다" })
log('server.listening', { host: address.address, port: address.port, env: config.env, login: config.login.provider, release, ai: fakeAi ? 'fake' : aiState(aiConfig), productImport: importConfig.enabled ? 'on' : 'off', fetchDeny: importConfig.deny.entries.length })

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    // 방이 남은 일을 저장한 뒤에 연결과 DB를 닫는다.
    void ai.close().then(() => agents.close()).then(() => history.close()).then(() => rooms.close()).then(() => app.close()).then(() => store.close()).then(() => process.exit(0))
  })
}
