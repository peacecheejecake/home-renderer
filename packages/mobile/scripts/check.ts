/**
 * 시뮬레이터·에뮬레이터에서 M5-14 완료 기준을 손 대신 확인한다(docs/mobile.md '자동 확인').
 *
 *   node packages/mobile/scripts/check.ts ios [--port 5344] [--simulator 이름] [--no-build]
 *   node packages/mobile/scripts/check.ts android [--port 5344] [--avd 이름] [--no-build]
 *
 * 새 데이터 폴더로 가짜 로그인 개발 서버를 띄우고, 그 서버로 앱을 빌드·설치한 뒤 시나리오를 돈다
 * (사진 고르기, 로그인, 서버 집 편집, 백그라운드에서 돌아와 다시 연결, 공유, 백업 저장). 다시 연결 시험은 앱이 백그라운드에
 * 있는 동안 서버를 다시 시작한다. 끝나면 서버 DB에서 편집이 확정되었는지 본다. 화면은 results/<플랫폼>-<시각>/에 남는다.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DEFAULT_AVD, DEFAULT_SIMULATOR, DEV_REDIRECT, devServerEnv, findSimulator } from './plan.ts'

const MOBILE = resolve(import.meta.dirname, '..')
const PACKAGES = resolve(MOBILE, '..')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const argv = process.argv.slice(2)
const platform = argv[0]
if (platform !== 'ios' && platform !== 'android') {
  console.error('사용법: node packages/mobile/scripts/check.ts <ios|android> [--port N] [--simulator 이름 | --avd 이름] [--no-build]')
  process.exit(2)
}
const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
const port = Number(flag('--port') ?? 5344)
const simulator = flag('--simulator') ?? DEFAULT_SIMULATOR
const avd = flag('--avd') ?? DEFAULT_AVD
const noBuild = argv.includes('--no-build')
const server = `http://127.0.0.1:${port}`
const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
const shots = join(MOBILE, 'results', `${platform}-${stamp}`)
mkdirSync(shots, { recursive: true })
const dataDir = join(MOBILE, '.data', `check-${port}`)
rmSync(dataDir, { recursive: true, force: true })
mkdirSync(dataDir, { recursive: true })

let serverProcess: ChildProcess | null = null
async function startServer() {
  serverProcess = spawn(process.execPath, [join(PACKAGES, 'server/src/main.ts')], {
    stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, ...devServerEnv(port, dataDir, [DEV_REDIRECT]) },
  })
  for (let i = 0; i < 100; i++) {
    await sleep(200)
    try {
      if ((await fetch(`${server}/api/health`)).ok) return
    } catch { /* 아직 켜지는 중 */ }
  }
  throw new Error(`서버가 ${server}에서 켜지지 않았습니다(포트를 다른 프로그램이 쓰는지 보세요).`)
}
async function stopServer() {
  const child = serverProcess
  serverProcess = null
  if (!child || child.exitCode !== null) return
  const done = new Promise((r) => child.once('exit', r))
  child.kill('SIGTERM')
  await done
}

/** 서버 DB에 확정된 층의 천장 높이들 */
function ceilings(): number[] {
  const out = spawnSync('sqlite3', [join(dataDir, 'server.sqlite'), "SELECT json_extract(data, '$.ceilingHeight') FROM room_entities WHERE kind = 'levels' AND branch_id = 'main'"], { encoding: 'utf8' })
  return out.stdout.split('\n').filter(Boolean).map(Number)
}

const results: { name: string; ok: boolean; detail?: string }[] = []
const check = (name: string, ok: boolean, detail?: string) => {
  results.push({ name, ok, ...(detail && { detail }) })
  console.log(`${ok ? '통과' : '실패'}: ${name}${detail ? ` (${detail})` : ''}`)
}

async function ios() {
  const install = spawnSync(process.execPath, [join(MOBILE, 'scripts/run.ts'), 'ios', '--server', server, '--simulator', simulator, '--headless', ...(noBuild ? ['--no-build'] : [])], { stdio: 'inherit' })
  if (install.status !== 0) throw new Error('앱을 빌드·설치하지 못했습니다.')
  const udid = findSimulator(spawnSync('xcrun', ['simctl', 'list', 'devices', '--json'], { encoding: 'utf8' }).stdout, simulator)!.udid
  // 앞 실행의 로그인·집이 남지 않게 앱 데이터를 지우고 다시 설치한다. Keychain은 앱을 지워도 남을 수 있어 시뮬레이터 Keychain도 비운다.
  spawnSync('xcrun', ['simctl', 'uninstall', udid, 'dev.homerenderer.app'], { stdio: 'ignore' })
  spawnSync('xcrun', ['simctl', 'keychain', udid, 'reset'], { stdio: 'ignore' })
  spawnSync('xcrun', ['simctl', 'install', udid, join(MOBILE, 'ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app')], { stdio: 'inherit' })
  // 첫 사진 고르기에서 사진 접근을 묻지 않게 미리 허락한다(시뮬레이터 설정일 뿐 앱 권한 문구는 Info.plist에 있다).
  spawnSync('xcrun', ['simctl', 'privacy', udid, 'grant', 'photos', 'dev.homerenderer.app'], { stdio: 'ignore' })

  // 다시 연결 시험: 앱이 백그라운드에 들어가면(표시 paused) 서버를 다시 시작하고 표시 restarted를 남긴다.
  let restarted = false
  const watcher = setInterval(() => {
    if (restarted || !existsSync(join(shots, 'paused'))) return
    restarted = true
    void (async () => {
      await stopServer()
      await sleep(3000)
      await startServer()
      writeFileSync(join(shots, 'restarted'), '')
    })()
  }, 500)
  // spawnSync는 이벤트 루프를 막아 위의 감시가 돌지 못하므로 비동기로 띄운다.
  const test = await new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn('xcodebuild', [
      'test', '-project', join(MOBILE, 'ios-uitest/MobileUITests.xcodeproj'), '-scheme', 'MobileUITests', '-destination', `id=${udid}`,
      '-derivedDataPath', join(MOBILE, 'ios-uitest/DerivedData'),
    ], { env: { ...process.env, TEST_RUNNER_SHOTS: shots } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d: Buffer) => { stdout += d })
    child.stderr.on('data', (d: Buffer) => { stderr += d })
    child.on('close', (status) => done({ status, stdout, stderr }))
  })
  clearInterval(watcher)
  writeFileSync(join(shots, 'xcodebuild.log'), `${test.stdout}\n${test.stderr}`)
  for (const line of `${test.stdout}`.split('\n')) {
    const m = /Test Case '-\[MobileUITests\.MobileUITests (\w+)\]' (passed|failed)/.exec(line)
    if (m) check(`iOS ${m[1]}`, m[2] === 'passed')
  }
  if (!results.length) check('iOS UI 시험 실행', false, `xcodebuild ${test.status}, ${join(shots, 'xcodebuild.log')}`)
  for (const line of `${test.stdout}`.split('\n')) if (/error:/.test(line)) console.log(line)
}

async function main() {
  await startServer()
  try {
    if (platform === 'ios') await ios()
    else await (await import('./check-android.ts')).checkAndroid({ server, port, avd, noBuild, shots, restart: async () => { await stopServer(); await sleep(3000); await startServer() }, check })
    const heights = ceilings()
    check('서버 DB에 돌아온 뒤 편집(천장 높이 2666)이 확정됨', heights.includes(2666), `main의 층 천장 높이 ${heights.join(', ') || '없음'}`)
  } finally {
    await stopServer()
  }
  writeFileSync(join(shots, 'summary.json'), JSON.stringify(results, null, 2))
  console.log(`\n화면과 기록: ${shots}`)
  const failed = results.filter((r) => !r.ok)
  console.log(failed.length ? `실패 ${failed.length}개` : `모두 통과(${results.length}개)`)
  process.exit(failed.length ? 1 : 0)
}

main().catch(async (error: unknown) => {
  console.error(error)
  await stopServer()
  process.exit(1)
})
