import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  APP_ORIGINS, DEFAULT_AVD, DEFAULT_PORT, DEFAULT_SIMULATOR, DEV_REDIRECT, appBuildEnv, defaultRedirect, devServerEnv, findSimulator,
  newestIosRuntime, parseArgs, reversePort,
} from '../scripts/plan.ts'

const here = resolve(import.meta.dirname, '..')

describe('pnpm mobile 옵션', () => {
  it('기본값은 이 Mac의 개발 서버와 앱 스킴 돌아올 주소, home-renderer 기기다', () => {
    expect(parseArgs(['ios'])).toEqual({
      command: 'ios', server: `http://127.0.0.1:${DEFAULT_PORT}`, redirect: DEV_REDIRECT, port: DEFAULT_PORT,
      simulator: DEFAULT_SIMULATOR, avd: DEFAULT_AVD, build: true, headless: false,
    })
    expect(DEFAULT_SIMULATOR).toContain('home-renderer')
    expect(DEFAULT_AVD).toContain('home-renderer')
  })

  it('https 서버의 기본 돌아올 주소는 그 도메인의 /app/callback이다', () => {
    expect(parseArgs(['android', '--server', 'https://home.example']).redirect).toBe('https://home.example/app/callback')
    expect(defaultRedirect('http://127.0.0.1:5344')).toBe(DEV_REDIRECT)
    expect(parseArgs(['ios', '--server', 'https://h.example', '--redirect', 'homerenderer://auth/callback']).redirect).toBe(DEV_REDIRECT)
  })

  it('--port는 serve 포트이고 기본 서버 주소도 따른다', () => {
    const o = parseArgs(['serve', '--port', '5344'])
    expect(o.port).toBe(5344)
    expect(o.server).toBe('http://127.0.0.1:5344')
  })

  it('잘못된 명령과 옵션은 사용법 오류다', () => {
    for (const argv of [['deploy'], ['ios', '--server'], ['ios', '--port', 'x'], ['ios', '--port', '80'], ['ios', '--wat'], ['ios', '--avd', '--headless']]) {
      expect(() => parseArgs(argv), argv.join(' ')).toThrow()
    }
    expect(parseArgs([]).command).toBe('help')
  })

  it('에뮬레이터 포트 잇기는 이 Mac의 http 서버만이다', () => {
    expect(reversePort('http://127.0.0.1:5375')).toBe(5375)
    expect(reversePort('http://localhost:5344')).toBe(5344)
    expect(reversePort('https://home.example')).toBeNull()
    expect(reversePort('http://192.168.0.2:5375')).toBeNull()
  })
})

describe('빌드와 개발 서버 설정', () => {
  it('앱 빌드에는 서버와 돌아올 주소만 준다', () => {
    expect(appBuildEnv({ server: 'https://h.example', redirect: 'https://h.example/app/callback' })).toEqual({
      HOME_RENDERER_SERVER_ORIGIN: 'https://h.example', HOME_RENDERER_LOGIN_REDIRECT: 'https://h.example/app/callback',
    })
  })

  it('개발 서버는 가짜 로그인, 앱 출처 둘, 돌아올 주소를 받고 비밀값이 없다', () => {
    const env = devServerEnv(5375, '/tmp/x')
    expect(env.HOME_RENDERER_LOGIN).toBe('fake')
    expect(env.HOME_RENDERER_ENV).toBe('development')
    expect(env.HOME_RENDERER_WEBVIEW_ORIGINS).toBe('capacitor://localhost,https://localhost')
    expect(env.HOME_RENDERER_WEBVIEW_REDIRECTS).toBe(DEV_REDIRECT)
    expect(env.HOME_RENDERER_PUBLIC_ORIGIN).toBe('http://127.0.0.1:5375')
    expect(Object.keys(env).some((k) => /KEY|SECRET|TOKEN/.test(k))).toBe(false)
  })

  it('앱 출처는 Capacitor 기본값이고 설정에서 바꾸지 않는다(바꾸면 이 기기의 집이 보이지 않는다)', () => {
    expect(APP_ORIGINS).toEqual(['capacitor://localhost', 'https://localhost'])
    const config = readFileSync(resolve(here, 'capacitor.config.ts'), 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '')
    expect(config).not.toMatch(/iosScheme|androidScheme|hostname/)
  })

  it('Android 매니페스트가 개발용 돌아올 주소를 받는다', () => {
    const manifest = readFileSync(resolve(here, 'android/app/src/main/AndroidManifest.xml'), 'utf8')
    const url = new URL(DEV_REDIRECT)
    expect(manifest).toContain(`android:scheme="${url.protocol.slice(0, -1)}" android:host="${url.host}" android:path="${url.pathname}"`)
  })

  it('네이티브 플러그인 이름이 웹 쪽 registerPlugin과 같다', () => {
    const web = readFileSync(resolve(here, '../platform/src/native/plugins.ts'), 'utf8')
    const ios = readFileSync(resolve(here, 'ios/App/App/MainViewController.swift'), 'utf8')
    const android = readFileSync(resolve(here, 'android/app/src/main/java/dev/homerenderer/app/MainActivity.java'), 'utf8')
    for (const [plugin, file] of [['SecureStore', 'SecureStorePlugin'], ['LoginSession', 'LoginSessionPlugin']] as const) {
      expect(web).toContain(`registerPlugin<${plugin}Plugin>('${plugin}')`)
      expect(ios).toContain(`${file}()`)
      expect(readFileSync(resolve(here, `ios/App/App/${file}.swift`), 'utf8')).toContain(`jsName = "${plugin}"`)
    }
    expect(android).toContain('registerPlugin(SecureStorePlugin.class)')
    expect(readFileSync(resolve(here, 'android/app/src/main/java/dev/homerenderer/app/SecureStorePlugin.java'), 'utf8')).toContain('@CapacitorPlugin(name = "SecureStore")')
  })
})

describe('시뮬레이터 찾기', () => {
  const devices = JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [{ name: 'home-renderer iPhone 17', udid: 'OLD', state: 'Shutdown', isAvailable: true }],
      'com.apple.CoreSimulator.SimRuntime.iOS-27-0': [
        { name: 'home-renderer iPhone 17', udid: 'NEW', state: 'Booted', isAvailable: true },
        { name: 'iPhone 17 Pro', udid: 'USER', state: 'Booted', isAvailable: true },
      ],
    },
  })
  it('이름이 같은 기기 중 iOS가 가장 새로운 것을 고르고, 다른 이름(사용자 기기)은 고르지 않는다', () => {
    expect(findSimulator(devices, 'home-renderer iPhone 17')?.udid).toBe('NEW')
    expect(findSimulator(devices, 'home-renderer iPhone 16')).toBeNull()
  })
  it('가장 새로운 iOS 런타임', () => {
    const runtimes = JSON.stringify({ runtimes: [
      { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-2', isAvailable: true },
      { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0', isAvailable: true },
      { identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-27-0', isAvailable: true },
    ] })
    expect(newestIosRuntime(runtimes)).toBe('com.apple.CoreSimulator.SimRuntime.iOS-27-0')
  })
})
