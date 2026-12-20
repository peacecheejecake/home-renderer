import { escapeHtml, parseCookies, serializeCookie } from '../http/io.ts'
import type { Reply, RequestContext, Route } from '../http/router.ts'
import { codeChallenge, hashToken, newToken, safeEqual } from '../tokens.ts'
import { page } from './auth.ts'
import type { AppDeps } from './deps.ts'

/**
 * 웹뷰 앱 로그인(M5-13, 계획 2.9·결정 9).
 *
 * 1. 앱이 검증값(verifier)과 state를 만들어 지속 저장소에 두고, challenge(S256)와 state, 돌아올 주소를 담아
 *    시스템 브라우저로 GET /auth/app/start를 연다. 서버는 시도를 만들고 이 브라우저에 묶는 쿠키를 심는다.
 * 2. /auth/app/confirm: 그 쿠키가 없으면 거절한다. 브라우저에 세션이 없으면 보통 로그인(/auth/login)을 거쳐 돌아오고,
 *    세션이 있어도 늘 "앱에 로그인할까요"를 묻는다. 남이 시작한 시도의 주소를 열게 하는 공격에서 사용자가 알아챌 자리다.
 * 3. 확인하면 시도를 지우고 한 번 쓰는 코드(60초)를 만들어 허용 목록의 앱 주소로 보낸다(code, state). 토큰은 주소에 싣지 않는다.
 * 4. 앱이 POST /auth/app/token으로 코드와 검증값을 보내면 앱 세션 토큰(브라우저 세션과 다른 값, kind 'app')을 준다.
 *    코드는 한 번만 쓰이고, 검증값이 틀려도 써 버린다.
 */

/** PKCE S256 challenge: SHA-256의 base64url(43글자) */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
/** RFC 7636의 code_verifier */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/
/** 앱이 만든 state. 앱 주소에 그대로 붙이므로 안전한 글자만 받는다. */
const STATE = /^[A-Za-z0-9_-]{16,128}$/
/** 서버가 만든 토큰(newToken) */
const TOKEN = /^[A-Za-z0-9_-]{43}$/

export const APP_LOGIN_PATHS = ['/auth/app/start', '/auth/app/confirm', '/auth/app/token'] as const

/** 확인 화면 양식이 보낼 수 있는 곳. 양식은 이 서버로 보내고, 서버가 앱 주소로 넘기므로 그 주소도 넣는다(CSP는 넘긴 곳도 본다). */
function formTarget(redirect: string): string {
  const url = new URL(redirect)
  return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : url.protocol
}

/** 허용 목록의 앱 주소에 값을 붙인다. 주소는 설정에서 확인했으므로 쿼리와 #이 없다. */
function back(redirect: string, values: Record<string, string>): string {
  const url = new URL(redirect)
  for (const [k, v] of Object.entries(values)) url.searchParams.set(k, v)
  return url.href
}

export function appLoginRoutes(deps: AppDeps, log: (event: string, detail?: Record<string, unknown>) => void): Route[] {
  const { config, store, cookies, now } = deps
  if (config.webviewOrigins.length === 0) return []
  const redirects = new Set(config.webviewRedirects)
  const webviewOrigins = new Set(config.webviewOrigins)
  const clearBinding = serializeCookie(cookies.appLogin, '', { secure: config.secureCookies, maxAge: 0 })

  const failure = (): Reply => ({
    status: 400,
    html: page('앱에 로그인하지 못했습니다', '<p>앱에 로그인하지 못했습니다. 이 창을 닫고 앱에서 처음부터 다시 시도해 주세요.</p>'),
    cookies: [clearBinding],
  })

  /** 시도 주소의 값과 이 브라우저의 쿠키가 모두 맞을 때만 시도를 돌려준다. */
  async function attemptOf(ctx: RequestContext, value: string | null) {
    if (!value || !TOKEN.test(value)) return null
    const binding = parseCookies(ctx.req.headers.cookie).get(cookies.appLogin)
    if (!binding || binding.length > 200) return null
    const attemptHash = hashToken(value)
    const attempt = await store.findAppLoginAttempt(attemptHash, now())
    if (!attempt || !safeEqual(hashToken(binding), attempt.bindingHash)) return null
    return { attempt, attemptHash, bindingHash: hashToken(binding) }
  }

  return [
    {
      method: 'GET', path: '/auth/app/start', access: { kind: 'public' },
      async handler(ctx) {
        const p = ctx.url.searchParams
        const challenge = p.get('challenge') ?? ''
        const state = p.get('state') ?? ''
        const redirect = p.get('redirect') ?? ''
        if (!CHALLENGE.test(challenge) || !STATE.test(state) || !redirects.has(redirect)) {
          log('app-login.rejected', { reason: 'start' })
          return failure()
        }
        const attempt = newToken()
        const binding = newToken()
        const t = now()
        await store.saveAppLoginAttempt({
          attemptHash: hashToken(attempt), bindingHash: hashToken(binding), challenge, state, redirect, expiresAt: t + config.loginTtlMs,
        }, t)
        return {
          status: 303,
          redirect: `${config.publicOrigin}/auth/app/confirm?attempt=${attempt}`,
          cookies: [serializeCookie(cookies.appLogin, binding, { secure: config.secureCookies, maxAge: config.loginTtlMs / 1000 })],
        }
      },
    },
    {
      method: 'GET', path: '/auth/app/confirm', access: { kind: 'public' },
      async handler(ctx) {
        const value = ctx.url.searchParams.get('attempt')
        const found = await attemptOf(ctx, value)
        if (!found) {
          log('app-login.rejected', { reason: 'attempt' })
          return failure()
        }
        // 앱 토큰으로 들어온 요청은 여기 오지 않는다(시스템 브라우저의 쿠키 세션만). 로그인하지 않았으면 보통 로그인을 거친다.
        if (!ctx.user || ctx.session?.kind !== 'web') {
          return { status: 303, redirect: `${config.publicOrigin}/auth/login?returnTo=${encodeURIComponent(`/auth/app/confirm?attempt=${value}`)}` }
        }
        const who = [ctx.user.name, ctx.user.email].filter(Boolean).join(', ') || '이 계정'
        return {
          status: 200,
          headers: {
            'content-security-policy': `default-src 'none'; form-action 'self' ${formTarget(found.attempt.redirect)}; frame-ancestors 'none'`,
            // no-referrer면 브라우저가 이 양식의 POST에 Origin: null을 붙여 BAD_ORIGIN으로 막힌다.
            'referrer-policy': 'same-origin',
          },
          html: page('앱에 로그인', `<h1>home-renderer 앱에 로그인할까요?</h1>
<p><strong>${escapeHtml(who)}</strong>(으)로 이 기기의 home-renderer 앱에 로그인합니다.</p>
<p>앱에서 직접 로그인을 시작한 경우에만 누르세요. 다른 사람이 보낸 주소를 열어 이 화면이 나왔다면 취소하세요.</p>
<form method="post" action="/auth/app/confirm">
<input type="hidden" name="attempt" value="${escapeHtml(value!)}">
<p><button type="submit" name="decision" value="allow">앱에 로그인</button>
<button type="submit" name="decision" value="cancel">취소</button></p></form>`),
        }
      },
    },
    {
      method: 'POST', path: '/auth/app/confirm', access: { kind: 'public' },
      async handler(ctx) {
        const form = await ctx.form()
        const value = form.get('attempt')
        const found = await attemptOf(ctx, value)
        if (!found || !ctx.user || !ctx.session || ctx.session.kind !== 'web') {
          log('app-login.rejected', { reason: 'confirm' })
          return failure()
        }
        const { attempt, attemptHash, bindingHash } = found
        if (form.get('decision') !== 'allow') {
          await store.deleteAppLoginAttempt(attemptHash)
          return { status: 303, redirect: back(attempt.redirect, { error: 'access_denied', state: attempt.state }), cookies: [clearBinding] }
        }
        const code = newToken()
        const t = now()
        const confirmed = await store.confirmAppLogin({
          attemptHash, bindingHash,
          code: { codeHash: hashToken(code), userId: ctx.user.id, sessionId: ctx.session.id, expiresAt: t + config.appCodeTtlMs },
        }, t)
        if (!confirmed) {
          log('app-login.rejected', { reason: 'confirm' })
          return failure()
        }
        log('app-login.confirmed', { userId: ctx.user.id })
        return { status: 303, redirect: back(confirmed.redirect, { code, state: confirmed.state }), cookies: [clearBinding] }
      },
    },
    {
      // 앱(웹뷰)만 부른다. 다른 출처의 페이지가 가로챈 코드를 바꾸지 못하게 Origin을 본다(검증값이 있어야 하는 것과 별도로).
      method: 'POST', path: '/auth/app/token', access: { kind: 'public' },
      async handler(ctx) {
        const origin = ctx.req.headers.origin
        if (typeof origin !== 'string' || !webviewOrigins.has(origin)) return { status: 403, json: { error: 'BAD_ORIGIN' } }
        const body = await ctx.json() as { code?: unknown; verifier?: unknown } | null
        const code = body?.code
        const verifier = body?.verifier
        if (typeof code !== 'string' || !TOKEN.test(code) || typeof verifier !== 'string' || !VERIFIER.test(verifier)) {
          return { status: 400, json: { error: 'INVALID_REQUEST' } }
        }
        const t = now()
        // 꺼내며 지운다. 검증값이 틀려도 코드는 다시 쓸 수 없다.
        const grant = await store.takeAppLoginCode(hashToken(code), t)
        if (!grant || !safeEqual(codeChallenge(verifier), grant.challenge)) {
          log('app-login.rejected', { reason: grant ? 'verifier' : 'code' })
          return { status: 400, json: { error: 'INVALID_GRANT' } }
        }
        const user = await store.getUser(grant.userId)
        if (!user || user.deletedAt !== null) return { status: 400, json: { error: 'INVALID_GRANT' } }
        const token = newToken()
        const session = await store.createSession({
          tokenHash: hashToken(token), userId: user.id, createdAt: t, expiresAt: t + config.sessionTtlMs, kind: 'app',
        })
        log('app-login.ok', { userId: user.id })
        return {
          status: 200,
          json: { token, expiresAt: session.expiresAt, user: { id: user.id, name: user.name, email: user.email } },
        }
      },
    },
  ]
}
