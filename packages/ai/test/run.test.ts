import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import Anthropic from '@anthropic-ai/sdk'
import { DEFAULT_PRICE_TABLE, ResponseInterruptedError, createAiRunner, maxCallCostMicroUsd, type AiLogEvent, type AiRunnerOptions } from '../src/index.ts'
import { createFakeTransport, fakeApiError, fakeMessage, instantSleep, type FakeStep } from '../src/testing.ts'
import { jpegBytes, pngBytes, pointRequest } from './fixtures.ts'

const MODEL = 'claude-sonnet-5-5'
const good = { points: [{ x: 10, y: 20, label: '문' }] }

function setup(steps: FakeStep[], options: Partial<AiRunnerOptions> = {}) {
  const transport = createFakeTransport(steps)
  const waits: number[] = []
  const logs: AiLogEvent[] = []
  const runner = createAiRunner({
    transport, prices: DEFAULT_PRICE_TABLE, sleep: instantSleep(waits), random: () => 0, log: (e) => logs.push(e), ...options,
  })
  return { transport, runner, waits, logs }
}

describe('실행: 성공과 요청 모양', () => {
  it('검사를 통과한 값과 사용량, 비용을 돌려준다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: good, usage: { input_tokens: 1000, output_tokens: 200 }, requestId: 'req_1' })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toEqual(good)
    expect(result.calls).toBe(1)
    // 1000 × $2 + 200 × $10 (마이크로달러)
    expect(result.costMicroUsd).toBe(4000)
    expect(result.requestIds).toEqual(['req_1'])
    expect(result.uncertainCost).toBe(false)
    expect(transport.sent).toHaveLength(1)
  })

  it('구조화 출력으로 요청하고 샘플링 값, thinking, 도구, 미리 채우기를 보내지 않는다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: good })])
    await runner.run(pointRequest({ effort: 'medium' }), { model: MODEL })
    const p = transport.sent[0]! as unknown as Record<string, unknown>
    expect(p.model).toBe(MODEL)
    expect(p.max_tokens).toBe(4000)
    for (const key of ['temperature', 'top_p', 'top_k', 'thinking', 'tools', 'tool_choice', 'stream']) expect(p).not.toHaveProperty(key)
    const oc = p.output_config as { format: { type: string; schema: Record<string, unknown> }; effort: string }
    expect(oc.effort).toBe('medium')
    expect(oc.format.type).toBe('json_schema')
    expect(oc.format.schema.additionalProperties).toBe(false)
    const messages = p.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>
    expect(messages).toHaveLength(1)
    expect(messages[0]!.role).toBe('user')
    const image = messages[0]!.content[0]!
    expect(image.type).toBe('image')
    expect(image.transformations).toEqual({ oversized_image: 'error' })
    expect((image.source as { media_type: string }).media_type).toBe('image/png')
    expect(messages[0]!.content.at(-1)).toEqual({ type: 'text', text: '점을 찾아라' })
  })

  it('effort를 정하지 않으면 보내지 않는다(모델 기본값)', async () => {
    const { runner, transport } = setup([fakeMessage({ body: good })])
    await runner.run(pointRequest(), { model: MODEL })
    expect((transport.sent[0]!.output_config as Record<string, unknown>)).not.toHaveProperty('effort')
  })

  it('이미지가 여러 장이면 보낸 순서대로 이름을 붙인다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: good })])
    await runner.run(pointRequest({
      images: [{ mediaType: 'image/png', data: pngBytes(100, 100) }, { mediaType: 'image/jpeg', data: jpegBytes(200, 100) }],
    }), { model: MODEL })
    const content = (transport.sent[0]!.messages[0]!.content as unknown as Array<Record<string, unknown>>)
    expect(content.map((c) => (c.type === 'text' ? c.text : (c.source as { media_type: string }).media_type))).toEqual([
      'Image 1:', 'image/png', 'Image 2:', 'image/jpeg', '점을 찾아라',
    ])
  })

  it('범위 검사는 바이트에서 읽은 실제 이미지 크기를 받는다', async () => {
    const seen: unknown[] = []
    const { runner } = setup([fakeMessage({ body: good })])
    await runner.run(pointRequest({
      images: [{ mediaType: 'image/jpeg', data: jpegBytes(321, 123) }],
      check: (_v, ctx) => { seen.push(ctx.images); return [] },
    }), { model: MODEL })
    expect(seen).toEqual([[{ width: 321, height: 123 }]])
  })
})

describe('실행: 형식 불일치는 1회만 다시 요청한다', () => {
  it('스키마에 맞지 않으면 다시 요청하고, 두 번째가 맞으면 성공이다. 비용은 둘 다 들어간다', async () => {
    const { runner, transport } = setup([
      fakeMessage({ body: { points: [{ x: '10', y: 20, label: '문' }] }, usage: { input_tokens: 100, output_tokens: 10 } }),
      fakeMessage({ body: good, usage: { input_tokens: 100, output_tokens: 10 } }),
    ])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(true)
    expect(result.calls).toBe(2)
    expect(transport.sent).toHaveLength(2)
    expect(result.costMicroUsd).toBe(2 * (100 * 2 + 10 * 10))
  })

  it('두 번 다 맞지 않으면 형식 불일치 실패이고, 세 번째는 보내지 않는다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: { nope: 1 } }), fakeMessage({ body: { nope: 2 } }), fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.kind).toBe('format')
    expect(result.error.formatProblems?.length).toBeGreaterThan(0)
    expect(transport.sent).toHaveLength(2)
  })

  it('범위를 벗어난 좌표는 성공으로 돌려주지 않는다', async () => {
    const outside = { points: [{ x: 900, y: 20, label: '창' }] }
    const { runner } = setup([fakeMessage({ body: outside }), fakeMessage({ body: outside })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.kind).toBe('format')
    expect(result.error.formatProblems).toEqual(['창: 이미지 밖 (900, 20)'])
  })

  it('JSON이 아닌 응답, 범위 검사의 예외, end_turn이 아닌 끝도 형식 불일치다', async () => {
    for (const bad of [
      fakeMessage({ text: '{"points": [' }),
      fakeMessage({ body: good, stopReason: 'tool_use' }),
    ]) {
      const { runner } = setup([bad, bad])
      const result = await runner.run(pointRequest(), { model: MODEL })
      expect(result.ok ? 'ok' : result.error.kind).toBe('format')
    }
    const { runner } = setup([fakeMessage({ body: good }), fakeMessage({ body: good })])
    const result = await runner.run(pointRequest({ check: () => { throw new Error('x') } }), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('format')
  })

  it('zod의 세부 제약(최댓값)도 받은 뒤 검사한다', async () => {
    const schema = z.object({ n: z.number().int().max(5) })
    const { runner } = setup([fakeMessage({ body: { n: 9 } }), fakeMessage({ body: { n: 9 } })])
    const result = await runner.run({ ...pointRequest(), schema, check: undefined } as never, { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('format')
  })

  it('formatRetries를 0으로 하면 다시 요청하지 않는다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: {} })], { formatRetries: 0 })
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('format')
    expect(transport.sent).toHaveLength(1)
  })
})

describe('실행: 거절과 출력 한도', () => {
  it('stop_reason refusal은 거절이고, 다시 요청하지 않으며, 요금은 장부에 들어간다', async () => {
    const { runner, transport } = setup([fakeMessage({ stopReason: 'refusal', refusalCategory: 'cyber', usage: { input_tokens: 50, output_tokens: 0 } })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toMatchObject({ kind: 'refusal', refusalCategory: 'cyber' })
    expect(transport.sent).toHaveLength(1)
    expect(result.costMicroUsd).toBe(100)
  })

  it('max_tokens로 잘린 응답은 출력 한도 실패이고 다시 요청하지 않는다', async () => {
    const { runner, transport } = setup([fakeMessage({ text: '{"points":[', stopReason: 'max_tokens' })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('output-limit')
    expect(transport.sent).toHaveLength(1)
  })
})

describe('실행: 재시도는 정해진 오류에만, 최대 횟수 안에서', () => {
  it('429, 529, 500, 연결 오류는 다시 보내고 성공하면 성공이다', async () => {
    const { runner, transport, waits } = setup([
      fakeApiError(429), fakeApiError(529), new Anthropic.APIConnectionError({ message: 'x' }), fakeMessage({ body: good }),
    ])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(true)
    expect(transport.sent).toHaveLength(4)
    // 지수 간격 0.5, 1, 2초
    expect(waits).toEqual([500, 1000, 2000])
  })

  it('최대 3회 재시도 뒤에는 마지막 오류 종류로 실패한다', async () => {
    const { runner, transport } = setup([fakeApiError(529), fakeApiError(529), fakeApiError(529), fakeApiError(529), fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('overloaded')
    expect(transport.sent).toHaveLength(4)
    expect(result.costMicroUsd).toBe(0)
  })

  it('maxRetries를 바꿀 수 있다', async () => {
    const { runner, transport } = setup([fakeApiError(500), fakeApiError(500)], { maxRetries: 1 })
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('server')
    expect(transport.sent).toHaveLength(2)
  })

  it.each([
    [400, 'invalid-request'],
    [404, 'invalid-request'],
    [413, 'invalid-request'],
    [401, 'auth'],
    [403, 'auth'],
    [402, 'limit'],
  ])('%i은 다시 보내지 않는다(%s)', async (status, kind) => {
    const { runner, transport } = setup([fakeApiError(status), fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe(kind)
    expect(transport.sent).toHaveLength(1)
  })

  it('408, 409, 503도 다시 보낸다', async () => {
    const { runner, transport } = setup([fakeApiError(408), fakeApiError(409), fakeApiError(503), fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(true)
    expect(transport.sent).toHaveLength(4)
  })

  it('지출 상한 429와 400은 다시 보내지 않고 한도(spend)다', async () => {
    for (const status of [429, 400]) {
      const { runner, transport } = setup([fakeApiError(status, { errorCode: 'enforced_spend_limit_reached' }), fakeMessage({ body: good })])
      const result = await runner.run(pointRequest(), { model: MODEL })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error).toMatchObject({ kind: 'limit', limitReason: 'spend', errorCode: 'enforced_spend_limit_reached' })
      expect(transport.sent).toHaveLength(1)
    }
  })

  it('x-should-retry 헤더가 상태 코드보다 앞선다', async () => {
    const a = setup([fakeApiError(500, { headers: { 'x-should-retry': 'false' } }), fakeMessage({ body: good })])
    const ra = await a.runner.run(pointRequest(), { model: MODEL })
    expect(ra.ok ? 'ok' : ra.error.kind).toBe('server')
    expect(a.transport.sent).toHaveLength(1)
    const b = setup([fakeApiError(400, { headers: { 'x-should-retry': 'true' } }), fakeMessage({ body: good })])
    const rb = await b.runner.run(pointRequest(), { model: MODEL })
    expect(rb.ok).toBe(true)
    expect(b.transport.sent).toHaveLength(2)
  })

  it('retry-after(초, 밀리초)를 따른다', async () => {
    const { runner, waits } = setup([
      fakeApiError(429, { headers: { 'retry-after': '7' } }),
      fakeApiError(429, { headers: { 'retry-after-ms': '1234' } }),
      fakeMessage({ body: good }),
    ])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(true)
    expect(waits).toEqual([7000, 1234])
  })

  it('retry-after가 너무 길면 기다리지 않고 남은 시간을 알린다', async () => {
    const { runner, transport, waits } = setup([fakeApiError(429, { headers: { 'retry-after': '600' } }), fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toMatchObject({ kind: 'limit', limitReason: 'rate', retryAfterMs: 600_000 })
    expect(transport.sent).toHaveLength(1)
    expect(waits).toEqual([])
  })

  it('로그인 자격을 찾지 못한 실패는 보내기 전이라 다시 보내지 않고 비용도 확실하다(auth)', async () => {
    const { runner, transport } = setup([new Anthropic.CredentialsError('Could not resolve authentication method.'), fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error).toMatchObject({ kind: 'auth', message: '로그인 자격을 찾지 못했다(ant auth login을 다시 한다)' })
    expect(result.uncertainCost).toBe(false)
    expect(result.costMicroUsd).toBe(0)
    expect(transport.sent).toHaveLength(1)
  })

  it('스트림 중 오류 이벤트는 error.type으로 나누고, 요금이 났을 수 있어 다시 보내지 않는다', async () => {
    const streamError = new Anthropic.APIError(undefined, { type: 'error', error: { type: 'overloaded_error', message: 'x' } }, 'x', undefined)
    const { runner, transport } = setup([streamError, fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('overloaded')
    expect(result.uncertainCost).toBe(true)
    expect(transport.sent).toHaveLength(1)
  })

  it('응답이 시작된 뒤 끊기면 다시 보내지 않고, 받은 만큼의 사용량을 넣고, 비용이 확실하지 않다고 표시한다', async () => {
    const partial = fakeMessage({ text: '', usage: { input_tokens: 1000, output_tokens: 1 } })
    const { runner, transport } = setup([new ResponseInterruptedError(new Anthropic.APIConnectionError({ message: 'x' }), partial), fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('network')
    expect(result.uncertainCost).toBe(true)
    expect(transport.sent).toHaveLength(1)
    expect(result.costMicroUsd).toBe(1000 * 2 + 1 * 10)
  })
})

describe('실행: 취소와 시간 초과', () => {
  it('진행 중 취소하면 바로 끝나고, 요금이 났을 수 있다고 표시한다', async () => {
    const { runner } = setup(['hang'])
    const controller = new AbortController()
    const pending = runner.run(pointRequest(), { model: MODEL, signal: controller.signal })
    setTimeout(() => controller.abort(), 5)
    const result = await pending
    expect(result.ok ? 'ok' : result.error.kind).toBe('cancelled')
    expect(result.uncertainCost).toBe(true)
  })

  it('전송이 신호를 무시해도 취소 즉시 끝나고 늦게 온 결과를 버린다', async () => {
    const { runner } = setup([{ lateMs: 200, message: fakeMessage({ body: good }) }])
    const controller = new AbortController()
    const started = Date.now()
    const pending = runner.run(pointRequest(), { model: MODEL, signal: controller.signal })
    setTimeout(() => controller.abort(), 5)
    const result = await pending
    expect(Date.now() - started).toBeLessThan(150)
    expect(result.ok ? 'ok' : result.error.kind).toBe('cancelled')
    await new Promise((r) => setTimeout(r, 250))
  })

  it('재시도를 기다리는 중에 취소하면 더 보내지 않는다', async () => {
    const transport = createFakeTransport([fakeApiError(529), fakeMessage({ body: good })])
    const controller = new AbortController()
    const runner = createAiRunner({
      transport, prices: DEFAULT_PRICE_TABLE,
      sleep: async (_ms, signal) => { controller.abort(); if (signal.aborted) throw signal.reason },
    })
    const result = await runner.run(pointRequest(), { model: MODEL, signal: controller.signal })
    expect(result.ok ? 'ok' : result.error.kind).toBe('cancelled')
    expect(transport.sent).toHaveLength(1)
  })

  it('이미 취소한 신호면 보내지 않는다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: MODEL, signal: AbortSignal.abort() })
    expect(result.ok ? 'ok' : result.error.kind).toBe('cancelled')
    expect(transport.sent).toHaveLength(0)
  })

  it('호출이 제한 시간을 넘으면 시간 초과이고 다시 보내지 않는다', async () => {
    const { runner, transport } = setup(['hang', fakeMessage({ body: good })], { callTimeoutMs: 20 })
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('timeout')
    expect(result.uncertainCost).toBe(true)
    expect(transport.sent).toHaveLength(1)
  })
})

describe('실행: 호출 전에 거절', () => {
  it('키가 없으면 no-key', async () => {
    const runner = createAiRunner({ transport: null, prices: DEFAULT_PRICE_TABLE })
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok ? 'ok' : result.error.kind).toBe('no-key')
    expect(result.calls).toBe(0)
  })

  it('가격표에 없는 모델은 부르지 않는다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: good })])
    const result = await runner.run(pointRequest(), { model: 'claude-unknown-9' })
    expect(result.ok ? 'ok' : result.error.kind).toBe('unknown-model')
    expect(transport.sent).toHaveLength(0)
  })

  it('형식이 틀리거나 한도를 넘는 이미지는 보내지 않는다', async () => {
    const cases = [
      { mediaType: 'image/png' as const, data: new Uint8Array([1, 2, 3, 4]) },
      { mediaType: 'image/png' as const, data: jpegBytes(10, 10) },
      { mediaType: 'image/png' as const, data: pngBytes(4000, 3000) },
      { mediaType: 'image/png' as const, data: pngBytes(2577, 100) },
    ]
    for (const image of cases) {
      const { runner, transport } = setup([fakeMessage({ body: good })])
      const result = await runner.run(pointRequest({ images: [image] }), { model: MODEL })
      expect(result.ok ? 'ok' : result.error.kind).toBe('invalid-request')
      expect(transport.sent).toHaveLength(0)
    }
    // 한도 경계: 고해상도 단계 2576 긴 변은 28의 배수(2576 = 92 × 28)라 들어간다
    const { runner } = setup([fakeMessage({ body: good })])
    const ok = await runner.run(pointRequest({ images: [{ mediaType: 'image/png', data: pngBytes(2576, 1449) }] }), { model: MODEL })
    expect(ok.ok).toBe(true)
  })

  it('표준 단계 모델에는 더 작은 한도를 쓴다', async () => {
    const prices = { ...DEFAULT_PRICE_TABLE, models: { ...DEFAULT_PRICE_TABLE.models, 'claude-sonnet-4-6': { input: 3, output: 15, cacheWrite5m: 3.75, cacheWrite1h: 6, cacheRead: 0.3 } } }
    const transport = createFakeTransport([fakeMessage({ body: good })])
    const runner = createAiRunner({ transport, prices })
    const result = await runner.run(pointRequest({ images: [{ mediaType: 'image/png', data: pngBytes(1920, 1080) }] }), { model: 'claude-sonnet-4-6' })
    expect(result.ok ? 'ok' : result.error.message).toContain('1456×819')
  })

  it('21장 이상, 잘못된 최대 출력, 변환할 수 없는 스키마는 보내지 않는다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: good })])
    const many = Array.from({ length: 21 }, () => ({ mediaType: 'image/png' as const, data: pngBytes(10, 10) }))
    expect((await runner.run(pointRequest({ images: many }), { model: MODEL })).ok).toBe(false)
    expect((await runner.run(pointRequest({ maxOutputTokens: 0 }), { model: MODEL })).ok).toBe(false)
    const tuple = await runner.run({ ...pointRequest(), schema: z.object({ p: z.tuple([z.number(), z.number()]) }), check: undefined } as never, { model: MODEL })
    expect(tuple.ok ? 'ok' : tuple.error.kind).toBe('invalid-request')
    expect(transport.sent).toHaveLength(0)
  })
})

describe('비용', () => {
  it('최대 비용은 형식 불일치 재요청까지 넣어 호출 두 번 값이다', () => {
    const { runner } = setup([])
    const input = { model: MODEL, inputTokens: 5000, maxOutputTokens: 8000 }
    expect(maxCallCostMicroUsd(input, DEFAULT_PRICE_TABLE)).toBe(5000 * 2 + 8000 * 10)
    expect(runner.maxRunCostMicroUsd(input)).toBe(2 * (5000 * 2 + 8000 * 10))
  })

  it('캐시 쓰기와 읽기를 각 단가로 센다', async () => {
    const { runner } = setup([fakeMessage({
      body: good,
      usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 3000, cache_read_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 } },
    })])
    const result = await runner.run(pointRequest({ cacheSystem: true }), { model: MODEL })
    // 10×2 + 10×10 + 1000×2.5 + 2000×4 + 2000×0.1
    expect(result.costMicroUsd).toBe(20 + 100 + 2500 + 8000 + 200)
  })

  it('cacheSystem이면 지시문에 cache_control을 붙인다', async () => {
    const { runner, transport } = setup([fakeMessage({ body: good }), fakeMessage({ body: good })])
    await runner.run(pointRequest({ cacheSystem: true }), { model: MODEL })
    await runner.run(pointRequest(), { model: MODEL })
    expect((transport.sent[0]!.system as unknown as Array<Record<string, unknown>>)[0]!.cache_control).toEqual({ type: 'ephemeral' })
    expect((transport.sent[1]!.system as unknown as Array<Record<string, unknown>>)[0]).not.toHaveProperty('cache_control')
  })

  it('대체 모델 단계(usage.iterations)가 있으면 단계마다 그 모델 단가로 센다', async () => {
    const message = fakeMessage({ body: good, usage: { input_tokens: 999, output_tokens: 999 } })
    ;(message.usage as unknown as { iterations: unknown[] }).iterations = [
      { type: 'message', model: 'claude-sonnet-5-5', input_tokens: 100, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      { type: 'fallback_message', model: 'claude-sonnet-5', input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 50 },
    ]
    const { runner } = setup([message])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.usage.map((u) => u.model)).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5'])
    expect(result.costMicroUsd).toBe(100 * 2 + (100 * 2 + 20 * 10 + 50 * 0.2))
  })

  it('응답이 알려 준 모델이 가격표에 없으면 요청한 모델 단가로 세고 원래 id를 남긴다', async () => {
    const { runner } = setup([fakeMessage({ body: good, model: 'claude-sonnet-5-5-20261201', usage: { input_tokens: 10, output_tokens: 10 } })])
    const result = await runner.run(pointRequest(), { model: MODEL })
    expect(result.ok).toBe(true)
    expect(result.usage[0]).toMatchObject({ model: MODEL, responseModel: 'claude-sonnet-5-5-20261201' })
    expect(result.costMicroUsd).toBe(10 * 2 + 10 * 10)
  })

  it('입력 토큰 세기는 max_tokens 없이 같은 내용을 보낸다', async () => {
    const { runner, transport } = setup([])
    const counted = await runner.countInputTokens(pointRequest(), { model: MODEL })
    expect(counted).toEqual({ ok: true, inputTokens: 1000 })
    const p = transport.counted[0]! as unknown as Record<string, unknown>
    expect(p).not.toHaveProperty('max_tokens')
    expect(p.output_config).toBeDefined()
    expect(p.model).toBe(MODEL)
  })
})

describe('기록', () => {
  it('기록에는 지시문, 글, 응답 내용이 들어가지 않는다', async () => {
    const { runner, logs } = setup([fakeApiError(529), fakeMessage({ body: { points: [{ x: 1, y: 1, label: '비밀응답' }] }, requestId: 'req_x' })])
    await runner.run(pointRequest({ system: '비밀지시문', text: '비밀글' }), { model: MODEL })
    const text = inspect(logs, { depth: 10 })
    for (const secret of ['비밀지시문', '비밀글', '비밀응답']) expect(text).not.toContain(secret)
    expect(logs.map((l) => l.outcome)).toEqual(['overloaded', 'ok'])
    expect(logs[0]!.retryInMs).toBe(500)
  })
})
