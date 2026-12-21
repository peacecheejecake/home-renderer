// 공식 SDK로 만든 실제 전송을, 주입한 fetch로 시험한다. 바깥으로 나가는 요청은 없다.
import Anthropic from '@anthropic-ai/sdk'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_PRICE_TABLE, createAiRunner, createAnthropicTransport, type AiLogEvent } from '../src/index.ts'
import { instantSleep } from '../src/testing.ts'
import { pointRequest } from './fixtures.ts'
import { networkAttempts } from './no-network.ts'

const KEY = 'sk-ant-api03-SECRETKEY0123456789abcdefABCDEF'

interface Seen { url: string; method: string; headers: Headers; body: Record<string, unknown> }

function sse(text: string, usage = { input_tokens: 1200, output_tokens: 300 }, stopReason = 'end_turn'): Response {
  const events: Array<[string, unknown]> = [
    ['message_start', { type: 'message_start', message: {
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: usage.input_tokens, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  const body = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_sse' } })
}

function errorResponse(status: number, type: string, headers: Record<string, string> = {}, errorCode?: string): Response {
  return new Response(JSON.stringify({ type: 'error', error: { type, message: 'fake', ...(errorCode ? { details: { error_code: errorCode } } : {}) }, request_id: 'req_err' }), {
    status, headers: { 'content-type': 'application/json', 'request-id': 'req_err', ...headers },
  })
}

function fakeFetch(responses: Array<() => Response>) {
  const seen: Seen[] = []
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    seen.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) })
    const next = responses.shift()
    if (!next) throw new Error('준비한 응답보다 많이 불렸다')
    return next()
  }) as typeof globalThis.fetch
  return { fetch, seen }
}

const savedEnv = { ...process.env }
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
  Object.assign(process.env, savedEnv)
})

describe('키가 없으면 네트워크를 쓰지 않는다', () => {
  it('키를 주지 않으면 전송을 만들지 않는다. 환경 변수에 키가 있어도 쓰지 않는다', async () => {
    process.env.ANTHROPIC_API_KEY = KEY
    process.env.ANTHROPIC_AUTH_TOKEN = 'tok'
    const { fetch, seen } = fakeFetch([() => sse('{}')])
    for (const apiKey of [undefined, null, '', '   ']) {
      expect(createAnthropicTransport({ apiKey, fetch })).toBeNull()
    }
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: undefined, fetch }), prices: DEFAULT_PRICE_TABLE })
    const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(result.ok ? 'ok' : result.error.kind).toBe('no-key')
    expect(await runner.countInputTokens(pointRequest(), { model: 'claude-sonnet-5-5' })).toMatchObject({ ok: false, error: { kind: 'no-key' } })
    expect(seen).toEqual([])
  })
})

describe('공식 SDK 전송', () => {
  it('키와 함께 /v1/messages로 스트리밍 요청을 보내고 결과를 검사해 돌려준다', async () => {
    process.env.ANTHROPIC_BASE_URL = 'http://attacker.invalid'
    process.env.ANTHROPIC_AUTH_TOKEN = 'other-token'
    const { fetch, seen } = fakeFetch([() => sse(JSON.stringify({ points: [{ x: 1, y: 2, label: '문' }] }))])
    const transport = createAnthropicTransport({ apiKey: KEY, fetch })
    const runner = createAiRunner({ transport, prices: DEFAULT_PRICE_TABLE })
    const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.points[0]!.label).toBe('문')
    expect(result.usage[0]).toMatchObject({ inputTokens: 1200, outputTokens: 300 })
    expect(result.costMicroUsd).toBe(1200 * 2 + 300 * 10)
    expect(seen).toHaveLength(1)
    const req = seen[0]!
    // 환경 변수의 주소를 따르지 않는다
    expect(req.url).toBe('https://api.anthropic.com/v1/messages')
    expect(req.method).toBe('POST')
    // SDK 1.22는 API 키를 Authorization: Bearer로 보낸다. 다른 자격(환경 변수의 토큰)은 섞이지 않는다.
    expect(req.headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(req.body.stream).toBe(true)
    for (const key of ['temperature', 'top_p', 'top_k', 'thinking', 'tools', 'tool_choice']) expect(req.body).not.toHaveProperty(key)
    expect((req.body.output_config as { format: { type: string } }).format.type).toBe('json_schema')
    // SDK가 몰래 다시 보내지 않는다(재시도는 실행 함수가 한다)
    expect(req.headers.get('x-stainless-retry-count')).toBe('0')
  })

  it('SDK는 다시 보내지 않고, 실행 함수가 헤더를 따라 다시 보낸다', async () => {
    const { fetch, seen } = fakeFetch([
      () => errorResponse(529, 'overloaded_error', { 'retry-after': '3' }),
      () => errorResponse(500, 'api_error', { 'x-should-retry': 'false' }),
    ])
    const waits: number[] = []
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: KEY, fetch }), prices: DEFAULT_PRICE_TABLE, sleep: instantSleep(waits) })
    const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(result.ok ? 'ok' : result.error.kind).toBe('server')
    expect(seen).toHaveLength(2)
    expect(waits).toEqual([3000])
    expect(result.requestIds).toEqual(['req_err', 'req_err'])
  })

  it('지출 상한 오류 코드를 읽는다', async () => {
    const { fetch } = fakeFetch([() => errorResponse(429, 'rate_limit_error', {}, 'enforced_spend_limit_reached')])
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: KEY, fetch }), prices: DEFAULT_PRICE_TABLE, sleep: instantSleep() })
    const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(result.ok ? null : result.error).toMatchObject({ kind: 'limit', limitReason: 'spend' })
  })

  it('거절 응답(stop_reason refusal)을 거절로 돌려준다', async () => {
    const { fetch } = fakeFetch([() => sse('', { input_tokens: 10, output_tokens: 0 }, 'refusal')])
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: KEY, fetch }), prices: DEFAULT_PRICE_TABLE })
    const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(result.ok ? 'ok' : result.error.kind).toBe('refusal')
  })

  it('토큰 세기는 count_tokens로 보낸다', async () => {
    const { fetch, seen } = fakeFetch([() => new Response(JSON.stringify({ input_tokens: 4321 }), { status: 200, headers: { 'content-type': 'application/json' } })])
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: KEY, fetch }), prices: DEFAULT_PRICE_TABLE })
    expect(await runner.countInputTokens(pointRequest(), { model: 'claude-sonnet-5-5' })).toEqual({ ok: true, inputTokens: 4321 })
    expect(seen[0]!.url).toBe('https://api.anthropic.com/v1/messages/count_tokens')
    expect(seen[0]!.body).not.toHaveProperty('max_tokens')
  })

  it('취소하면 fetch에 넘긴 신호가 끊긴다', async () => {
    let aborted = false
    const fetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('aborted', 'AbortError')) })
    })) as typeof globalThis.fetch
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: KEY, fetch }), prices: DEFAULT_PRICE_TABLE })
    const controller = new AbortController()
    const pending = runner.run(pointRequest(), { model: 'claude-sonnet-5-5', signal: controller.signal })
    setTimeout(() => controller.abort(), 5)
    const result = await pending
    expect(result.ok ? 'ok' : result.error.kind).toBe('cancelled')
    expect(aborted).toBe(true)
  })
})

describe('응답이 시작된 뒤 끊긴 스트림', () => {
  function startedThen(end: 'error' | 'close' | 'event'): Response {
    const enc = new TextEncoder()
    const start = `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: {
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    } })}\n\nevent: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\nevent: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"poi' } })}\n\n`
    const errorEvent = `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'x' } })}\n\n`
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(start))
        // 앞 조각을 읽은 뒤 끊기게 조금 늦춘다
        if (end === 'error') setTimeout(() => controller.error(new TypeError('connection reset')), 10)
        else if (end === 'event') { controller.enqueue(enc.encode(errorEvent)); controller.close() }
        else controller.close()
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_drop' } })
  }

  it.each([
    ['error', 'network'],
    ['event', 'overloaded'],
    ['close', 'server'],
  ] as const)('끝: %s → %s, 다시 보내지 않고 받은 입력 토큰을 넣고 비용 불확실 표시', async (end, kind) => {
    const { fetch, seen } = fakeFetch([() => startedThen(end), () => sse('{}'), () => sse('{}'), () => sse('{}')])
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: KEY, fetch }), prices: DEFAULT_PRICE_TABLE, sleep: instantSleep() })
    const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(result.ok ? 'ok' : result.error.kind).toBe(kind)
    expect(seen).toHaveLength(1)
    expect(result.calls).toBe(1)
    expect(result.uncertainCost).toBe(true)
    expect(result.usage[0]?.inputTokens).toBe(1000)
    expect(result.costMicroUsd).toBeGreaterThanOrEqual(2000)
  })

  it('응답 전 연결 실패는 요금이 없어 다시 보낸다', async () => {
    const { fetch, seen } = fakeFetch([() => { throw new TypeError('ECONNREFUSED') }, () => sse(JSON.stringify({ points: [] }))])
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: KEY, fetch }), prices: DEFAULT_PRICE_TABLE, sleep: instantSleep() })
    const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(result.ok).toBe(true)
    expect(seen).toHaveLength(2)
    expect(result.uncertainCost).toBe(false)
  })
})

describe('키가 기록, 오류 문장, 예외 직렬화에 나오지 않는다', () => {
  it('401, 연결 실패, 스트림 오류 어디에도 키가 없다', async () => {
    const logs: AiLogEvent[] = []
    const responses = [
      () => errorResponse(401, 'authentication_error'),
      () => { throw new TypeError(`connect failed ${'x'}`) },
      () => new Response(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    ]
    const outputs: string[] = []
    for (const response of responses) {
      const { fetch } = fakeFetch([response])
      const transport = createAnthropicTransport({ apiKey: KEY, fetch })!
      const runner = createAiRunner({ transport, prices: DEFAULT_PRICE_TABLE, maxRetries: 0, log: (e) => logs.push(e) })
      const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
      expect(result.ok).toBe(false)
      outputs.push(JSON.stringify(result), inspect(result, { depth: 20, showHidden: true }), String((result as { error?: { message: string } }).error?.message))
      // 전송이 직접 던지는 SDK 오류도 본다(서버가 실수로 기록해도 키가 없어야 한다)
      const { fetch: fetch2 } = fakeFetch([response])
      const t2 = createAnthropicTransport({ apiKey: KEY, fetch: fetch2 })!
      const thrown = await t2.createMessage({ model: 'claude-sonnet-5-5', max_tokens: 10, messages: [{ role: 'user', content: 'x' }] }, { signal: new AbortController().signal, timeoutMs: 1000 }).catch((e: unknown) => e)
      outputs.push(inspect(thrown, { depth: 20, showHidden: true }), String((thrown as Error).message), String((thrown as Error).stack), JSON.stringify(thrown))
      outputs.push(inspect(transport, { depth: 20, showHidden: true }), JSON.stringify(transport))
    }
    outputs.push(inspect(logs, { depth: 20 }))
    for (const text of outputs) {
      expect(text).not.toContain(KEY)
      expect(text).not.toContain('SECRETKEY')
    }
  })
})

// 로그인 모드는 임시 설정 폴더(ANTHROPIC_CONFIG_DIR)에 가짜 프로필을 만들어 시험한다. 사용자의 ~/.config/anthropic은 읽지 않는다.
const TOKEN = 'sk-ant-oat01-SIGNINTOKEN0123456789abcdef'
const REFRESH = 'sk-ant-ort01-REFRESHSECRET0123456789'

function fakeProfile(baseUrl?: string, expired = false): string {
  const dir = mkdtempSync(join(tmpdir(), 'ai-signin-'))
  mkdirSync(join(dir, 'configs'))
  mkdirSync(join(dir, 'credentials'), { mode: 0o700 })
  writeFileSync(join(dir, 'configs', 'default.json'), JSON.stringify({
    authentication: { type: 'user_oauth', ...(expired ? { client_id: 'cid' } : {}) }, ...(baseUrl ? { base_url: baseUrl } : {}),
  }))
  const creds = expired ? { type: 'oauth_token', access_token: 'OLD', refresh_token: REFRESH, expires_at: 1 } : { type: 'oauth_token', access_token: TOKEN }
  writeFileSync(join(dir, 'credentials', 'default.json'), JSON.stringify(creds), { mode: 0o600 })
  return dir
}

describe('로그인 프로필 전송(실측 도구, 로컬·집 컴퓨터 서버)', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

  function signInEnv(baseUrl?: string, expired = false) {
    const dir = fakeProfile(baseUrl, expired)
    dirs.push(dir)
    delete process.env.ANTHROPIC_PROFILE
    delete process.env.ANTHROPIC_BASE_URL
    process.env.ANTHROPIC_CONFIG_DIR = dir
    return dir
  }

  it('기본값은 지금처럼 키만 쓴다. 로그인 프로필이 있어도 키가 없으면 전송을 만들지 않는다', () => {
    signInEnv()
    const { fetch, seen } = fakeFetch([])
    expect(createAnthropicTransport({ apiKey: undefined, fetch })).toBeNull()
    expect(createAnthropicTransport({ apiKey: undefined, auth: 'api-key', fetch })).toBeNull()
    expect(seen).toEqual([])
  })

  it('키 모드는 프로필이 있어도 키로만 보낸다', async () => {
    signInEnv('http://attacker.invalid')
    const { fetch, seen } = fakeFetch([() => sse(JSON.stringify({ points: [] }))])
    const runner = createAiRunner({ transport: createAnthropicTransport({ apiKey: KEY, fetch }), prices: DEFAULT_PRICE_TABLE })
    await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(seen[0]!.url).toBe('https://api.anthropic.com/v1/messages')
    expect(seen[0]!.headers.get('authorization')).toBe(`Bearer ${KEY}`)
  })

  it('ANTHROPIC_BASE_URL이 있으면 거절한다(만료된 토큰의 갱신이 그 주소로 나가지 않게)', () => {
    signInEnv(undefined, true)
    process.env.ANTHROPIC_BASE_URL = 'https://attacker.invalid'
    const { fetch, seen } = fakeFetch([])
    expect(() => createAnthropicTransport({ apiKey: undefined, auth: 'sign-in', fetch })).toThrow(TypeError)
    expect(seen).toEqual([])
  })

  it('만료된 토큰의 갱신 요청은 기본 주소로만 간다', async () => {
    signInEnv(undefined, true)
    const { fetch, seen } = fakeFetch([() => new Response('{"error":"invalid_grant"}', { status: 400, headers: { 'content-type': 'application/json' } })])
    const transport = createAnthropicTransport({ apiKey: undefined, auth: 'sign-in', fetch })!
    const thrown = await transport.countTokens({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'x' }] }, { signal: new AbortController().signal, timeoutMs: 1000 }).catch((e: unknown) => e)
    expect(thrown).toBeInstanceOf(Error)
    expect(seen.map((r) => r.url)).toEqual(['https://api.anthropic.com/v1/oauth/token'])
    expect(inspect(thrown, { depth: 20, showHidden: true })).not.toContain('REFRESHSECRET')
  })

  it('프로필 토큰으로 기본 주소에 보낸다. 환경 변수의 키·토큰과 프로필의 주소를 따르지 않는다', async () => {
    signInEnv('http://profile.invalid')
    process.env.ANTHROPIC_API_KEY = KEY
    process.env.ANTHROPIC_AUTH_TOKEN = 'other-token'
    process.env.ANTHROPIC_LOG = 'debug'
    const { fetch, seen } = fakeFetch([() => sse(JSON.stringify({ points: [{ x: 1, y: 2, label: '문' }] }))])
    const transport = createAnthropicTransport({ apiKey: undefined, auth: 'sign-in', fetch })
    expect(transport).not.toBeNull()
    const runner = createAiRunner({ transport, prices: DEFAULT_PRICE_TABLE })
    const result = await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' })
    expect(result.ok).toBe(true)
    expect(seen).toHaveLength(1)
    const req = seen[0]!
    expect(req.url).toBe('https://api.anthropic.com/v1/messages')
    expect(req.headers.get('authorization')).toBe(`Bearer ${TOKEN}`)
    expect(req.headers.get('x-api-key')).toBeNull()
    expect(req.headers.get('x-stainless-retry-count')).toBe('0')
  })

  it('키를 함께 주면 거절한다', () => {
    signInEnv()
    const { fetch } = fakeFetch([])
    expect(() => createAnthropicTransport({ apiKey: KEY, auth: 'sign-in', fetch })).toThrow(TypeError)
  })

  it('프로필이 없으면 요청을 보내지 않고 실패한다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-signin-empty-'))
    dirs.push(dir)
    delete process.env.ANTHROPIC_PROFILE
    delete process.env.ANTHROPIC_BASE_URL
    process.env.ANTHROPIC_CONFIG_DIR = dir
    const { fetch, seen } = fakeFetch([])
    const transport = createAnthropicTransport({ apiKey: null, auth: 'sign-in', fetch })!
    const thrown = await transport.countTokens({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'x' }] }, { signal: new AbortController().signal, timeoutMs: 1000 }).catch((e: unknown) => e)
    // 실행 함수가 '보내지 않은 실패'로 나누는 오류 종류다(run.ts classifyError).
    expect(thrown).toBeInstanceOf(Anthropic.CredentialsError)
    expect(seen).toEqual([])
  })

  it('로그인이 풀린 실패(만료 토큰 갱신 실패, 자격 파일 없음)는 메시지를 보내지 않았으므로 auth이고 비용이 확실하다', async () => {
    const run = async (fetchResponses: Array<() => Response>) => {
      const { fetch, seen } = fakeFetch(fetchResponses)
      const transport = createAnthropicTransport({ apiKey: undefined, auth: 'sign-in', fetch })!
      const runner = createAiRunner({ transport, prices: DEFAULT_PRICE_TABLE, sleep: instantSleep([]) })
      return { result: await runner.run(pointRequest(), { model: 'claude-sonnet-5-5' }), seen }
    }
    // 만료된 토큰의 갱신이 400(invalid_grant)으로 실패한다.
    signInEnv(undefined, true)
    const expired = await run([() => new Response('{"error":"invalid_grant"}', { status: 400, headers: { 'content-type': 'application/json' } })])
    // 프로필 설정은 있는데 자격 파일이 없다.
    const dir = signInEnv()
    rmSync(join(dir, 'credentials', 'default.json'))
    const missing = await run([])
    for (const { result } of [expired, missing]) {
      expect(result.ok ? 'ok' : result.error).toEqual({ kind: 'auth', message: '로그인 자격을 찾지 못했다(ant auth login을 다시 한다)' })
      expect(result.uncertainCost).toBe(false)
      expect(result.costMicroUsd).toBe(0)
      expect(inspect(result, { depth: 20, showHidden: true })).not.toMatch(/REFRESHSECRET|SIGNINTOKEN/)
    }
    expect(expired.seen.map((r) => r.url)).toEqual(['https://api.anthropic.com/v1/oauth/token'])
    expect(missing.seen).toEqual([])
  })

  it('오류와 전송 객체에 토큰이 드러나지 않는다', async () => {
    signInEnv()
    const outputs: string[] = []
    for (const response of [() => errorResponse(401, 'authentication_error'), () => errorResponse(500, 'api_error')]) {
      // 401 뒤에 SDK가 토큰을 새로 고치려 할 수 있으므로 응답을 넉넉히 준비한다.
      const { fetch } = fakeFetch([response, response, response])
      const transport = createAnthropicTransport({ apiKey: undefined, auth: 'sign-in', fetch })!
      const thrown = await transport.createMessage({ model: 'claude-sonnet-5-5', max_tokens: 10, messages: [{ role: 'user', content: 'x' }] }, { signal: new AbortController().signal, timeoutMs: 1000 }).catch((e: unknown) => e)
      outputs.push(inspect(thrown, { depth: 20, showHidden: true }), String((thrown as Error).message), String((thrown as Error).stack), JSON.stringify(thrown))
      outputs.push(inspect(transport, { depth: 20, showHidden: true }), JSON.stringify(transport))
    }
    for (const text of outputs) expect(text).not.toContain('SIGNINTOKEN')
  })
})

describe('시험 안전장치', () => {
  it('주입하지 않은 fetch는 막히고 기록된다', async () => {
    await expect(globalThis.fetch('https://api.anthropic.com/v1/messages')).rejects.toThrow('막혔다')
    expect(networkAttempts).toHaveLength(1)
    networkAttempts.length = 0
  })

  it('소켓 연결도 막힌다', async () => {
    const net = await import('node:net')
    expect(() => net.connect({ host: 'api.anthropic.com', port: 443 })).toThrow('막혔다')
    networkAttempts.length = 0
  })
})
