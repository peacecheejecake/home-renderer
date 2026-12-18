import { homedir } from 'node:os'
import { join } from 'node:path'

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
  /** 앞단 프록시가 붙인 X-Forwarded-For를 믿고 요청 제한의 주소로 쓴다. */
  trustProxy: boolean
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
  if (provider === 'fake') {
    if (production) throw new ConfigError('운영 설정에서는 가짜 로그인을 켤 수 없다')
    login = { provider: 'fake' }
  } else if (provider === 'google') {
    const clientId = env.GOOGLE_CLIENT_ID
    const clientSecret = env.GOOGLE_CLIENT_SECRET
    if (!clientId || !clientSecret) throw new ConfigError('GOOGLE_CLIENT_ID와 GOOGLE_CLIENT_SECRET 환경 변수가 필요하다')
    login = { provider: 'google', clientId, clientSecret }
  } else {
    throw new ConfigError('HOME_RENDERER_LOGIN은 google 또는 fake다')
  }

  return {
    env: mode,
    host: env.HOME_RENDERER_HOST ?? '127.0.0.1',
    port,
    publicOrigin,
    appOrigin,
    allowedOrigins,
    secureCookies: production || publicOrigin.startsWith('https:'),
    dbPath,
    login,
    sessionTtlMs: 30 * DAY,
    loginTtlMs: 10 * 60 * 1000,
    trustProxy: env.HOME_RENDERER_TRUST_PROXY === '1',
  }
}
