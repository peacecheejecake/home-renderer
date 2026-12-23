/**
 * 웹뷰 앱 껍데기(M5-14) 명령. 저장소 최상위에서 `pnpm mobile <ios|android|serve>`(docs/mobile.md).
 *
 * 서명, Apple 계정, 실제 기기는 쓰지 않는다. iOS는 서명 없이 시뮬레이터용으로 빌드하고, Android는 디버그 열쇠로 서명한 APK를
 * 에뮬레이터에 넣는다. 비밀값은 다루지 않는다(서버 주소와 돌아올 주소는 앱 빌드에 들어가는 공개 값이다).
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  APP_ID, AVD_DEVICE, AVD_IMAGE, appBuildEnv, devServerEnv, findSimulator, newestIosRuntime, parseArgs, reversePort,
  SIMULATOR_TYPE, USAGE, UsageError, type Options,
} from './plan.ts'

const MOBILE = resolve(import.meta.dirname, '..')
const PACKAGES = resolve(MOBILE, '..')
const SDK = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(homedir(), 'Library/Android/sdk')
const ADB = join(SDK, 'platform-tools/adb')
const EMULATOR = join(SDK, 'emulator/emulator')
const AVDMANAGER = join(SDK, 'cmdline-tools/latest/bin/avdmanager')
const DERIVED = join(MOBILE, 'ios/DerivedData')
const APP_BUNDLE = join(DERIVED, 'Build/Products/Debug-iphonesimulator/App.app')
const APK = join(MOBILE, 'android/app/build/outputs/apk/debug/app-debug.apk')

const step = (text: string) => console.log(`\n▶ ${text}`)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 명령을 돌리고 출력을 그대로 보인다. 실패하면 멈춘다. */
function run(command: string, args: readonly string[], options: { cwd?: string; env?: Record<string, string> } = {}) {
  const result = spawnSync(command, args, { cwd: options.cwd ?? MOBILE, stdio: 'inherit', env: { ...process.env, ...options.env } })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 실패(${result.status ?? result.signal})`)
}

const read = (command: string, args: readonly string[]) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

function javaHome(): string {
  if (process.env.JAVA_HOME) return process.env.JAVA_HOME
  try {
    return read('/usr/libexec/java_home', ['-v', '21']).trim()
  } catch {
    throw new Error('JDK 21이 필요합니다(JAVA_HOME). docs/mobile.md의 준비를 보세요.')
  }
}

/** 앱 빌드(packages/app/dist-app) → Capacitor가 네이티브 프로젝트로 복사 */
function buildWeb(options: Options, platform: 'ios' | 'android') {
  if (options.build) {
    step(`앱 빌드(서버 ${options.server}, 돌아올 주소 ${options.redirect})`)
    run('pnpm', ['--filter', '@home-renderer/app', 'build:app'], { cwd: PACKAGES, env: appBuildEnv(options) })
  } else if (!existsSync(join(PACKAGES, 'app/dist-app/index.html'))) {
    throw new Error('앱 빌드가 없습니다. --no-build 없이 다시 실행하세요.')
  }
  step(`Capacitor sync ${platform}`)
  run('npx', ['cap', 'sync', platform])
}

function simulatorUdid(name: string): string {
  const found = findSimulator(read('xcrun', ['simctl', 'list', 'devices', '--json']), name)
  if (found) return found.udid
  const runtime = newestIosRuntime(read('xcrun', ['simctl', 'list', 'runtimes', '--json']))
  if (!runtime) throw new Error('iOS 시뮬레이터 런타임이 없습니다. Xcode > Settings > Components에서 받으세요.')
  step(`시뮬레이터 '${name}' 만들기(${runtime})`)
  return read('xcrun', ['simctl', 'create', name, SIMULATOR_TYPE, runtime]).trim()
}

async function ios(options: Options) {
  buildWeb(options, 'ios')
  step('iOS 빌드(시뮬레이터용, 팀 없는 임시 서명)')
  // 서명을 아예 끄면(CODE_SIGNING_ALLOWED=NO) 앱에 권한 정보가 없어 Keychain(SecureStore)이 실패한다.
  // '-'(이 Mac에서만 쓰는 임시 서명)는 Apple 계정·팀 없이 시뮬레이터용 권한 정보를 넣는다.
  run('xcodebuild', [
    '-project', 'ios/App/App.xcodeproj', '-scheme', 'App', '-configuration', 'Debug', '-sdk', 'iphonesimulator',
    '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', DERIVED,
    'CODE_SIGN_IDENTITY=-', 'CODE_SIGN_STYLE=Manual', 'DEVELOPMENT_TEAM=', 'build', '-quiet',
  ])
  const udid = simulatorUdid(options.simulator)
  step(`시뮬레이터 '${options.simulator}'(${udid}) 켜기, 설치, 실행`)
  // 이미 켜져 있으면 실패하므로 결과는 보지 않는다.
  spawnSync('xcrun', ['simctl', 'boot', udid], { stdio: 'ignore' })
  if (spawnSync('xcrun', ['simctl', 'bootstatus', udid, '-b'], { stdio: 'ignore' }).status !== 0) throw new Error('시뮬레이터가 켜지지 않았습니다.')
  if (!options.headless) spawnSync('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', udid], { stdio: 'ignore' })
  run('xcrun', ['simctl', 'install', udid, APP_BUNDLE])
  run('xcrun', ['simctl', 'launch', '--terminate-running-process', udid, APP_ID])
  console.log(`\n실행했습니다. 끄려면: xcrun simctl shutdown ${udid}`)
}

/** 이 AVD로 켜진 에뮬레이터의 adb 이름. 없으면 null */
function emulatorSerial(avd: string): string | null {
  for (const line of read(ADB, ['devices']).split('\n')) {
    const serial = /^(emulator-\d+)\s+device/.exec(line)?.[1]
    if (!serial) continue
    const name = spawnSync(ADB, ['-s', serial, 'emu', 'avd', 'name'], { encoding: 'utf8' }).stdout?.split('\n')[0]?.trim()
    if (name === avd) return serial
  }
  return null
}

async function startEmulator(options: Options): Promise<string> {
  const existing = emulatorSerial(options.avd)
  if (existing) return existing
  const avds = read(EMULATOR, ['-list-avds']).split('\n').map((s) => s.trim())
  if (!avds.includes(options.avd)) {
    step(`에뮬레이터 '${options.avd}' 만들기(${AVD_IMAGE})`)
    const made = spawnSync(AVDMANAGER, ['create', 'avd', '-n', options.avd, '-k', AVD_IMAGE, '-d', AVD_DEVICE], {
      input: 'no\n', stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, JAVA_HOME: javaHome() },
    })
    if (made.status !== 0) throw new Error(`AVD를 만들지 못했습니다. SDK 관리자에서 ${AVD_IMAGE}를 받으세요.`)
  }
  step(`에뮬레이터 '${options.avd}' 켜기`)
  const child: ChildProcess = spawn(EMULATOR, ['-avd', options.avd, '-no-boot-anim', '-gpu', 'host', ...(options.headless ? ['-no-window'] : [])], {
    detached: true, stdio: 'ignore',
  })
  child.unref()
  for (let i = 0; i < 180; i++) {
    await sleep(2000)
    const serial = emulatorSerial(options.avd)
    if (serial && spawnSync(ADB, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { encoding: 'utf8' }).stdout?.trim() === '1') return serial
  }
  throw new Error('에뮬레이터가 6분 안에 켜지지 않았습니다.')
}

async function android(options: Options) {
  buildWeb(options, 'android')
  step('Android 디버그 APK 빌드')
  run(join(MOBILE, 'android/gradlew'), ['assembleDebug', '-q'], { cwd: join(MOBILE, 'android'), env: { JAVA_HOME: javaHome(), ANDROID_HOME: SDK } })
  const serial = await startEmulator(options)
  const port = reversePort(options.server)
  if (port !== null) {
    step(`에뮬레이터의 127.0.0.1:${port}를 이 Mac으로 잇기(adb reverse)`)
    run(ADB, ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`])
  }
  step(`설치, 실행(${serial})`)
  run(ADB, ['-s', serial, 'install', '-r', APK])
  run(ADB, ['-s', serial, 'shell', 'am', 'start', '-n', `${APP_ID}/.MainActivity`])
  console.log(`\n실행했습니다. 끄려면: ${ADB} -s ${serial} emu kill`)
}

function serve(options: Options) {
  const dataDir = join(MOBILE, '.data', String(options.port))
  mkdirSync(dataDir, { recursive: true })
  console.log(`개발 서버 http://127.0.0.1:${options.port} (가짜 로그인, 데이터 ${dataDir}). Ctrl+C로 끝냅니다.`)
  const child = spawn(process.execPath, [join(PACKAGES, 'server/src/main.ts')], {
    stdio: 'inherit', env: { ...process.env, ...devServerEnv(options.port, dataDir, [options.redirect]) },
  })
  const stop = () => child.kill('SIGTERM')
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  child.on('exit', (code) => process.exit(code ?? 0))
}

async function main() {
  let options: Options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`오류: ${error.message}\n\n${USAGE}`)
      process.exit(2)
    }
    throw error
  }
  if (options.command === 'help') return console.log(USAGE)
  if (options.command === 'serve') return serve(options)
  if (options.command === 'ios') return ios(options)
  return android(options)
}

main().catch((error: unknown) => {
  console.error(`\n오류: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
