import { afterEach, describe, expect, it } from 'vitest'
import { photoRequestSpec } from '@home-renderer/photo-analysis'
import { syntheticRoomRegions } from '@home-renderer/photo-analysis/testing'
import { photoFeature, type PhotoJobResult } from '../../src/ai/photo.ts'
import { SERVER_AI_FEATURES } from '../../src/ai/registry.ts'
import { answeringTransport, echoTransport } from '../../src/ai/testing.ts'
import { fixture } from '../helpers.ts'
import { bigPng, startAi, type AiHarness } from './helpers.ts'

let t: AiHarness | null = null
afterEach(async () => {
  await t?.ai.close()
  await t?.h.close()
  t = null
})

const job = (spaceId: string, images: string[], options?: unknown) =>
  ({ feature: 'PHOTO', source: { kind: 'space', spaceId, images }, ...(options !== undefined && { options }) })

type Params = { system: unknown; messages: { content: { type: string; text?: string }[] }[] }
const lastText = (params: Params) => params.messages[0]!.content.filter((c) => c.type === 'text').at(-1)!.text!

describe('사진 색 작업(M4-9)', () => {
  it('운영 서버의 기능 표에 PHOTO가 있다', () => {
    expect(SERVER_AI_FEATURES.map((f) => f.name)).toContain('PHOTO')
  })

  it('사진 한 장에 요청 하나다. 두 장이나 옵션은 받지 않는다', async () => {
    t = await startAi({ transport: answeringTransport(), features: [photoFeature] })
    const f = await fixture(t.h)
    const upload = async (seed: number) => (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: bigPng(300, 200, seed), contentType: 'image/png' })).data.id as string
    const a = await upload(1)
    const b = await upload(2)
    expect((await f.owner.request('POST', '/api/ai/estimate', { json: job(f.spaceId, [a, b]) })).data).toMatchObject({ error: 'IMAGE_COUNT' })
    expect((await f.owner.request('POST', '/api/ai/estimate', { json: job(f.spaceId, [a], { roomId: 'r' }) })).data).toMatchObject({ error: 'BAD_OPTIONS' })
  })

  it('줄여 보낸 크기를 지시문에 적고, 영역은 보낸 크기 좌표로 보낸 크기·원래 크기·해시와 함께 돌려준다. 같은 사진은 다시 부르지 않는다', async () => {
    const transport = answeringTransport()
    const inner = transport.createMessage
    transport.createMessage = async (params, options) => {
      const size = /(\d+)×(\d+) 픽셀/.exec(lastText(params as unknown as Params))!
      const reply = await inner(params, options)
      const body = syntheticRoomRegions({ width: Number(size[1]), height: Number(size[2]) })
      return { ...reply, content: [{ type: 'text', text: JSON.stringify(body), citations: null }] } as typeof reply
    }
    t = await startAi({ transport, features: [photoFeature] })
    const f = await fixture(t.h)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: bigPng(4000, 3000, 3), contentType: 'image/png' })).data.id as string
    const estimate = await f.owner.request('POST', '/api/ai/estimate', { json: job(f.spaceId, [image]) })
    expect(estimate.status).toBe(200)
    expect(estimate.data.typicalUsd).toBeGreaterThan(0)
    expect(estimate.data.typicalUsd).toBeLessThan(estimate.data.maxUsd)
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: job(f.spaceId, [image]) })
    expect(created.status).toBe(202)
    await t.ai.idle()
    const done = (await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job
    expect(done.state).toBe('done')
    const result = done.result as PhotoJobResult
    expect(result.version).toBe(photoRequestSpec.version)
    expect(result.original).toEqual({ width: 4000, height: 3000 })
    expect(Math.max(result.image.width, result.image.height)).toBeLessThan(4000)
    expect(image.startsWith(result.hash)).toBe(true)
    expect(result.response).toEqual(syntheticRoomRegions(result.image))
    const params = transport.sent[0] as Params
    expect(params.system).toEqual([expect.objectContaining({ type: 'text', text: photoRequestSpec.system })])
    expect(lastText(params)).toContain(`${result.image.width}×${result.image.height} 픽셀`)

    // 같은 사진을 다시 보내면 비용 없이 같은 결과다(사진을 더 붙이고 다시 제안할 때).
    const again = await f.owner.request('POST', '/api/ai/estimate', { json: job(f.spaceId, [image]) })
    expect(again.data).toMatchObject({ reuse: true, maxUsd: 0 })
    const reused = await f.owner.request('POST', '/api/ai/jobs', { json: job(f.spaceId, [image]) })
    expect(reused.data.job).toMatchObject({ state: 'done', reused: true, costUsd: 0 })
    expect((await f.owner.get(`/api/ai/jobs/${reused.data.job.id}`)).data.job.result).toEqual(result)
    expect(transport.sent).toHaveLength(1)
  })

  it('사진에서 너무 먼 좌표를 짚은 응답은 받지 않는다', async () => {
    const far = { surfaces: [{ surface: 'floor', polygon: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 0, y: 10 }], confidence: 0.9 }], excludes: [] }
    t = await startAi({ transport: answeringTransport(far), features: [photoFeature], runner: { sleep: async () => {} } })
    const f = await fixture(t.h)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: bigPng(400, 300, 4), contentType: 'image/png' })).data.id as string
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: job(f.spaceId, [image]) })
    await t.ai.idle()
    expect((await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job).toMatchObject({ state: 'failed', error: { code: 'AI_FORMAT' } })
  })

  it('개발 설정의 가짜 전송은 PHOTO에 보낸 크기에 맞는 합성 방 사진의 영역을 답한다', async () => {
    t = await startAi({ transport: echoTransport(), features: [...SERVER_AI_FEATURES] })
    const f = await fixture(t.h)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: bigPng(900, 600, 5), contentType: 'image/png' })).data.id as string
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: job(f.spaceId, [image]) })
    await t.ai.idle()
    const done = (await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job
    expect(done.state).toBe('done')
    expect(done.result.response).toEqual(syntheticRoomRegions({ width: 900, height: 600 }))
  })
})
