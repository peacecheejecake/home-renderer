// 실측 CLI의 자격 고르기를 확인한다. 실제 요청은 없다(가짜 fetch만 쓰고, 전역 fetch를 막는다).
// 로그인 모드는 임시 설정 폴더(ANTHROPIC_CONFIG_DIR)의 가짜 프로필로 시험한다. 사용자의 ~/.config/anthropic은 읽지 않는다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, afterEach, before, describe, test } from 'node:test'
import { BOTH_CREDENTIALS_MESSAGE, NO_CREDENTIAL_MESSAGE, SIGN_IN_BASE_URL_MESSAGE, transportFor } from '../src/cli.ts'

const KEY = 'sk-ant-api03-CLIKEY-test-only'
const TOKEN = 'sk-ant-oat01-CLITOKEN-test-only'
const realFetch = globalThis.fetch
const savedEnv = { ...process.env }
const dirs: string[] = []

before(() => {
  globalThis.fetch = (() => { throw new Error('시험 중 외부 요청') }) as typeof fetch
})
after(() => { globalThis.fetch = realFetch })
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
  Object.assign(process.env, savedEnv)
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function fakeProfileDir(withProfile: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'm4-1-signin-'))
  dirs.push(dir)
  if (withProfile) {
    mkdirSync(join(dir, 'configs'))
    mkdirSync(join(dir, 'credentials'), { mode: 0o700 })
    writeFileSync(join(dir, 'configs', 'default.json'), JSON.stringify({ authentication: { type: 'user_oauth' }, base_url: 'http://profile.invalid' }))
    writeFileSync(join(dir, 'credentials', 'default.json'), JSON.stringify({ type: 'oauth_token', access_token: TOKEN }), { mode: 0o600 })
  }
  return dir
}

function fakeFetch() {
  const seen: Array<{ url: string; authorization: string | null }> = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    seen.push({ url, authorization: new Headers(init?.headers).get('authorization') })
    return new Response(JSON.stringify({ input_tokens: 7 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof globalThis.fetch
  return { fetch, seen }
}

const count = { model: 'claude-sonnet-5-5', messages: [{ role: 'user' as const, content: 'x' }] }
const callOptions = () => ({ signal: new AbortController().signal, timeoutMs: 1000 })

describe('run의 자격 고르기', () => {
  test('키도 --sign-in도 없으면 두 방법을 적어 실패한다', () => {
    assert.throws(() => transportFor(['--approved', 'p.json'], {}), (e: Error) => e.message === NO_CREDENTIAL_MESSAGE)
    assert.match(NO_CREDENTIAL_MESSAGE, /ANTHROPIC_API_KEY/)
    assert.match(NO_CREDENTIAL_MESSAGE, /ant auth login/)
    assert.match(NO_CREDENTIAL_MESSAGE, /--sign-in/)
  })

  test('키만 있으면 지금처럼 키로 기본 주소에 보낸다', async () => {
    process.env.ANTHROPIC_BASE_URL = 'http://attacker.invalid'
    const { fetch, seen } = fakeFetch()
    const { transport, auth } = transportFor(['--approved', 'p.json'], { ANTHROPIC_API_KEY: KEY }, fetch)
    assert.equal(auth, 'api-key')
    assert.deepEqual(await transport.countTokens(count, callOptions()), { input_tokens: 7 })
    assert.deepEqual(seen, [{ url: 'https://api.anthropic.com/v1/messages/count_tokens', authorization: `Bearer ${KEY}` }])
  })

  test('--sign-in과 키가 함께 있으면 요청 없이 거절하고, 메시지에 키 값을 넣지 않는다', () => {
    process.env.ANTHROPIC_CONFIG_DIR = fakeProfileDir(true)
    const { fetch, seen } = fakeFetch()
    assert.throws(() => transportFor(['--sign-in'], { ANTHROPIC_API_KEY: KEY }, fetch), (e: Error) => e.message === BOTH_CREDENTIALS_MESSAGE && !e.message.includes(KEY))
    assert.deepEqual(seen, [])
  })

  test('--sign-in인데 ANTHROPIC_BASE_URL이 있으면 요청 없이 거절한다', () => {
    process.env.ANTHROPIC_CONFIG_DIR = fakeProfileDir(true)
    const { fetch, seen } = fakeFetch()
    assert.throws(() => transportFor(['--sign-in'], { ANTHROPIC_BASE_URL: 'https://attacker.invalid' }, fetch), (e: Error) => e.message === SIGN_IN_BASE_URL_MESSAGE)
    assert.deepEqual(seen, [])
  })

  test('--sign-in이면 로그인 프로필 토큰으로 기본 주소에 보낸다. 환경 변수의 토큰과 프로필의 주소를 따르지 않는다', async () => {
    process.env.ANTHROPIC_CONFIG_DIR = fakeProfileDir(true)
    delete process.env.ANTHROPIC_PROFILE
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_BASE_URL
    process.env.ANTHROPIC_AUTH_TOKEN = 'other-token'
    const { fetch, seen } = fakeFetch()
    const { transport, auth } = transportFor(['run', '--approved', 'p.json', '--sign-in'], process.env, fetch)
    assert.equal(auth, 'sign-in')
    await transport.countTokens(count, callOptions())
    assert.deepEqual(seen, [{ url: 'https://api.anthropic.com/v1/messages/count_tokens', authorization: `Bearer ${TOKEN}` }])
  })

  test('--sign-in인데 프로필이 없으면 요청 없이 실패한다', async () => {
    process.env.ANTHROPIC_CONFIG_DIR = fakeProfileDir(false)
    delete process.env.ANTHROPIC_PROFILE
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_BASE_URL
    const { fetch, seen } = fakeFetch()
    const { transport } = transportFor(['--sign-in'], process.env, fetch)
    await assert.rejects(transport.countTokens(count, callOptions()))
    assert.deepEqual(seen, [])
  })

  test('명령으로 실행해도 자격이 없으면 계획 파일을 읽기 전에 두 방법을 적어 끝난다', () => {
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_CONFIG_DIR: fakeProfileDir(false) }
    const r = spawnSync(process.execPath, [cli, 'run', '--approved', join(tmpdir(), 'no-such-plan.json')], { env, encoding: 'utf8' })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /ANTHROPIC_API_KEY/)
    assert.match(r.stderr, /ant auth login/)
    assert.match(r.stderr, /--sign-in/)
  })

  test('명령으로 실행해도 키와 --sign-in이 함께 있으면 종료 코드 1로 끝나고 키 값을 출력하지 않는다', () => {
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_CONFIG_DIR: fakeProfileDir(true), ANTHROPIC_API_KEY: KEY }
    const r = spawnSync(process.execPath, [cli, 'run', '--approved', join(tmpdir(), 'no-such-plan.json'), '--sign-in'], { env, encoding: 'utf8' })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /둘 중 하나만/)
    assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY))
  })
})
