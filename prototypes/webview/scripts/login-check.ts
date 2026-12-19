/**
 * 다리(bridge/main.ts)의 앱 로그인 흐름을 브라우저 없이 확인한다. 다리가 떠 있어야 한다.
 * 1. 정상 흐름: start → 서버 가짜 로그인 → finish → 코드 → 토큰 → 세션
 * 2. 공격자가 시작한 흐름: 공격자가 start를 부르고 finish 주소만 로그인한 피해자 브라우저에서 열게 하면 막혀야 한다
 * 3. 코드 다시 쓰기, 틀린 검증값은 막혀야 한다
 * 사용: node scripts/login-check.ts
 */
import { createHash, randomBytes } from 'node:crypto'

const B = process.env.BRIDGE_ORIGIN ?? 'http://localhost:5337'
const b64 = (b: Buffer) => b.toString('base64url')

/** 쿠키를 들고 다니는 아주 작은 브라우저 흉내. 넘겨주기(3xx)는 따라가지 않고 돌려준다. */
function jar() {
  const cookies = new Map<string, string>()
  return async (url: string, init: RequestInit = {}) => {
    const res = await fetch(new URL(url, B), {
      ...init, redirect: 'manual',
      headers: { ...init.headers as Record<string, string>, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
    })
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const [k, ...v] = pair!.split('=')
      if (/max-age=0/i.test(line)) cookies.delete(k!)
      else cookies.set(k!, v.join('='))
    }
    return res
  }
}

const results: [string, boolean][] = []
const expect = (name: string, ok: boolean) => results.push([name, ok])

const verifier = b64(randomBytes(32))
const challenge = b64(createHash('sha256').update(verifier).digest())
const state = b64(randomBytes(16))

/** 피해자(또는 정상 사용자)의 브라우저로 처음부터 로그인해 finish 응답까지 간다 */
async function login(browser: ReturnType<typeof jar>, sub: string) {
  let res = await browser(`/app-login/start?challenge=${challenge}&state=${state}`)
  res = await browser(res.headers.get('location')!) // /auth/login
  const authorize = new URL(res.headers.get('location')!)
  const form = new URLSearchParams({
    state: authorize.searchParams.get('state')!, nonce: authorize.searchParams.get('nonce')!,
    code_challenge: authorize.searchParams.get('code_challenge')!, redirect_uri: authorize.searchParams.get('redirect_uri')!,
    sub, name: sub,
  })
  res = await browser('/auth/fake/authorize', { method: 'POST', body: form, headers: { origin: B, 'content-type': 'application/x-www-form-urlencoded' } })
  res = await browser(res.headers.get('location')!) // /auth/callback
  return browser(res.headers.get('location')!) // /app-login/finish
}

const codeOf = async (res: Response) => (await res.text()).match(/code=([A-Za-z0-9_-]+)/)?.[1] ?? null
const token = (code: string, v: string) => fetch(`${B}/app-login/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, verifier: v }) })

const victim = jar()
const finish = await login(victim, 'victim')
const code = await codeOf(finish)
expect('정상 흐름에서 코드를 받는다', finish.status === 200 && code !== null)
const wrong = await token(code!, b64(randomBytes(32)))
expect('틀린 검증값은 막힌다', wrong.status === 400)
const again = await token(code!, verifier)
expect('틀린 검증값으로 한 번 쓴 코드는 다시 쓸 수 없다', again.status === 400)

const victim2 = jar()
const code2 = await codeOf(await login(victim2, 'victim'))
const ok = await token(code2!, verifier)
const { token: t } = await ok.json() as { token: string }
const session = await (await fetch(`${B}/app-login/session`, { headers: { authorization: `Bearer ${t}` } })).json() as { user: { name: string } | null }
expect('코드와 검증값으로 앱 세션을 얻는다', ok.status === 200 && session.user?.name === 'victim')
expect('같은 코드는 한 번만 쓴다', (await token(code2!, verifier)).status === 400)

// 공격자가 자기 검증값으로 시작하고, 로그인해 있는 피해자 브라우저에 finish 주소를 열게 한다.
const attacker = jar()
const started = await attacker(`/app-login/start?challenge=${challenge}&state=${state}`)
const attempt = new URL(decodeURIComponent(new URL(started.headers.get('location')!, B).searchParams.get('returnTo')!), B).searchParams.get('attempt')!
const stolen = await victim(`/app-login/finish?attempt=${attempt}`)
expect('공격자가 시작한 흐름은 피해자 브라우저에서 끝나지 않는다', stolen.status === 400 && (await codeOf(stolen)) === null)

for (const [name, pass] of results) console.log(`${pass ? '통과' : '실패'} ${name}`)
process.exit(results.every(([, pass]) => pass) ? 0 : 1)
