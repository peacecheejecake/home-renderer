import { createFakeTransport, fakeApiError, fakeMessage } from '@home-renderer/ai/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { answeringTransport } from '../../src/ai/testing.ts'
import { AI_RETENTION } from '../../src/ai/service.ts'
import { monthOf } from '../../src/ai/budget.ts'
import { fixture, type Browser } from '../helpers.ts'
import { exifWithGps, jpeg, png } from '../image-fixtures.ts'
import { bigPng, hangingTransport, spaceJob, startAi, uploadJob, type AiHarness } from './helpers.ts'

let t: AiHarness | null = null
afterEach(async () => {
  await t?.ai.close()
  await t?.h.close()
  t = null
})

let seed = 100
async function spaceImage(b: Browser, spaceId: string, bytes: Uint8Array = png({ seed: ++seed })): Promise<string> {
  const res = await b.request('POST', `/api/spaces/${spaceId}/images`, { body: bytes, contentType: 'image/png' })
  if (res.status !== 201 && res.status !== 200) throw new Error(`이미지 올리기 실패 ${res.status}`)
  return res.data.id as string
}
async function upload(b: Browser, bytes: Uint8Array = png({ seed: ++seed }), type = 'image/png') {
  return b.request('POST', '/api/ai/inputs', { body: bytes, contentType: type })
}
const count = (sql: string, ...args: (string | number)[]) => (t!.h.store.db.prepare(sql).get(...args) as { n: number }).n
const ledgerTotal = () => count('SELECT COALESCE(SUM(cost_micro), 0) AS n FROM ai_ledger')
const reserved = () => count('SELECT COALESCE(SUM(micro), 0) AS n FROM ai_reservations')

describe('쓸 수 있는 사람(M4-3 기준 3)', () => {
  it('키가 없으면 AI 경로는 AI_DISABLED이고 서버의 다른 기능은 그대로다', async () => {
    t = await startAi({ transport: null })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    expect((await f.owner.get('/api/ai/usage')).data).toEqual({ status: 'disabled' })
    for (const [method, path, json] of [
      ['POST', '/api/ai/jobs', spaceJob(f.spaceId, [image])], ['POST', '/api/ai/estimate', spaceJob(f.spaceId, [image])],
    ] as const) {
      const res = await f.owner.request(method, path, { json })
      expect(res.status).toBe(503)
      expect(res.data).toEqual({ error: 'AI_DISABLED' })
    }
    expect((await upload(f.owner)).data).toEqual({ error: 'AI_DISABLED' })
    expect((await f.owner.get(`/api/spaces/${f.spaceId}`)).status).toBe(200)
    expect((await f.owner.request('POST', '/api/spaces', { json: { name: '또 집' } })).status).toBe(201)
  })

  it('허용 목록에 없는 사람은 AI_FORBIDDEN이고 입력도 올릴 수 없다. 로그인하지 않으면 401', async () => {
    t = await startAi({ transport: answeringTransport(), env: { HOME_RENDERER_AI_USERS: 'owner' } })
    const f = await fixture(t.h)
    const image = await spaceImage(f.writer, f.spaceId)
    expect((await f.writer.get('/api/ai/usage')).data).toEqual({ status: 'forbidden' })
    const job = await f.writer.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })
    expect([job.status, job.data]).toEqual([403, { error: 'AI_FORBIDDEN' }])
    expect((await upload(f.writer)).status).toBe(403)
    expect((await f.anonymous.get('/api/ai/usage')).status).toBe(401)
    const usage = (await f.owner.get('/api/ai/usage')).data
    expect(usage).toMatchObject({ status: 'ok', features: ['TEST_POINTS'], server: { limitUsd: 10 }, user: { limitUsd: 3 } })
    expect(usage.resetsAt).toBe(monthOf(t.h.clock.now).next)
  })

  it('같은 sub라도 다른 로그인 제공자의 사람은 허용하지 않는다', async () => {
    t = await startAi({ transport: answeringTransport() })
    const f = await fixture(t.h)
    t.h.store.db.prepare("UPDATE users SET provider = 'google' WHERE id = ?").run(f.ids.owner)
    expect(t.ai.access(f.ids.owner)).toBe('forbidden')
  })
})

describe('공간 이미지 작업(M4-3 기준 1, 2, 6)', () => {
  it('큰 이미지는 모델 한도로 줄여 보내고, 결과 좌표는 원래 이미지 좌표로 돌려준다. 장부에 비용이 남는다', async () => {
    const transport = answeringTransport({ points: [{ x: 100, y: 50, label: 'a' }] })
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId, bigPng(4000, 2000))
    const estimate = await f.owner.request('POST', '/api/ai/estimate', { json: spaceJob(f.spaceId, [image]) })
    expect(estimate.status).toBe(200)
    expect(estimate.data).toMatchObject({ feature: 'TEST_POINTS', model: 'claude-sonnet-5-5', reuse: false })
    expect(estimate.data.maxUsd).toBeGreaterThan(estimate.data.typicalUsd)
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })
    expect(created.status).toBe(202)
    expect(created.data.job).toMatchObject({ state: expect.stringMatching(/queued|running/), source: 'space', spaceId: f.spaceId, reused: false })
    expect(created.data.job.maxUsd).toBe(estimate.data.maxUsd)
    await t.ai.idle()
    const job = (await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job
    expect(job.state).toBe('done')
    const sent = job.result.sent[0] as { width: number; height: number }
    expect(Math.max(sent.width, sent.height)).toBeLessThanOrEqual(2576)
    expect(sent.width / sent.height).toBeCloseTo(2, 1)
    expect(job.result.points[0].x).toBeCloseTo(100 * 4000 / sent.width, 5)
    expect(job.result.points[0].y).toBeCloseTo(50 * 2000 / sent.height, 5)
    // 보낸 요청에는 줄인 이미지 하나와 서버가 정한 모델이 있다.
    const params = transport.sent[0] as { model: string; messages: { content: { type: string; source?: { data: string } }[] }[] }
    expect(params.model).toBe('claude-sonnet-5-5')
    const sentImage = Buffer.from(params.messages[0]!.content.find((c) => c.type === 'image')!.source!.data, 'base64')
    expect(sentImage.readUInt32BE(16)).toBe(sent.width)
    expect(job.costUsd).toBeGreaterThan(0)
    expect(job.costUsd).toBeLessThanOrEqual(job.maxUsd)
    expect(count('SELECT COUNT(*) AS n FROM ai_ledger WHERE user_id = ? AND feature = ?', f.ids.owner, 'TEST_POINTS')).toBe(1)
    expect(reserved()).toBe(0)
    const usage = (await f.owner.get('/api/ai/usage')).data
    expect(usage.user.usedUsd).toBe(job.costUsd)
    expect(usage.server.usedUsd).toBe(job.costUsd)
    expect(usage.user.remainingUsd).toBeCloseTo(3 - job.costUsd, 6)
    // 목록에는 결과 본문이 없다.
    const list = (await f.owner.get('/api/ai/jobs')).data.jobs
    expect(list.map((j: { id: string }) => j.id)).toEqual([job.id])
    expect(list[0].result).toBeUndefined()
  })

  it('볼 수 없는 공간과 없는 공간의 응답이 같고, 읽기 권한자는 FORBIDDEN, 공간에 없는 이미지는 IMAGE_NOT_FOUND다', async () => {
    t = await startAi({ transport: answeringTransport() })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    for (const path of ['/api/ai/jobs', '/api/ai/estimate']) {
      const outsider = await f.outsider.request('POST', path, { json: spaceJob(f.spaceId, [image]) })
      const missing = await f.outsider.request('POST', path, { json: spaceJob('no-such-space-000', [image]) })
      expect([outsider.status, outsider.text]).toEqual([404, JSON.stringify({ error: 'NOT_FOUND' })])
      expect([missing.status, missing.text]).toEqual([outsider.status, outsider.text])
      expect((await f.reader.request('POST', path, { json: spaceJob(f.spaceId, [image]) })).data).toEqual({ error: 'FORBIDDEN' })
    }
    const other = (await f.outsider.request('POST', '/api/spaces', { json: { name: '남의 집' } })).data.id as string
    const foreign = await spaceImage(f.outsider, other)
    const res = await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [foreign]) })
    expect([res.status, res.data]).toEqual([404, { error: 'IMAGE_NOT_FOUND' }])
    expect(count('SELECT COUNT(*) AS n FROM ai_jobs')).toBe(0)
    expect(reserved()).toBe(0)
  })

  it('다른 사람의 작업은 보이지도 취소되지도 않는다', async () => {
    t = await startAi({ transport: answeringTransport() })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    const id = (await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })).data.job.id as string
    await t.ai.idle()
    for (const who of [f.writer, f.outsider]) {
      expect((await who.get(`/api/ai/jobs/${id}`)).status).toBe(404)
      expect((await who.request('DELETE', `/api/ai/jobs/${id}`)).status).toBe(404)
      expect((await who.get('/api/ai/jobs')).data.jobs).toEqual([])
    }
    expect((await f.owner.get(`/api/ai/jobs/${id}`)).data.job.state).toBe('done')
  })

  it('잘못된 요청: 모르는 기능, 옵션, 이미지 수', async () => {
    t = await startAi({ transport: answeringTransport() })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    const post = (json: unknown) => f.owner.request('POST', '/api/ai/jobs', { json })
    expect((await post({ ...spaceJob(f.spaceId, [image]), feature: 'FLOORPLAN' })).data).toEqual({ error: 'UNKNOWN_FEATURE' })
    expect((await post(spaceJob(f.spaceId, [image], { options: { label: 1 } }))).data).toEqual({ error: 'BAD_OPTIONS' })
    expect((await post(spaceJob(f.spaceId, [image, image, image, image, image]))).data).toEqual({ error: 'IMAGE_COUNT', min: 1, max: 4 })
    expect((await post({ feature: 'TEST_POINTS' })).data).toEqual({ error: 'INVALID' })
    expect((await post({ ...spaceJob(f.spaceId, [image]), extra: 1 })).data).toEqual({ error: 'INVALID' })
  })
})

describe('결과 재사용(M4-3 기준 5)', () => {
  it('같은 입력이면 호출 없이 비용 0으로 돌려주고, 같은 공간의 다른 구성원도 다시 쓴다. 다시 분석은 새로 부른다', async () => {
    const transport = answeringTransport()
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image], { options: { label: '벽' } }) })
    await t.ai.idle()
    expect(transport.sent).toHaveLength(1)
    const ledger = ledgerTotal()

    const estimate = (await f.writer.request('POST', '/api/ai/estimate', { json: spaceJob(f.spaceId, [image], { options: { label: '벽' } }) })).data
    expect(estimate).toMatchObject({ reuse: true, maxUsd: 0, typicalUsd: 0 })
    const again = await f.writer.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image], { options: { label: '벽' } }) })
    expect(again.status).toBe(200)
    expect(again.data.job).toMatchObject({ state: 'done', reused: true, costUsd: 0, maxUsd: 0 })
    expect(again.data.job.result.points).toHaveLength(1)
    expect(transport.sent).toHaveLength(1)
    expect(ledgerTotal()).toBe(ledger)

    // 옵션이 다르면 다른 입력이다.
    await f.writer.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image], { options: { label: '문' } }) })
    await t.ai.idle()
    expect(transport.sent).toHaveLength(2)
    const rerun = await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image], { options: { label: '벽' }, rerun: true }) })
    expect(rerun.status).toBe(202)
    await t.ai.idle()
    expect(transport.sent).toHaveLength(3)
  })

  it('다른 사람의 공간 결과는 다른 공간이나 이 기기의 집 입력으로는 다시 쓰지 않는다. 내 결과는 다시 쓴다', async () => {
    const transport = answeringTransport()
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const bytes = png({ seed: 4242 })
    const image = await spaceImage(f.owner, f.spaceId, bytes)
    await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })
    await t.ai.idle()
    // 구성원 아닌 사람이 같은 사진을 자기 공간이나 업로드로 보내면 새로 부른다.
    const other = (await f.outsider.request('POST', '/api/spaces', { json: { name: '남의 집' } })).data.id as string
    const same = await spaceImage(f.outsider, other, bytes)
    expect((await f.outsider.request('POST', '/api/ai/jobs', { json: spaceJob(other, [same]) })).status).toBe(202)
    await t.ai.idle()
    const input = (await upload(f.writer, bytes)).data.id as string
    expect((await f.writer.request('POST', '/api/ai/jobs', { json: uploadJob([input]) })).status).toBe(202)
    await t.ai.idle()
    expect(transport.sent).toHaveLength(3)
    // 소유자 자신의 업로드는 자기 결과를 다시 쓴다.
    const mine = (await upload(f.owner, bytes)).data.id as string
    const reused = await f.owner.request('POST', '/api/ai/jobs', { json: uploadJob([mine]) })
    expect(reused.data.job).toMatchObject({ reused: true, state: 'done' })
    expect(transport.sent).toHaveLength(3)
    // 재사용해도 올린 입력은 바로 지운다.
    expect(t.inputs.files.has(mine)).toBe(false)
  })

  it('결과 보존 기간(90일)이 지나면 다시 쓰지 않는다', async () => {
    const transport = answeringTransport()
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })
    await t.ai.idle()
    t.h.clock.now += AI_RETENTION.resultMs + 1
    await f.owner.login('owner')
    expect((await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })).status).toBe(202)
    await t.ai.idle()
    expect(transport.sent).toHaveLength(2)
  })
})

describe('월 상한과 예약(M4-3 기준 4)', () => {
  it('동시에 여러 작업을 넣어도 사람마다·서버 전체 상한을 넘지 않고, 넘으면 남은 금액과 초기화 날짜를 보인다', async () => {
    const transport = hangingTransport()
    t = await startAi({ transport, env: { HOME_RENDERER_AI_MONTHLY_USD: '0.15', HOME_RENDERER_AI_USER_MONTHLY_USD: '0.1' }, limits: { queue: 50, perUser: 50 } })
    const f = await fixture(t.h)
    const images = await Promise.all([1, 2, 3, 4, 5, 6].map(() => spaceImage(f.owner, f.spaceId)))
    const max = (await f.owner.request('POST', '/api/ai/estimate', { json: spaceJob(f.spaceId, [images[0]!]) })).data.maxUsd as number
    expect(max).toBeGreaterThan(0.02)
    const results = await Promise.all([
      ...images.map((i) => f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [i]) })),
      ...images.map((i) => f.writer.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [i], { options: { label: 'w' } }) })),
    ])
    const accepted = results.filter((r) => r.status === 202)
    const refused = results.filter((r) => r.status === 402)
    expect(accepted.length + refused.length).toBe(results.length)
    expect(accepted.length).toBe(Math.floor(0.15 / max))
    const perUser = (b: Browser) => results.filter((r, i) => r.status === 202 && (i < 6 ? b === f.owner : b === f.writer)).length
    expect(perUser(f.owner)).toBeLessThanOrEqual(Math.floor(0.1 / max))
    expect(reserved() / 1e6).toBeLessThanOrEqual(0.15)
    expect(refused[0]!.data).toMatchObject({ error: 'AI_BUDGET', resetsAt: monthOf(t.h.clock.now).next })
    expect(refused[0]!.data.remainingUsd).toBeLessThan(max)
    const usage = (await f.owner.get('/api/ai/usage')).data
    expect(usage.server.reservedUsd).toBe(reserved() / 1e6)
    expect(usage.server.reservedUsd).toBeGreaterThan(0)
  })

  it('지난달 장부는 이번 달 상한에 들어가지 않는다', async () => {
    // 실제 비용이 최대에 가깝게 나오는 응답
    t = await startAi({ transport: answeringTransport(undefined, { input_tokens: 1000, output_tokens: 2000 }), env: { HOME_RENDERER_AI_USER_MONTHLY_USD: '0.06' } })
    const f = await fixture(t.h)
    const a = await spaceImage(f.owner, f.spaceId)
    const b = await spaceImage(f.owner, f.spaceId)
    expect((await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [a]) })).status).toBe(202)
    await t.ai.idle()
    expect((await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [b]) })).status).toBe(402)
    t.h.clock.now = monthOf(t.h.clock.now).next
    expect((await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [b]) })).status).toBe(202)
  })

  it('기다리는 작업을 취소하면 예약을 돌려주고, 호출 중에 취소하면 비용을 모르므로 최대 비용을 장부에 넣는다', async () => {
    const transport = hangingTransport()
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const [a, b] = [await spaceImage(f.owner, f.spaceId), await spaceImage(f.owner, f.spaceId)]
    const first = (await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [a]) })).data.job
    const second = (await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [b]) })).data.job
    await transport.started
    expect((await f.owner.get(`/api/ai/jobs/${second.id}`)).data.job).toMatchObject({ state: 'queued', queuePosition: 1 })
    expect(reserved()).toBe(Math.round((first.maxUsd + second.maxUsd) * 1e6))
    const cancelled = await f.owner.request('DELETE', `/api/ai/jobs/${second.id}`)
    expect(cancelled.data.job).toMatchObject({ state: 'cancelled', costUsd: 0, error: { code: 'CANCELLED' } })
    expect(reserved()).toBe(Math.round(first.maxUsd * 1e6))
    const running = await f.owner.request('DELETE', `/api/ai/jobs/${first.id}`)
    expect(running.data.job).toMatchObject({ state: 'cancelled', uncertainCost: true, costUsd: first.maxUsd })
    expect(reserved()).toBe(0)
    expect(ledgerTotal()).toBe(Math.round(first.maxUsd * 1e6))
    expect(transport.calls).toBe(1)
    // 끝난 작업을 다시 취소해도 그대로다.
    expect((await f.owner.request('DELETE', `/api/ai/jobs/${first.id}`)).data.job.state).toBe('cancelled')
  })
})

describe('대기열(M4-3 기준 6)', () => {
  it('작업은 하나씩 돌고, 대기열 한도와 사람마다 한도를 넘으면 BUSY다', async () => {
    const transport = hangingTransport()
    t = await startAi({ transport, limits: { queue: 3, perUser: 2 } })
    const f = await fixture(t.h)
    const images = await Promise.all([1, 2, 3, 4].map(() => spaceImage(f.owner, f.spaceId)))
    const post = (b: Browser, i: string) => b.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [i]) })
    expect((await post(f.owner, images[0]!)).status).toBe(202)
    expect((await post(f.owner, images[1]!)).status).toBe(202)
    expect((await post(f.owner, images[2]!)).data).toEqual({ error: 'BUSY' })
    expect((await post(f.writer, images[2]!)).status).toBe(202)
    expect((await post(f.writer, images[3]!)).data).toEqual({ error: 'BUSY' })
    await transport.started
    await new Promise((r) => setTimeout(r, 20))
    expect(transport.calls).toBe(1)
    expect(count("SELECT COUNT(*) AS n FROM ai_jobs WHERE state = 'running'")).toBe(1)
  })
})

describe('실패와 다시 시도', () => {
  it('형식이 두 번 맞지 않으면 다시 시도할 수 있는 실패이고 두 호출의 비용이 장부에 남는다. 거절은 다시 시도할 수 없다', async () => {
    const bad = fakeMessage({ body: { nope: 1 }, usage: { input_tokens: 500, output_tokens: 20 } })
    const transport = createFakeTransport([bad, bad, fakeMessage({ stopReason: 'refusal', usage: { input_tokens: 500, output_tokens: 1 } })])
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    const id = (await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })).data.job.id
    await t.ai.idle()
    const job = (await f.owner.get(`/api/ai/jobs/${id}`)).data.job
    expect(job).toMatchObject({ state: 'failed', error: { code: 'AI_FORMAT', retryable: true }, uncertainCost: false })
    expect(job.result).toBeUndefined()
    expect(count('SELECT calls AS n FROM ai_ledger WHERE job_id = ?', id)).toBe(2)
    expect(count('SELECT cost_micro AS n FROM ai_ledger WHERE job_id = ?', id)).toBe(2 * (500 * 2 + 20 * 10))
    const id2 = (await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image], { rerun: true }) })).data.job.id
    await t.ai.idle()
    expect((await f.owner.get(`/api/ai/jobs/${id2}`)).data.job).toMatchObject({ state: 'failed', error: { code: 'AI_REFUSED', retryable: false } })
    // 실패한 결과는 다시 쓰지 않는다.
    expect((await f.owner.request('POST', '/api/ai/estimate', { json: spaceJob(f.spaceId, [image]) })).data.reuse).toBe(false)
  })

  it('요청 한도(429)는 다시 보내고, 키 오류(401)는 운영자 문제로 알린다. 오류 응답에 키가 나오지 않는다', async () => {
    const transport = createFakeTransport([fakeApiError(429), fakeMessage({ body: { points: [] } }), fakeApiError(401)])
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    const a = (await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })).data.job.id
    await t.ai.idle()
    expect((await f.owner.get(`/api/ai/jobs/${a}`)).data.job.state).toBe('done')
    const b = (await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image], { rerun: true }) })).data.job.id
    await t.ai.idle()
    const failed = await f.owner.get(`/api/ai/jobs/${b}`)
    expect(failed.data.job.error).toMatchObject({ code: 'AI_AUTH', retryable: false })
    expect(failed.text).not.toContain('fake')
  })

  it('기다리는 사이 편집 권한을 잃으면 부르지 않는다', async () => {
    const transport = hangingTransport()
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const [a, b] = [await spaceImage(f.owner, f.spaceId), await spaceImage(f.owner, f.spaceId)]
    await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [a]) })
    const queued = (await f.writer.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [b]) })).data.job.id
    await transport.started
    await t.h.store.setMemberRole(f.spaceId, f.ids.writer, 'reader')
    await f.owner.request('DELETE', `/api/ai/jobs/${(await f.owner.get('/api/ai/jobs')).data.jobs[0].id}`)
    await t.ai.idle()
    expect((await f.writer.get(`/api/ai/jobs/${queued}`)).data.job).toMatchObject({ state: 'failed', error: { code: 'NO_ACCESS' }, costUsd: 0 })
    expect(transport.calls).toBe(1)
    expect(reserved()).toBe(0)
  })

  it('기다리는 사이 AI를 쓸 수 없게 되면(허용 목록의 사람이 아니게 됨) 부르지 않는다', async () => {
    const transport = hangingTransport()
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const [a, b] = [await spaceImage(f.owner, f.spaceId), await spaceImage(f.owner, f.spaceId)]
    const first = (await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [a]) })).data.job.id
    const queued = (await f.writer.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [b]) })).data.job.id
    await transport.started
    t.h.store.db.prepare("UPDATE users SET provider = 'google' WHERE id = ?").run(f.ids.writer)
    await f.owner.request('DELETE', `/api/ai/jobs/${first}`)
    await t.ai.idle()
    expect(t.ai.get(f.ids.writer, queued)).toMatchObject({ state: 'failed', error: { code: 'AI_FORBIDDEN' }, costUsd: 0 })
    expect(transport.calls).toBe(1)
    expect(reserved()).toBe(0)
  })

  it('공간을 지우면 그 공간의 작업과 결과도 지우고 예약은 남지 않는다', async () => {
    t = await startAi({ transport: answeringTransport() })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })
    await t.ai.idle()
    t.h.store.db.prepare('INSERT INTO space_trash (space_id, deleted_by, deleted_at, purge_after) VALUES (?, ?, 0, 0)').run(f.spaceId, f.ids.owner)
    t.h.store.db.prepare('DELETE FROM history_commits WHERE space_id = ?').run(f.spaceId)
    t.h.store.db.prepare('DELETE FROM spaces WHERE id = ?').run(f.spaceId)
    expect(count('SELECT COUNT(*) AS n FROM ai_jobs')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM ai_ledger WHERE user_id = ?', f.ids.owner)).toBe(1)
  })
})

describe('분석 입력 올리기(M4-3 기준 7)', () => {
  it('M3-6 이미지 검사를 그대로 쓰고, 작업이 끝나면(성공) 입력을 지운다', async () => {
    const transport = answeringTransport()
    t = await startAi({ transport })
    const f = await fixture(t.h)
    expect((await upload(f.owner, jpeg({ segments: [exifWithGps()] }), 'image/jpeg')).data).toEqual({ error: 'METADATA' })
    expect((await upload(f.owner, Buffer.from('<svg/>'), 'image/svg+xml')).status).toBe(415)
    expect((await upload(f.owner, png({ seed: 1 }), 'image/jpeg')).data).toEqual({ error: 'TYPE_MISMATCH' })
    expect((await upload(f.owner, png({ width: 5000, height: 10 }))).data).toEqual({ error: 'TOO_LARGE' })
    const res = await upload(f.owner, png({ seed: 77 }))
    expect(res.status).toBe(201)
    expect(res.data).toMatchObject({ type: 'image/png', width: 4, height: 3 })
    const id = res.data.id as string
    expect(t.inputs.files.has(id)).toBe(true)
    // 다른 사람의 입력은 없는 것과 같다.
    expect((await f.writer.request('POST', '/api/ai/jobs', { json: uploadJob([id]) })).data).toEqual({ error: 'INPUT_NOT_FOUND' })
    const job = (await f.owner.request('POST', '/api/ai/jobs', { json: uploadJob([id]) })).data.job
    expect(job).toMatchObject({ source: 'upload', spaceId: null })
    // 같은 입력을 두 작업에 쓸 수 없다.
    // (이미 끝나 지웠으면 없는 입력이다)
    expect([404, 409]).toContain((await f.owner.request('POST', '/api/ai/jobs', { json: uploadJob([id], { rerun: true }) })).status)
    await t.ai.idle()
    expect((await f.owner.get(`/api/ai/jobs/${job.id}`)).data.job.state).toBe('done')
    expect(t.inputs.files.has(id)).toBe(false)
    expect(count('SELECT COUNT(*) AS n FROM ai_inputs')).toBe(0)
    // 해시는 작업 기록에 남는다(재사용 열쇠).
    expect(count("SELECT COUNT(*) AS n FROM ai_jobs WHERE request LIKE '%' || ? || '%'", res.data.hash)).toBe(1)
  })

  it('실패하거나 취소해도 입력을 지운다', async () => {
    const transport = createFakeTransport([fakeApiError(400), 'hang'])
    t = await startAi({ transport })
    const f = await fixture(t.h)
    const a = (await upload(f.owner)).data.id as string
    const b = (await upload(f.owner)).data.id as string
    const c = (await upload(f.owner)).data.id as string
    await f.owner.request('POST', '/api/ai/jobs', { json: uploadJob([a]) })
    await t.ai.idle()
    expect(t.inputs.files.has(a)).toBe(false)
    const running = (await f.owner.request('POST', '/api/ai/jobs', { json: uploadJob([b]) })).data.job.id
    const queued = (await f.owner.request('POST', '/api/ai/jobs', { json: uploadJob([c]) })).data.job.id
    expect((await f.owner.request('DELETE', `/api/ai/jobs/${queued}`)).data.job.state).toBe('cancelled')
    expect(t.inputs.files.has(c)).toBe(false)
    await new Promise((r) => setTimeout(r, 20))
    expect((await f.owner.request('DELETE', `/api/ai/jobs/${running}`)).data.job.state).toBe('cancelled')
    expect(t.inputs.files.has(b)).toBe(false)
    expect(count('SELECT COUNT(*) AS n FROM ai_inputs')).toBe(0)
  })

  it('디스크가 부족하면 507, 쓰지 않은 입력이 너무 많으면 429이고 쓰지 않은 입력은 지울 수 있다', async () => {
    let full = true
    t = await startAi({ transport: answeringTransport(), disk: { allowsUploads: () => !full }, limits: { pendingInputs: 2 } })
    const f = await fixture(t.h)
    expect((await upload(f.owner)).data).toEqual({ error: 'DISK_FULL' })
    full = false
    const a = (await upload(f.owner)).data.id as string
    await upload(f.owner)
    expect((await upload(f.owner)).data).toEqual({ error: 'TOO_MANY_INPUTS' })
    expect((await f.writer.request('DELETE', `/api/ai/inputs/${a}`)).status).toBe(404)
    expect((await f.owner.request('DELETE', `/api/ai/inputs/${a}`)).status).toBe(204)
    expect(t.inputs.files.has(a)).toBe(false)
    expect((await upload(f.owner)).status).toBe(201)
  })
})

describe('보존 기간', () => {
  it('결과는 90일, 장부는 1년 뒤 지우고, 쓰지 않은 입력과 표에 없는 입력 파일은 한 시간 뒤 지운다', async () => {
    t = await startAi({ transport: answeringTransport() })
    const f = await fixture(t.h)
    const image = await spaceImage(f.owner, f.spaceId)
    await f.owner.request('POST', '/api/ai/jobs', { json: spaceJob(f.spaceId, [image]) })
    await t.ai.idle()
    const unused = (await upload(f.owner)).data.id as string
    await t.inputs.put('stray-file', Buffer.from('x'))
    t.inputs.files.get('stray-file')!.modifiedAt = t.h.clock.now
    expect(await t.ai.sweep()).toEqual({ jobs: 0, ledger: 0, inputs: 0, files: 0 })
    t.h.clock.now += AI_RETENTION.unusedInputMs + 1
    t.inputs.files.get('stray-file')!.modifiedAt = 0
    expect(await t.ai.sweep()).toEqual({ jobs: 0, ledger: 0, inputs: 1, files: 1 })
    expect(t.inputs.files.has(unused)).toBe(false)
    t.h.clock.now += AI_RETENTION.resultMs
    expect(await t.ai.sweep()).toMatchObject({ jobs: 1, ledger: 0 })
    t.h.clock.now += AI_RETENTION.ledgerMs
    expect(await t.ai.sweep()).toMatchObject({ jobs: 0, ledger: 1 })
  })
})
