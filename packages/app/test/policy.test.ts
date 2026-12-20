import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Plugin, UserConfig } from 'vite'
import { AGENT_LINK, contentPolicy, loginRedirectOf, serverOriginOf } from '../build/policy.ts'
import config from '../vite.config.ts'

afterEach(() => vi.unstubAllEnvs())

const directive = (policy: string, name: string) => policy.split('; ').find((d) => d.startsWith(`${name} `))

/** vite.config.ts가 그 모드의 빌드 결과 HTML에 넣는 정책과 출력 폴더 */
function built(mode: string) {
  const resolved = (config as (env: { mode: string; command: 'build' }) => UserConfig)({ mode, command: 'build' })
  const plugin = resolved.plugins!.flat().find((p) => (p as Plugin | null)?.name === 'home-renderer-content-policy') as Plugin
  const tags = (plugin.transformIndexHtml as unknown as () => { attrs: { content: string } }[])()
  return {
    policy: tags[0]!.attrs.content, outDir: resolved.build!.outDir,
    origin: JSON.parse(String(resolved.define!['import.meta.env.VITE_HOME_RENDERER_SERVER_ORIGIN'])) as string,
    redirect: JSON.parse(String(resolved.define!['import.meta.env.VITE_HOME_RENDERER_LOGIN_REDIRECT'])) as string,
  }
}

describe('앱 로그인 뒤 돌아올 주소(M5-13)', () => {
  const server = new URL('https://home.example')
  it('없으면 서버 도메인의 /app/callback이다', () => {
    expect(loginRedirectOf(undefined, server)).toBe('https://home.example/app/callback')
    expect(loginRedirectOf('  ', server)).toBe('https://home.example/app/callback')
  })

  it('https 주소, 앱 스킴, 이 컴퓨터의 http를 받는다', () => {
    for (const ok of ['https://home.example/app/callback', 'homerenderer://auth/callback', 'com.example.home:/callback', 'http://127.0.0.1:5352/']) {
      expect(loginRedirectOf(ok, server)).toBe(ok)
    }
  })

  it('쿼리·#·계정 정보, 원격 http, 위험한 스킴, 정규화되지 않은 주소는 빌드를 멈춘다', () => {
    for (const bad of ['https://home.example/cb?x=1', 'https://home.example/cb#a', 'https://u:p@home.example/cb', 'http://home.example/cb',
      'javascript:alert(1)', 'data:text/html,x', 'blob:https://home.example/x', 'HTTPS://home.example/cb', 'https://home.example', 'not a url']) {
      expect(() => loginRedirectOf(bad, server), bad).toThrow(/HOME_RENDERER_LOGIN_REDIRECT/)
    }
  })
})

describe('서버 주소 확인(앱 빌드)', () => {
  it('https 출처와 이 컴퓨터의 http만 받는다', () => {
    expect(serverOriginOf('https://home.example').origin).toBe('https://home.example')
    expect(serverOriginOf(' https://home.example:8443/ ').origin).toBe('https://home.example:8443')
    for (const local of ['http://localhost:5331', 'http://127.0.0.1:5331', 'http://[::1]:5331']) expect(serverOriginOf(local).protocol).toBe('http:')
  })

  it('없거나, http 원격 주소거나, 출처가 아니면 빌드를 멈춘다', () => {
    for (const bad of [undefined, '', '  ', 'home.example', 'http://home.example', 'ws://home.example', 'https://home.example/api', 'https://home.example/?a',
      'https://home.example/?', 'https://home.example/#x', 'https://user:pw@home.example', 'http://127.0.0.2:5331', 'capacitor://localhost']) {
      expect(() => serverOriginOf(bad), String(bad)).toThrow(/HOME_RENDERER_SERVER_ORIGIN/)
    }
  })
})

describe('콘텐츠 보안 정책', () => {
  it('웹은 같은 출처와 에이전트 연결만 연다', () => {
    expect(directive(contentPolicy('web'), 'connect-src')).toBe(`connect-src 'self' blob: data: ${AGENT_LINK}`)
  })

  it('앱은 에이전트 연결을 빼고 서버의 https·wss를 연다', () => {
    const policy = contentPolicy('app', serverOriginOf('https://home.example'))
    expect(policy).not.toContain('5310')
    expect(directive(policy, 'connect-src')).toBe("connect-src 'self' blob: data: https://home.example wss://home.example")
    expect(directive(contentPolicy('app', serverOriginOf('http://127.0.0.1:5331')), 'connect-src')).toBe("connect-src 'self' blob: data: http://127.0.0.1:5331 ws://127.0.0.1:5331")
  })

  it('앱과 웹은 연결 말고는 같은 정책이다', () => {
    const strip = (policy: string) => policy.split('; ').filter((d) => !d.startsWith('connect-src '))
    expect(strip(contentPolicy('app', serverOriginOf('https://home.example')))).toEqual(strip(contentPolicy('web')))
    expect(() => contentPolicy('app')).toThrow()
  })
})

describe('빌드 설정(vite.config.ts)', () => {
  it('기본 빌드는 dist/에 웹 정책을 넣는다', () => {
    const { policy, outDir, origin, redirect } = built('production')
    expect(outDir).toBe('dist')
    expect(origin).toBe('')
    expect(redirect).toBe('')
    expect(policy).toBe(contentPolicy('web'))
  })

  it('앱 빌드(--mode app)는 dist-app/에 서버 주소를 넣은 앱 정책을 넣고 같은 주소를 앱 코드에 넘긴다', () => {
    vi.stubEnv('HOME_RENDERER_SERVER_ORIGIN', 'https://home.example/')
    const { policy, outDir, origin } = built('app')
    expect(outDir).toBe('dist-app')
    // 앱 코드(src/target.ts)에 넘기는 서버 주소도 CSP와 같은 출처다.
    expect(origin).toBe('https://home.example')
    expect(policy).toBe(contentPolicy('app', new URL('https://home.example')))
    expect(policy).not.toContain(AGENT_LINK)
  })

  it('앱 빌드는 로그인 뒤 돌아올 주소를 앱 코드에 넘긴다', () => {
    vi.stubEnv('HOME_RENDERER_SERVER_ORIGIN', 'https://home.example')
    expect(built('app').redirect).toBe('https://home.example/app/callback')
    vi.stubEnv('HOME_RENDERER_LOGIN_REDIRECT', 'homerenderer://auth/callback')
    expect(built('app').redirect).toBe('homerenderer://auth/callback')
    vi.stubEnv('HOME_RENDERER_LOGIN_REDIRECT', 'javascript:alert(1)')
    expect(() => built('app')).toThrow(/HOME_RENDERER_LOGIN_REDIRECT/)
  })

  it('앱 빌드에 서버 주소가 없으면 설정을 읽을 때 멈춘다', () => {
    vi.stubEnv('HOME_RENDERER_SERVER_ORIGIN', '')
    expect(() => built('app')).toThrow(/HOME_RENDERER_SERVER_ORIGIN/)
  })
})
