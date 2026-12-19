import { afterEach, describe, expect, it } from 'vitest'
import { floorplanRequestSpec } from '@home-renderer/floorplan/recognition'
import { syntheticFloorplanResponse } from '@home-renderer/floorplan/testing'
import { floorplanFeature } from '../../src/ai/floorplan.ts'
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

const job = (spaceId: string, image: string) => ({ feature: 'FLOORPLAN', source: { kind: 'space', spaceId, images: [image] } })

type Params = { system: unknown; messages: { content: { type: string; text?: string }[] }[] }
const lastText = (params: Params) => params.messages[0]!.content.filter((c) => c.type === 'text').at(-1)!.text!

describe('평면도 인식 작업(M4-7)', () => {
  it('운영 서버의 기능 표에 FLOORPLAN이 있다', () => {
    expect(SERVER_AI_FEATURES.map((f) => f.name)).toContain('FLOORPLAN')
  })

  it('줄여 보낸 크기를 지시문에 적고, 결과는 보낸 크기와 원래 크기, 이미지 해시와 함께 돌려준다', async () => {
    const sent = (size: { width: number; height: number }) => syntheticFloorplanResponse(size)
    // 보낸 크기를 아직 모르므로 받은 요청의 글에서 읽어 답한다(가짜 전송과 같은 방법).
    const transport = answeringTransport()
    const inner = transport.createMessage
    transport.createMessage = async (params, options) => {
      const size = /(\d+)×(\d+) 픽셀/.exec(lastText(params as unknown as Params))!
      const reply = await inner(params, options)
      const body = sent({ width: Number(size[1]), height: Number(size[2]) })
      return { ...reply, content: [{ type: 'text', text: JSON.stringify(body), citations: null }] } as typeof reply
    }
    t = await startAi({ transport, features: [floorplanFeature] })
    const f = await fixture(t.h)
    const bytes = bigPng(4000, 3000, 3)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: bytes, contentType: 'image/png' })).data.id as string
    const estimate = await f.owner.request('POST', '/api/ai/estimate', { json: job(f.spaceId, image) })
    expect(estimate.status).toBe(200)
    expect(estimate.data.typicalUsd).toBeGreaterThan(0)
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: job(f.spaceId, image) })
    expect(created.status).toBe(202)
    await t.ai.idle()
    const done = (await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job
    expect(done.state).toBe('done')
    const result = done.result as { version: number; image: { width: number; height: number }; original: unknown; hash: string; response: unknown }
    expect(result.version).toBe(floorplanRequestSpec.version)
    expect(result.original).toEqual({ width: 4000, height: 3000 })
    expect(Math.max(result.image.width, result.image.height)).toBeLessThan(4000)
    expect(image.startsWith(result.hash)).toBe(true)
    // 지시문 뒤의 글은 보낸 이미지의 크기를 적는다.
    const params = transport.sent[0] as Params
    expect(params.system).toEqual([expect.objectContaining({ type: 'text', text: floorplanRequestSpec.system })])
    expect(lastText(params)).toContain(`${result.image.width}×${result.image.height} 픽셀`)
    expect(floorplanRequestSpec.parse(result.response, result.image)).toMatchObject({ ok: true })
  })

  it('보낸 이미지 밖을 가리키는 응답은 받지 않는다', async () => {
    const outside = syntheticFloorplanResponse({ width: 4000, height: 3000 })
    t = await startAi({ transport: answeringTransport(outside), features: [floorplanFeature], runner: { sleep: async () => {} } })
    const f = await fixture(t.h)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: bigPng(400, 300, 4), contentType: 'image/png' })).data.id as string
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: job(f.spaceId, image) })
    await t.ai.idle()
    expect((await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job).toMatchObject({ state: 'failed', error: { code: 'AI_FORMAT' } })
  })

  it('개발 설정의 가짜 전송은 FLOORPLAN에 보낸 크기에 맞는 시험 평면도를 답한다', async () => {
    t = await startAi({ transport: echoTransport(), features: [...SERVER_AI_FEATURES] })
    const f = await fixture(t.h)
    const image = (await f.owner.request('POST', `/api/spaces/${f.spaceId}/images`, { body: bigPng(900, 600, 5), contentType: 'image/png' })).data.id as string
    const created = await f.owner.request('POST', '/api/ai/jobs', { json: job(f.spaceId, image) })
    await t.ai.idle()
    const done = (await f.owner.get(`/api/ai/jobs/${created.data.job.id}`)).data.job
    expect(done.state).toBe('done')
    expect(done.result.response).toEqual(syntheticFloorplanResponse({ width: 900, height: 600 }))
  })
})
