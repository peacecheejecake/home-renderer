import { isFakeProvider } from '../auth/fake.ts'
import { LoginError } from '../auth/provider.ts'
import { escapeHtml, parseCookies, serializeCookie } from '../http/io.ts'
import type { Reply, RequestContext, Route } from '../http/router.ts'
import { codeChallenge, hashToken, newToken, safeEqual } from '../tokens.ts'
import type { AppDeps } from './deps.ts'

/**
 * 로그인 뒤 돌아갈 경로를 앱 안의 상대 경로로만 남긴다. 그 밖의 값은 모두 '/'다(M3-5 기준 2: 외부 주소로 보내지 않는다).
 * '//evil.example'이나 '/\evil.example'은 브라우저가 다른 호스트로 읽으므로 막는다.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || value.length > 2000 || !value.startsWith('/') || value.startsWith('//')) return '/'
  // 제어 문자와 역슬래시는 브라우저마다 다르게 고쳐 읽어 호스트가 바뀔 수 있다.
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return '/'
  const base = 'http://return-to.invalid'
  let url: URL
  try {
    url = new URL(value, base)
  } catch {
    return '/'
  }
  if (url.origin !== base) return '/'
  return url.pathname + url.search + url.hash
}

const failure = (deps: AppDeps): Reply => ({
  status: 400,
  html: page('로그인하지 못했습니다', `<p>로그인하지 못했습니다. 처음부터 다시 시도해 주세요.</p>
<p><a href="${escapeHtml(deps.config.appOrigin)}/">앱으로 돌아가기</a></p>`),
  cookies: [serializeCookie(deps.cookies.login, '', { secure: deps.config.secureCookies, maxAge: 0 })],
})

export const page = (title: string, body: string) => `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title></head><body>${body}</body></html>`

export function authRoutes(deps: AppDeps, log: (event: string, detail?: Record<string, unknown>) => void): Route[] {
  const { config, store, provider, cookies, connections, now } = deps
  const redirectUri = `${config.publicOrigin}/auth/callback`
  const clear = (name: string) => serializeCookie(name, '', { secure: config.secureCookies, maxAge: 0 })

  const routes: Route[] = [
    {
      method: 'GET', path: '/auth/login', access: { kind: 'public' },
      async handler(ctx) {
        const state = newToken()
        const nonce = newToken()
        const verifier = newToken()
        const binding = newToken()
        const t = now()
        await store.saveLoginAttempt({
          stateHash: hashToken(state),
          bindingHash: hashToken(binding),
          nonce,
          codeVerifier: verifier,
          returnTo: safeReturnTo(ctx.url.searchParams.get('returnTo')),
          expiresAt: t + config.loginTtlMs,
        }, t)
        return {
          status: 303,
          redirect: provider.authorizationUrl({ state, nonce, codeChallenge: codeChallenge(verifier), redirectUri }),
          cookies: [serializeCookie(cookies.login, binding, { secure: config.secureCookies, maxAge: config.loginTtlMs / 1000 })],
        }
      },
    },
    {
      method: 'GET', path: '/auth/callback', access: { kind: 'public' },
      async handler(ctx) {
        const params = ctx.url.searchParams
        const state = params.get('state')
        const code = params.get('code')
        if (!state || state.length > 200) return failure(deps)
        // 시도는 꺼내면서 지운다. 같은 응답을 다시 보내면(재사용) 여기서 걸린다.
        const attempt = await store.takeLoginAttempt(hashToken(state), now())
        if (!attempt) {
          log('login.rejected', { reason: 'state' })
          return failure(deps)
        }
        const binding = parseCookies(ctx.req.headers.cookie).get(cookies.login)
        if (!binding || !safeEqual(hashToken(binding), attempt.bindingHash)) {
          log('login.rejected', { reason: 'binding' })
          return failure(deps)
        }
        if (!code || code.length > 2000 || params.has('error')) {
          log('login.rejected', { reason: 'denied' })
          return failure(deps)
        }
        let result
        try {
          result = await provider.exchange({ code, codeVerifier: attempt.codeVerifier, redirectUri })
        } catch (error) {
          if (!(error instanceof LoginError)) throw error
          log('login.rejected', { reason: 'provider', message: error.message })
          return failure(deps)
        }
        if (result.nonce === null || !safeEqual(result.nonce, attempt.nonce)) {
          log('login.rejected', { reason: 'nonce' })
          return failure(deps)
        }
        const user = await store.upsertUser(result.identity, now())
        // 이 브라우저의 이전 세션은 끝낸다. 다른 사람으로 다시 로그인한 경우에도 이전 사람의 세션이 남지 않게 한다.
        if (ctx.session) {
          await store.deleteSession(ctx.session.id)
          connections.closeSession(ctx.session.id)
        }
        const token = newToken()
        const t = now()
        await store.createSession({ tokenHash: hashToken(token), userId: user.id, createdAt: t, expiresAt: t + config.sessionTtlMs })
        log('login.ok', { userId: user.id })
        return {
          status: 303,
          // 앱 로그인(M5-13)의 확인 화면은 서버의 경로다. 웹 앱 주소(appOrigin)가 서버와 다른 개발 설정에서도 서버로 돌아간다.
          redirect: (attempt.returnTo.startsWith('/auth/app/') ? config.publicOrigin : config.appOrigin) + attempt.returnTo,
          cookies: [
            serializeCookie(cookies.session, token, { secure: config.secureCookies, maxAge: config.sessionTtlMs / 1000 }),
            clear(cookies.login),
          ],
        }
      },
    },
    {
      // 로그인하지 않았어도 쿠키는 지운다. 그래서 공개 경로다.
      method: 'POST', path: '/auth/logout', access: { kind: 'public' },
      async handler(ctx) {
        if (ctx.session) {
          await store.deleteSession(ctx.session.id)
          connections.closeSession(ctx.session.id)
        }
        return { status: 204, cookies: [clear(cookies.session)] }
      },
    },
    {
      method: 'POST', path: '/auth/logout-all', access: { kind: 'signedIn' },
      async handler(ctx) {
        const user = ctx.user!
        await store.deleteUserSessions(user.id)
        connections.closeUser(user.id)
        return { status: 204, cookies: [clear(cookies.session)] }
      },
    },
  ]

  if (isFakeProvider(provider)) {
    const fake = provider
    const request = (p: URLSearchParams) => ({
      state: p.get('state') ?? '',
      nonce: p.get('nonce') ?? '',
      codeChallenge: p.get('code_challenge') ?? '',
      redirectUri: p.get('redirect_uri') ?? '',
    })
    routes.push(
      {
        method: 'GET', path: '/auth/fake/authorize', access: { kind: 'public' },
        handler(ctx: RequestContext): Reply {
          const r = request(ctx.url.searchParams)
          const hidden = Object.entries({ state: r.state, nonce: r.nonce, code_challenge: r.codeChallenge, redirect_uri: r.redirectUri })
            .map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`).join('')
          return {
            status: 200,
            headers: {
              'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
              // no-referrer(기본)면 브라우저가 이 양식의 POST에 Origin: null을 붙여 BAD_ORIGIN으로 막힌다(M3-13에서 발견).
              'referrer-policy': 'same-origin',
            },
            html: page('가짜 로그인(시험용)', `<h1>가짜 로그인(시험용)</h1>
<p>개발과 시험에서만 나오는 화면입니다.</p>
<form method="post" action="/auth/fake/authorize">${hidden}
<p><label>sub <input name="sub" required value="dev-user"></label></p>
<p><label>이름 <input name="name" value="개발자"></label></p>
<p><label>이메일 <input name="email" value="dev@example.com"></label></p>
<p><button type="submit">로그인</button></p></form>`),
          }
        },
      },
      {
        method: 'POST', path: '/auth/fake/authorize', access: { kind: 'public' },
        async handler(ctx) {
          const form = await ctx.form()
          const r = request(form)
          let code: string
          try {
            code = fake.approve(r, { sub: form.get('sub') ?? '', name: form.get('name') || null, email: form.get('email') || null })
          } catch (error) {
            if (error instanceof LoginError) return failure(deps)
            throw error
          }
          const url = new URL(redirectUri)
          url.searchParams.set('code', code)
          url.searchParams.set('state', r.state)
          return { status: 303, redirect: url.href }
        },
      },
    )
  }
  return routes
}
