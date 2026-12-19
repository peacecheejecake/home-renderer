/**
 * M5-1b 시제품의 앱 로그인 다리. 서버(packages/server, 가짜 로그인)를 자식 프로세스로 띄우고 그 앞에 선다.
 *
 * 시스템 브라우저 → 서버의 가짜 로그인 → 이 다리의 /app-login/finish → 앱 딥링크(한 번 쓰는 코드) → 앱이 코드와 검증값으로
 * 앱 세션 토큰을 받는다. M5-13이 서버 안에 만들 흐름을 서버를 고치지 않고 흉내 낸다. 그래서 앱 세션 토큰은 서버의
 * 쿠키 세션 값을 그대로 쓰고, 앱의 요청은 다리가 쿠키로 바꿔 서버에 넘긴다. 제품 코드가 아니다.
 *
 * 실행: node bridge/main.ts  (BRIDGE_PORT 기본 5337, SERVER_PORT 기본 5336)
 */
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'

const here = import.meta.dirname
const repo = resolve(here, '../../..')
const data = resolve(here, '../.data')
const bridgePort = Number(process.env.BRIDGE_PORT ?? 5337)
const serverPort = Number(process.env.SERVER_PORT ?? 5336)
/** 앱과 시스템 브라우저가 보는 주소. iOS 시뮬레이터는 Mac의 localhost를 같이 쓰고, Android 에뮬레이터는 adb reverse로 잇는다. */
const origin = `http://localhost:${bridgePort}`
const scheme = process.env.APP_SCHEME ?? 'homerenderer-proto'
/** Capacitor 앱의 출처. iOS는 capacitor://localhost, Android는 https://localhost다. */
const appOrigins = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost'])
const SESSION_COOKIE = 'hr_session'
/** start를 연 브라우저에만 심는 쿠키. finish에서 같은 브라우저인지 본다(공격자가 시작한 흐름을 남의 브라우저에서 끝내지 못하게). */
const ATTEMPT_COOKIE = 'hr_app_attempt'
const CODE_TTL_MS = 60_000
const ATTEMPT_TTL_MS = 10 * 60_000

mkdirSync(join(data, 'images'), { recursive: true })
const reportFile = join(data, 'reports.jsonl')

const server = spawn(process.execPath, [join(repo, 'packages/server/src/main.ts')], {
  cwd: join(repo, 'packages/server'),
  // 쓰는 값만 넘긴다. AI 키 같은 값이 시제품 서버에 새어 들어가지 않게 한다.
  env: {
    PATH: process.env.PATH, HOME: process.env.HOME,
    HOME_RENDERER_ENV: 'development', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_HOST: '127.0.0.1',
    HOME_RENDERER_PORT: String(serverPort), HOME_RENDERER_PUBLIC_ORIGIN: origin, HOME_RENDERER_APP_ORIGIN: origin,
    HOME_RENDERER_DB: join(data, 'server.sqlite'), HOME_RENDERER_IMAGE_DIR: join(data, 'images'),
  },
  stdio: ['ignore', 'inherit', 'inherit'],
})
server.on('exit', (code) => {
  console.error(`서버가 끝났다(${code})`)
  process.exit(1)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.kill('SIGTERM')
    process.exit(0)
  })
}

const b64url = (bytes: Buffer) => bytes.toString('base64url')
const newToken = () => b64url(randomBytes(32))
const challengeOf = (verifier: string) => b64url(createHash('sha256').update(verifier).digest())

/** 앱이 시작한 로그인. 앱이 만든 검증값의 해시(challenge)와 state를 붙들어 둔다. */
const attempts = new Map<string, { challenge: string; state: string; binding: string; expiresAt: number }>()
/** 딥링크로 넘긴 한 번 쓰는 코드 */
const codes = new Map<string, { challenge: string; session: string; expiresAt: number }>()

const cookieOf = (req: IncomingMessage, name: string) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return null
}

function cors(req: IncomingMessage, res: ServerResponse) {
  const from = req.headers.origin
  if (from && appOrigins.has(from)) {
    res.setHeader('access-control-allow-origin', from)
    res.setHeader('vary', 'origin')
    res.setHeader('access-control-allow-headers', 'authorization, content-type')
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
  }
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const html = (res: ServerResponse, status: number, title: string, body: string) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
  res.end(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>body{font:17px system-ui;margin:24px}a.button{display:inline-block;padding:14px 20px;background:#1f6feb;color:#fff;border-radius:10px;text-decoration:none}</style>
</head><body>${body}</body></html>`)
}

async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<string> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new Error('본문이 너무 크다')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 서버에 그대로 넘긴다. Host와 Origin은 브라우저가 보낸 값을 둔다(서버가 Origin으로 쓰기 요청을 거른다). */
function proxy(req: IncomingMessage, res: ServerResponse, override?: { path?: string; method?: string; headers?: Record<string, string> }) {
  const upstream = httpRequest({
    host: '127.0.0.1', port: serverPort, method: override?.method ?? req.method, path: override?.path ?? req.url,
    headers: { ...req.headers, ...override?.headers },
  }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers)
    up.pipe(res)
  })
  upstream.on('error', () => json(res, 502, { error: 'SERVER_UNREACHABLE' }))
  if (override?.method === 'GET') upstream.end()
  else req.pipe(upstream)
}

/** 서버에 쿠키 세션으로 물어 로그인한 사람을 얻는다 */
function sessionUser(session: string): Promise<{ id: string; name: string | null } | null> {
  return new Promise((done) => {
    const r = httpRequest({ host: '127.0.0.1', port: serverPort, path: '/api/session', headers: { cookie: `${SESSION_COOKIE}=${session}` } }, (up) => {
      let text = ''
      up.on('data', (c) => { text += c })
      up.on('end', () => {
        try {
          done((JSON.parse(text) as { user: { id: string; name: string | null } | null }).user)
        } catch {
          done(null)
        }
      })
    })
    r.on('error', () => done(null))
    r.end()
  })
}

const bearer = (req: IncomingMessage) => {
  const value = req.headers.authorization ?? ''
  return value.startsWith('Bearer ') ? value.slice(7) : null
}

const log = (event: string, detail: Record<string, unknown> = {}) => {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...detail })
  console.log(line)
  appendFileSync(reportFile, line + '\n')
}

const httpServer = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', origin)
  const path = url.pathname
  try {
    if (path.startsWith('/app-login/') || path.startsWith('/proto/')) {
      cors(req, res)
      if (req.method === 'OPTIONS') {
        res.writeHead(204)
        res.end()
        return
      }
    }

    // 1. 앱이 시스템 브라우저로 여는 주소. 앱이 만든 challenge와 state를 받아 두고 서버 로그인으로 보낸다.
    if (path === '/app-login/start' && req.method === 'GET') {
      const challenge = url.searchParams.get('challenge') ?? ''
      const state = url.searchParams.get('state') ?? ''
      if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) {
        html(res, 400, '잘못된 요청', '<p>로그인 요청이 잘못되었습니다.</p>')
        return
      }
      const id = newToken()
      const binding = newToken()
      attempts.set(id, { challenge, state, binding: challengeOf(binding), expiresAt: Date.now() + ATTEMPT_TTL_MS })
      log('login.start')
      res.writeHead(303, {
        location: `/auth/login?returnTo=${encodeURIComponent(`/app-login/finish?attempt=${id}`)}`,
        'set-cookie': `${ATTEMPT_COOKIE}=${binding}; Path=/app-login/; HttpOnly; SameSite=Lax; Max-Age=${ATTEMPT_TTL_MS / 1000}`,
      })
      res.end()
      return
    }

    // 2. 서버 로그인이 끝나 돌아온 곳. 브라우저의 세션을 한 번 쓰는 코드로 바꿔 앱 딥링크로 넘긴다. 토큰은 주소에 싣지 않는다.
    if (path === '/app-login/finish' && req.method === 'GET') {
      const id = url.searchParams.get('attempt') ?? ''
      const attempt = attempts.get(id)
      attempts.delete(id)
      const session = cookieOf(req, SESSION_COOKIE)
      const binding = cookieOf(req, ATTEMPT_COOKIE)
      // 시작한 브라우저가 아니면(공격자가 start를 부르고 finish 주소만 남에게 열게 한 경우) 코드를 내주지 않는다.
      const sameBrowser = !!attempt && !!binding && challengeOf(binding) === attempt.binding
      if (!attempt || !sameBrowser || attempt.expiresAt <= Date.now() || !session || !(await sessionUser(session))) {
        log('login.finish.rejected')
        html(res, 400, '로그인하지 못했습니다', '<p>로그인하지 못했습니다. 앱에서 다시 시도해 주세요.</p>')
        return
      }
      const code = newToken()
      codes.set(code, { challenge: attempt.challenge, session, expiresAt: Date.now() + CODE_TTL_MS })
      const link = `${scheme}://auth/callback?code=${code}&state=${encodeURIComponent(attempt.state)}`
      log('login.finish', { scheme })
      res.setHeader('set-cookie', `${ATTEMPT_COOKIE}=; Path=/app-login/; HttpOnly; SameSite=Lax; Max-Age=0`)
      // 자동으로 앱으로 넘어가지 않는 브라우저(사용자 동작이 필요한 경우)를 위해 단추를 함께 둔다.
      html(res, 200, '앱으로 돌아가기', `<h1>로그인했습니다</h1><p><a class="button" id="back" href="${link}">앱으로 돌아가기</a></p>
<script>location.replace(${JSON.stringify(link)})</script>`)
      return
    }

    // 3. 앱이 코드와 검증값을 앱 세션 토큰으로 바꾼다. 코드는 한 번만, 짧게, 앱이 만든 값에 묶여 있다.
    if (path === '/app-login/token' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req)) as { code?: string; verifier?: string }
      const entry = codes.get(body.code ?? '')
      codes.delete(body.code ?? '')
      if (!entry || entry.expiresAt <= Date.now() || typeof body.verifier !== 'string' || challengeOf(body.verifier) !== entry.challenge) {
        log('login.token.rejected')
        json(res, 400, { error: 'BAD_CODE' })
        return
      }
      log('login.token')
      json(res, 200, { token: entry.session })
      return
    }

    // 4. 앱 세션 토큰(Authorization)으로 서버에 묻는다. 서버는 아직 Authorization을 받지 않으므로 다리가 쿠키로 바꾼다.
    if (path === '/app-login/session' && req.method === 'GET') {
      const token = bearer(req)
      const user = token ? await sessionUser(token) : null
      log('login.session', { signedIn: user !== null })
      json(res, 200, { user })
      return
    }
    if (path === '/app-login/logout' && req.method === 'POST') {
      const token = bearer(req)
      if (!token) {
        json(res, 401, { error: 'NO_TOKEN' })
        return
      }
      log('login.logout')
      proxy(req, res, { path: '/auth/logout', method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${token}`, origin } })
      return
    }

    // 시제품이 보내는 측정값과 상태. 시뮬레이터 밖(이 Mac)에서 읽으려고 받는다.
    if (path === '/proto/report' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req, 256 * 1024)) as Record<string, unknown>
      log('report', body)
      json(res, 200, { ok: true })
      return
    }

    if (path.startsWith('/auth/') || path.startsWith('/api/')) {
      proxy(req, res)
      return
    }
    json(res, 404, { error: 'NOT_FOUND' })
  } catch (error) {
    log('bridge.error', { message: (error as Error).message })
    if (!res.headersSent) json(res, 500, { error: 'BRIDGE_ERROR' })
  }
})

httpServer.listen(bridgePort, '127.0.0.1', () => log('bridge.listen', { origin, serverPort }))
