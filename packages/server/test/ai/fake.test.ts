import { afterEach, describe, expect, it } from 'vitest'
import { echoTransport, TEST_AI_FEATURES } from '../../src/ai/testing.ts'
import { fixture } from '../helpers.ts'
import { png } from '../image-fixtures.ts'
import { startAi, type AiHarness } from './helpers.ts'

let t: AiHarness | null = null
afterEach(async () => {
  await t?.ai.close()
  await t?.h.close()
  t = null
})

const suggest = (spaceId: string, image: string, options: Record<string, unknown>) => ({
  feature: 'TEST_SUGGEST', source: { kind: 'space', spaceId, images: [image] }, options,
})

describe('개발 설정의 가짜 AI(앱 시험용, M4-5)', () => {
  it('TEST_SUGGEST는 옵션의 items를 그대로 돌려주고, 같은 입력은 비용 없이 다시 쓴다', async () => {
    t = await startAi({ transport: echoTransport(), features: TEST_AI_FEATURES })
    const f = await fixture(t.h)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: png({ seed: 7 }), contentType: 'image/png' })).data.id as string
    const usage = (await f.owner.get('/api/ai/usage')).data
    expect(usage.features).toEqual(['TEST_POINTS', 'TEST_SUGGEST'])
    const items = [JSON.stringify({ type: 'update', kind: 'rooms', target: 'r', field: 'name', value: '거실' })]
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: suggest(f.spaceId, image, { items }) })
    expect(created.status).toBe(202)
    await t.ai.idle()
    const done = (await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job
    expect(done).toMatchObject({ state: 'done', result: { items } })
    expect(done.costUsd).toBeGreaterThan(0)
    const again = await f.owner.request('POST', '/api/ai/jobs', { json: suggest(f.spaceId, image, { items }) })
    expect([again.status, again.data.job.reused, again.data.job.costUsd]).toEqual([200, true, 0])
  })

  it('fail로 거절과 읽을 수 없는 답을 흉내 낸다. 읽을 수 없는 답만 다시 시도할 수 있다', async () => {
    t = await startAi({ transport: echoTransport(), features: TEST_AI_FEATURES })
    const f = await fixture(t.h)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: png({ seed: 8 }), contentType: 'image/png' })).data.id as string
    const refused = await f.owner.request('POST', '/api/ai/jobs', { json: suggest(f.spaceId, image, { items: [], fail: 'refusal' }) })
    const format = await f.owner.request('POST', '/api/ai/jobs', { json: suggest(f.spaceId, image, { items: [], fail: 'format' }) })
    await t.ai.idle()
    expect((await f.owner.get(`/api/ai/jobs/${refused.data.job.id}`)).data.job).toMatchObject({ state: 'failed', error: { code: 'AI_REFUSED', retryable: false } })
    expect((await f.owner.get(`/api/ai/jobs/${format.data.job.id}`)).data.job).toMatchObject({ state: 'failed', error: { code: 'AI_FORMAT', retryable: true } })
  })

  it('waitMs 동안 기다리는 작업을 취소하면 바로 끝난다', async () => {
    t = await startAi({ transport: echoTransport(), features: TEST_AI_FEATURES })
    const f = await fixture(t.h)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: png({ seed: 9 }), contentType: 'image/png' })).data.id as string
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: suggest(f.spaceId, image, { items: [], waitMs: 60_000 }) })
    for (let i = 0; i < 50 && (await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job.state !== 'running'; i++) {
      await new Promise((r) => setTimeout(r, 20))
    }
    const cancelled = await f.owner.request('DELETE', `/api/ai/jobs/${created.data.job.id}`)
    expect(cancelled.data.job.state).toBe('cancelled')
  })
})
