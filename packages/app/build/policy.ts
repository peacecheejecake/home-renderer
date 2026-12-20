/**
 * 빌드 결과에 넣는 콘텐츠 보안 정책. 외부 주소로 요청하지 않는다는 약속을 브라우저가 지키게 한다.
 *
 * - 웹(`web`): 서버는 같은 출처('self')다. 이 컴퓨터의 에이전트 연결 프로그램(pnpm mcp) 주소 하나만 더 연다.
 * - 웹뷰 앱(`app`): 앱 안의 출처(capacitor://localhost 등)에서 열리므로 서버가 다른 출처다. 서버 주소(https와 wss)를 연다.
 *   에이전트 연결은 앱에 없으므로 넣지 않는다.
 */

/** 이 컴퓨터의 에이전트 연결 프로그램(pnpm mcp). 주소까지 같은 이 연결 하나만 허용한다. 사용자가 켜야 연결한다. */
export const AGENT_LINK = 'ws://127.0.0.1:5310/app'

export type BuildTarget = 'web' | 'app'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * 앱 빌드가 부를 서버의 주소(HOME_RENDERER_SERVER_ORIGIN)를 확인해 출처(스킴, 호스트, 포트)로 돌려준다.
 * https만 받는다. 시뮬레이터에서 이 컴퓨터의 개발 서버를 쓸 때만 http(localhost, 127.0.0.1, [::1])를 받는다.
 * 경로·물음표·#이 붙었거나 계정 정보가 든 주소는 잘못 적은 것으로 보고 거절한다.
 */
export function serverOriginOf(value: string | undefined): URL {
  if (!value?.trim()) throw new Error('앱 빌드에는 HOME_RENDERER_SERVER_ORIGIN(서버의 https 주소)이 필요합니다.')
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error(`HOME_RENDERER_SERVER_ORIGIN이 주소가 아닙니다: ${value}`)
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))
  if (!secure) throw new Error(`HOME_RENDERER_SERVER_ORIGIN은 https 주소여야 합니다(이 컴퓨터의 개발 서버만 http): ${value}`)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash || value.trim().endsWith('?') || value.trim().endsWith('#')) {
    throw new Error(`HOME_RENDERER_SERVER_ORIGIN에는 출처(https://호스트[:포트])만 적습니다: ${value}`)
  }
  return url
}

/** 앱 로그인 뒤 돌아올 주소로 쓸 수 없는 스킴. 브라우저 안의 다른 문서나 스크립트다. */
const NOT_APP_SCHEMES = new Set(['javascript', 'data', 'blob', 'file', 'about', 'vbscript', 'ws', 'wss', 'ftp'])

/**
 * 앱 로그인(M5-13) 뒤 서버가 돌려보낼 앱 주소(HOME_RENDERER_LOGIN_REDIRECT)를 확인한다. 없으면 서버 도메인의
 * `/app/callback`(Universal Link·App Link)이다. https와 앱 스킴(예: `homerenderer://auth/callback`)을 받고, http는 이 컴퓨터만 받는다.
 * 서버가 code와 state를 쿼리로 붙이므로 쿼리·#·계정 정보는 없어야 한다. 서버의 HOME_RENDERER_WEBVIEW_REDIRECTS에 같은 글자로 넣는다.
 */
export function loginRedirectOf(value: string | undefined, server: URL): string {
  if (!value?.trim()) return `${server.origin}/app/callback`
  const text = value.trim()
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`HOME_RENDERER_LOGIN_REDIRECT가 주소가 아닙니다: ${value}`)
  }
  const scheme = url.protocol.slice(0, -1)
  const allowed = scheme === 'https' || (scheme === 'http' && LOOPBACK.has(url.hostname)) || (/^[a-z][a-z0-9+.-]*$/.test(scheme) && scheme !== 'http' && !NOT_APP_SCHEMES.has(scheme))
  if (!allowed) throw new Error(`HOME_RENDERER_LOGIN_REDIRECT는 https 주소나 앱 스킴이어야 합니다(이 컴퓨터만 http): ${value}`)
  if (url.username || url.password || url.search || url.hash || text.includes('?') || text.includes('#') || url.href !== text) {
    throw new Error(`HOME_RENDERER_LOGIN_REDIRECT는 쿼리·# 없이 정규화된 주소로 적습니다(${url.href}): ${value}`)
  }
  return text
}

/** CSP 한 줄. app이면 server가 있어야 한다. */
export function contentPolicy(target: BuildTarget, server?: URL): string {
  let connect: string
  if (target === 'web') connect = AGENT_LINK
  else {
    if (!server) throw new Error('앱 빌드의 정책에는 서버 주소가 필요합니다.')
    const socket = `${server.protocol === 'https:' ? 'wss:' : 'ws:'}//${server.host}`
    connect = `${server.origin} ${socket}`
  }
  return [
    "default-src 'self'", "img-src 'self' blob: data:", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
    "script-src 'self' 'wasm-unsafe-eval'", `connect-src 'self' blob: data: ${connect}`, "worker-src 'self' blob:", "object-src 'none'",
    "base-uri 'none'", "form-action 'none'",
  ].join('; ')
}
