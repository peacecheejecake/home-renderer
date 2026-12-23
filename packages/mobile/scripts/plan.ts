/**
 * 앱 껍데기 명령(scripts/run.ts)의 설정 결정. 파일·프로세스를 건드리지 않아 시험할 수 있다.
 */

/** 개발 서버 포트. pnpm local(5370·5371)과 시험 포트(5340~5359)를 피했다. */
export const DEFAULT_PORT = 5375
/** 개발용 로그인 뒤 돌아올 주소. Android 매니페스트의 intent-filter와 같아야 한다. iOS는 로그인 창이 이 스킴을 받는다. */
export const DEV_REDIRECT = 'homerenderer://auth/callback'
/** Capacitor 기본 앱 출처(capacitor.config.ts). 서버의 HOME_RENDERER_WEBVIEW_ORIGINS에 넣는다. */
export const APP_ORIGINS = ['capacitor://localhost', 'https://localhost'] as const
export const DEFAULT_SIMULATOR = 'home-renderer iPhone 17'
export const SIMULATOR_TYPE = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17'
export const DEFAULT_AVD = 'home-renderer-36'
export const AVD_IMAGE = 'system-images;android-36;google_apis;arm64-v8a'
export const AVD_DEVICE = 'pixel_7'
export const APP_ID = 'dev.homerenderer.app'

export type Command = 'ios' | 'android' | 'serve' | 'help'

export interface Options {
  command: Command
  /** 앱이 부를 서버 출처 */
  server: string
  /** 로그인 뒤 돌아올 주소 */
  redirect: string
  /** serve의 포트 */
  port: number
  simulator: string
  avd: string
  /** 앱(웹) 빌드를 건너뛴다 */
  build: boolean
  /** 시뮬레이터 창을 띄우지 않는다(자동 시험) */
  headless: boolean
}

export class UsageError extends Error {
  override name = 'UsageError'
}

export const USAGE = `사용법: pnpm mobile <ios|android|serve> [옵션]
  ios       앱 빌드 → iOS 프로젝트 빌드(서명 없음) → 시뮬레이터에 설치하고 실행
  android   앱 빌드 → Android 디버그 APK → 에뮬레이터에 설치하고 실행(서버 포트를 adb reverse로 잇는다)
  serve     앱이 붙을 개발 서버(가짜 로그인)를 띄운다. Ctrl+C로 끝낸다
옵션:
  --server <출처>    앱이 부를 서버(기본 http://127.0.0.1:${DEFAULT_PORT}). https 운영 서버도 된다
  --redirect <주소>  로그인 뒤 돌아올 주소(기본: http 개발 서버면 ${DEV_REDIRECT}, https면 <서버>/app/callback)
  --port <N>         serve 포트(기본 ${DEFAULT_PORT})
  --simulator <이름> iOS 시뮬레이터(기본 '${DEFAULT_SIMULATOR}', 없으면 만든다)
  --avd <이름>       Android 에뮬레이터(기본 '${DEFAULT_AVD}', 없으면 만든다)
  --no-build         앱(웹) 빌드를 건너뛰고 지난 빌드를 싣는다
  --headless         시뮬레이터·에뮬레이터 창을 띄우지 않는다
자세한 안내: docs/mobile.md`

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function parseArgs(argv: readonly string[]): Options {
  const [first, ...rest] = argv
  const command = (first ?? 'help') as Command
  if (!['ios', 'android', 'serve', 'help'].includes(command)) throw new UsageError(`모르는 명령입니다: ${first}`)
  let server: string | undefined
  let redirect: string | undefined
  let port = DEFAULT_PORT
  let simulator = DEFAULT_SIMULATOR
  let avd = DEFAULT_AVD
  let build = true
  let headless = false
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!
    const value = () => {
      const v = rest[++i]
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${flag}에 값이 필요합니다.`)
      return v
    }
    switch (flag) {
      case '--server': server = value(); break
      case '--redirect': redirect = value(); break
      case '--port': {
        port = Number(value())
        if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new UsageError('--port는 1024~65534입니다.')
        break
      }
      case '--simulator': simulator = value(); break
      case '--avd': avd = value(); break
      case '--no-build': build = false; break
      case '--headless': headless = true; break
      default: throw new UsageError(`모르는 옵션입니다: ${flag}`)
    }
  }
  server ??= `http://127.0.0.1:${port}`
  return { command, server, redirect: redirect ?? defaultRedirect(server), port, simulator, avd, build, headless }
}

/** http 개발 서버는 앱 스킴, https 서버는 그 도메인의 /app/callback(Universal Link·App Link, 서명한 앱에서만 동작, M5-15) */
export function defaultRedirect(server: string): string {
  const url = new URL(server)
  return url.protocol === 'https:' ? `${url.origin}/app/callback` : DEV_REDIRECT
}

/** 에뮬레이터 안의 127.0.0.1을 이 Mac으로 이을 포트. 이 Mac의 개발 서버(http, loopback)일 때만 있다. */
export function reversePort(server: string): number | null {
  const url = new URL(server)
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) return null
  return Number(url.port || 80)
}

/** 앱 빌드(packages/app `vite build --mode app`)에 주는 환경 변수 */
export function appBuildEnv(options: Pick<Options, 'server' | 'redirect'>): Record<string, string> {
  return { HOME_RENDERER_SERVER_ORIGIN: options.server, HOME_RENDERER_LOGIN_REDIRECT: options.redirect }
}

/** 개발 서버(serve)의 환경 변수. 가짜 로그인이며 비밀값이 없다. dataDir에 DB와 이미지를 둔다. */
export function devServerEnv(port: number, dataDir: string, redirects: readonly string[] = [DEV_REDIRECT]): Record<string, string> {
  const origin = `http://127.0.0.1:${port}`
  return {
    HOME_RENDERER_ENV: 'development',
    HOME_RENDERER_LOGIN: 'fake',
    HOME_RENDERER_PORT: String(port),
    HOME_RENDERER_PUBLIC_ORIGIN: origin,
    HOME_RENDERER_APP_ORIGIN: origin,
    HOME_RENDERER_WEBVIEW_ORIGINS: APP_ORIGINS.join(','),
    HOME_RENDERER_WEBVIEW_REDIRECTS: redirects.join(','),
    HOME_RENDERER_DB: `${dataDir}/server.sqlite`,
    HOME_RENDERER_IMAGE_DIR: `${dataDir}/images`,
  }
}

/** `xcrun simctl list devices --json`에서 이름이 같은 기기를 찾는다. 같은 이름이 여럿이면 iOS가 가장 새로운 것 */
export function findSimulator(json: string, name: string): { udid: string; state: string; runtime: string } | null {
  const { devices } = JSON.parse(json) as { devices: Record<string, { name: string; udid: string; state: string; isAvailable?: boolean }[]> }
  const found = Object.entries(devices).flatMap(([runtime, list]) => list
    .filter((d) => d.name === name && d.isAvailable !== false)
    .map((d) => ({ udid: d.udid, state: d.state, runtime })))
  found.sort((a, b) => runtimeVersion(b.runtime) - runtimeVersion(a.runtime))
  return found[0] ?? null
}

/** `xcrun simctl list runtimes --json`에서 쓸 수 있는 가장 새로운 iOS 런타임 id */
export function newestIosRuntime(json: string): string | null {
  const { runtimes } = JSON.parse(json) as { runtimes: { identifier: string; platform?: string; isAvailable?: boolean }[] }
  const ios = runtimes.filter((r) => r.isAvailable !== false && /\.iOS-/.test(r.identifier))
  ios.sort((a, b) => runtimeVersion(b.identifier) - runtimeVersion(a.identifier))
  return ios[0]?.identifier ?? null
}

function runtimeVersion(id: string): number {
  const m = /iOS-(\d+)-(\d+)/.exec(id)
  return m ? Number(m[1]) * 100 + Number(m[2]) : 0
}
