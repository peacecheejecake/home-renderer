import { homedir } from 'node:os'
import { join } from 'node:path'
import type { TrustProxy } from './http/io.ts'

export type ServerEnv = 'production' | 'development' | 'test'

export type LoginConfig =
  | { provider: 'google'; clientId: string; clientSecret: string }
  /** 시험용. 운영(production)에서는 만들 수 없다. */
  | { provider: 'fake' }

export interface ServerConfig {
  env: ServerEnv
  host: string
  port: number
  /** 이 서버의 바깥 주소(scheme://host[:port]). 로그인 콜백 주소를 여기서 만든다. */
  publicOrigin: string
  /** 로그인 뒤 돌아갈 앱의 주소. 설정 값이라 사용자가 바꿀 수 없다. */
  appOrigin: string
  /** 쿠키로 인증하는 쓰기 요청과 WebSocket을 받아들이는 Origin. 정확히 같아야 한다. */
  allowedOrigins: string[]
  /** 쿠키에 Secure와 __Host- 접두어를 붙인다. 운영은 늘 켠다. */
  secureCookies: boolean
  dbPath: string
  login: LoginConfig
  sessionTtlMs: number
  loginTtlMs: number
  /** 요청 제한의 주소를 앞단 프록시가 붙인 머리글에서 얼마나 믿고 읽을지(clientAddress) */
  trustProxy: TrustProxy
}

export const DEFAULT_PORT = 5331
const DAY = 24 * 60 * 60 * 1000

export class ConfigError extends Error {
  override name = 'ConfigError'
}

/** "scheme://host[:port]"만 받는다. 경로나 끝의 /가 있으면 Origin 비교가 어긋난다. */
function origin(value: string, name: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ConfigError(`${name}가 주소가 아니다`)
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== value) {
    throw new ConfigError(`${name}는 scheme://host[:port] 형식이어야 한다`)
  }
  return url.origin
}

/** 이 기기 안에서만 닿는 주소인지. 0.0.0.0, ::처럼 모든 주소에 묶는 값은 루프백이 아니다. */
function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

/**
 * HOME_RENDERER_TRUST_PROXY: 없거나 0이면 믿지 않고, 1~10이면 그 단수의 프록시를, cloudflare면 CF-Connecting-IP를 믿는다.
 * 예전 값 1은 프록시 1단으로 읽힌다.
 */
function trustProxyOf(value: string | undefined): TrustProxy {
  if (value === undefined || value === '' || value === '0') return false
  if (value === 'cloudflare') return 'cloudflare'
  if (/^[1-9]\d?$/.test(value) && Number(value) <= 10) return Number(value)
  throw new ConfigError('HOME_RENDERER_TRUST_PROXY는 0~10의 수 또는 cloudflare다')
}

/**
 * 환경 변수에서 설정을 읽는다. HOME_RENDERER_ENV가 없으면 운영(production)으로 본다.
 * 빠뜨린 설정 때문에 운영 서버에서 가짜 로그인이 켜지는 일이 없게 하기 위해서다.
 * 비밀값(GOOGLE_CLIENT_SECRET)은 환경 변수로만 받는다.
 */
export function loadConfig(env: Record<string, string | undefined>): ServerConfig {
  const mode = env.HOME_RENDERER_ENV ?? 'production'
  if (mode !== 'production' && mode !== 'development' && mode !== 'test') {
    throw new ConfigError('HOME_RENDERER_ENV는 production, development, test 중 하나다')
  }
  const production = mode === 'production'
  const port = env.HOME_RENDERER_PORT === undefined ? DEFAULT_PORT : Number(env.HOME_RENDERER_PORT)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError('HOME_RENDERER_PORT가 잘못되었다')

  const publicOrigin = env.HOME_RENDERER_PUBLIC_ORIGIN !== undefined
    ? origin(env.HOME_RENDERER_PUBLIC_ORIGIN, 'HOME_RENDERER_PUBLIC_ORIGIN')
    : production ? null : `http://localhost:${port}`
  if (publicOrigin === null) throw new ConfigError('운영에서는 HOME_RENDERER_PUBLIC_ORIGIN이 필요하다')
  if (production && !publicOrigin.startsWith('https:')) throw new ConfigError('운영에서는 HTTPS 주소만 쓴다')
  const appOrigin = env.HOME_RENDERER_APP_ORIGIN !== undefined
    ? origin(env.HOME_RENDERER_APP_ORIGIN, 'HOME_RENDERER_APP_ORIGIN')
    : production ? publicOrigin : 'http://localhost:5304'
  if (production && !appOrigin.startsWith('https:')) throw new ConfigError('운영에서는 HTTPS 주소만 쓴다')
  const extra = (env.HOME_RENDERER_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    .map((value) => origin(value, 'HOME_RENDERER_ALLOWED_ORIGINS'))
  const allowedOrigins = [...new Set([publicOrigin, appOrigin, ...extra])]

  const dbPath = env.HOME_RENDERER_DB ?? (mode === 'test' ? ':memory:' : production ? null : join(homedir(), '.home-renderer', 'server-dev.sqlite'))
  if (dbPath === null) throw new ConfigError('운영에서는 HOME_RENDERER_DB가 필요하다')

  const provider = env.HOME_RENDERER_LOGIN ?? 'google'
  let login: LoginConfig
  const host = env.HOME_RENDERER_HOST ?? '127.0.0.1'
  if (provider === 'fake') {
    if (production) throw new ConfigError('운영 설정에서는 가짜 로그인을 켤 수 없다')
    // 가짜 로그인은 아무나 아무 이름으로 들어온다. 같은 기기 밖에서 닿는 주소에 묶을 때는 명시적으로 켠 경우만 허용한다.
    if (!isLoopback(host) && env.HOME_RENDERER_FAKE_LOGIN_REMOTE !== '1') {
      throw new ConfigError('가짜 로그인은 루프백 주소(127.0.0.1, ::1, localhost)에 묶을 때만 켠다. 다른 주소면 HOME_RENDERER_FAKE_LOGIN_REMOTE=1이 필요하다')
    }
    login = { provider: 'fake' }
  } else if (provider === 'google') {
    const clientId = env.GOOGLE_CLIENT_ID
    const clientSecret = env.GOOGLE_CLIENT_SECRET
    if (!clientId || !clientSecret) throw new ConfigError('GOOGLE_CLIENT_ID와 GOOGLE_CLIENT_SECRET 환경 변수가 필요하다')
    login = { provider: 'google', clientId, clientSecret }
  } else {
    throw new ConfigError('HOME_RENDERER_LOGIN은 google 또는 fake다')
  }

  const trustProxy = trustProxyOf(env.HOME_RENDERER_TRUST_PROXY)

  return {
    env: mode,
    host,
    port,
    publicOrigin,
    appOrigin,
    allowedOrigins,
    secureCookies: production || publicOrigin.startsWith('https:'),
    dbPath,
    login,
    sessionTtlMs: 30 * DAY,
    loginTtlMs: 10 * 60 * 1000,
    trustProxy,
  }
}

/**
 * 운영 설정에서 앞단을 믿지 않는데 서버가 루프백에 묶여 있으면 같은 기기의 앞단(Caddy, cloudflared) 뒤로 보인다.
 * 그 앞단이 넘긴 요청은 모두 루프백에서 오므로 HTTPS 검사가 사실상 꺼진다. 시작을 막지는 않고 기록에 경고한다.
 */
export function proxyWarning(config: Pick<ServerConfig, 'env' | 'host' | 'trustProxy'>): string | null {
  if (config.env !== 'production' || config.trustProxy !== false || !isLoopback(config.host)) return null
  return 'HOME_RENDERER_TRUST_PROXY가 0인데 서버가 루프백에 묶여 있다. 같은 기기의 앞단 뒤라면 HTTPS 검사가 사실상 꺼진다. Caddy면 1, Cloudflare Tunnel이면 cloudflare로 정한다'
}
