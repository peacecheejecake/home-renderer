// 시험용 가짜 기능과 전송. 실제 Claude를 부르지 않는다. 뒤 task(M4-7 등)의 서버 시험도 이것을 쓴다.
import type { AiTransport } from '@home-renderer/ai'
import { fakeMessage } from '@home-renderer/ai/testing'
import { floorplanRequestSpec } from '@home-renderer/floorplan/recognition'
import { syntheticFloorplanResponse } from '@home-renderer/floorplan/testing'
import { photoRequestSpec } from '@home-renderer/photo-analysis'
import { syntheticRoomRegions } from '@home-renderer/photo-analysis/testing'
import { z } from 'zod'
import { defineAiFeature } from './features.ts'

const pointsSchema = z.object({ points: z.array(z.object({ x: z.number(), y: z.number(), label: z.string() })) })

/**
 * 시험 기능 TEST_POINTS: 이미지에서 점을 찾는다고 가정한다. 범위 검사는 보낸 이미지 기준이고,
 * finish가 원래 이미지 좌표로 되돌린다(서버가 줄여 보낸 배율을 쓰는지 시험한다).
 */
export const testPointsFeature = defineAiFeature({
  name: 'TEST_POINTS',
  promptVersion: 1,
  schemaVersion: 1,
  minImages: 1,
  maxImages: 4,
  options: z.strictObject({ label: z.string().max(40).optional() }),
  schema: pointsSchema,
  maxOutputTokens: 2000,
  typicalOutputTokens: 500,
  prompt: (options) => ({ system: '시험 지시문', text: `점을 찾아라${options.label ? `: ${options.label}` : ''}` }),
  check: (value, { images }) => value.points
    .filter((p) => p.x < 0 || p.y < 0 || p.x > images[0]!.width || p.y > images[0]!.height)
    .map((p) => `${p.label}: 이미지 밖`),
  finish: (value, { images }) => ({
    points: value.points.map((p) => ({ ...p, x: p.x * images[0]!.scale.x, y: p.y * images[0]!.scale.y })),
    sent: images.map((i) => i.sent),
  }),
})

/** 언제나 같은 답을 하는 전송. 받은 요청을 sent에 모은다 */
export function answeringTransport(body: unknown = { points: [{ x: 1, y: 1, label: 'a' }] }, usage = { input_tokens: 1000, output_tokens: 100 }): AiTransport & { sent: unknown[] } {
  const sent: unknown[] = []
  return {
    sent,
    async createMessage(params) {
      sent.push(params)
      return fakeMessage({ body, usage })
    },
    async countTokens() {
      return { input_tokens: 1000 }
    },
  }
}

const suggestOptions = z.strictObject({
  /** 돌려받을 항목(JSON 글). 앱이 장면 제안의 초안으로 읽는다 */
  items: z.array(z.string().max(4000)).max(50),
  /** 이만큼 늦게 답한다(ms). 진행·취소 시험 */
  waitMs: z.number().int().min(0).max(120_000).optional(),
  /** refusal: 거절(다시 시도 안 됨), format: 읽을 수 없는 답(다시 시도 가능) */
  fail: z.enum(['refusal', 'format']).optional(),
})

/**
 * 시험 기능 TEST_SUGGEST: 앱의 AI 공통 화면 시험(M4-5)이 쓴다. 옵션의 items를 그대로 돌려받는다(echoTransport).
 * 기능을 모르는 공통 흐름(비용 확인, 전송 동의, 진행·취소·다시 시도, 제안 목록)을 실제 Claude 없이 돌린다.
 */
export const testSuggestFeature = defineAiFeature({
  name: 'TEST_SUGGEST',
  promptVersion: 1,
  schemaVersion: 1,
  minImages: 1,
  maxImages: 4,
  options: suggestOptions,
  schema: z.object({ items: z.array(z.string()) }),
  maxOutputTokens: 4000,
  typicalOutputTokens: 800,
  prompt: (options) => ({ system: '시험 제안', text: JSON.stringify(options) }),
})

/** 개발 설정의 가짜 AI(HOME_RENDERER_AI_FAKE=1)가 등록하는 시험 기능 */
export const TEST_AI_FEATURES = [testPointsFeature, testSuggestFeature] as const

const waitFor = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason)
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', stop)
    resolve()
  }, ms)
  const stop = () => {
    clearTimeout(timer)
    reject(signal.reason)
  }
  signal.addEventListener('abort', stop, { once: true })
})

const systemText = (system: unknown) => typeof system === 'string' ? system
  : Array.isArray(system) ? system.map((b: { text?: unknown }) => (typeof b.text === 'string' ? b.text : '')).join('') : ''

/** 지시문 뒤의 글에 적힌 보낸 이미지 크기 */
function sentSize(text: string) {
  const size = /(\d+)×(\d+) 픽셀/.exec(text)
  return size ? { width: Number(size[1]), height: Number(size[2]) } : null
}

/** 평면도 인식(FLOORPLAN) 요청이면 보낸 이미지 크기에 맞춘 가짜 응답. 크기는 지시문 뒤의 글에서 읽는다. */
function floorplanAnswer(system: unknown, text: string) {
  if (systemText(system) !== floorplanRequestSpec.system) return null
  const size = sentSize(text)
  return size ? syntheticFloorplanResponse(size) : null
}

/**
 * 사진 색(PHOTO) 요청이면 보낸 크기에 맞춘 합성 방 사진(photo-analysis/testing)의 참 영역.
 * 앱 시험은 같은 합성 사진을 올리므로 계산한 색이 그 사진의 참 색에 가깝다.
 */
function photoAnswer(system: unknown, text: string) {
  if (systemText(system) !== photoRequestSpec.system) return null
  const size = sentSize(text)
  return size ? syntheticRoomRegions(size) : null
}

/**
 * 받은 요청의 마지막 글(지시문 뒤의 글)을 보고 답하는 전송. 바깥으로 요청하지 않는다.
 * TEST_SUGGEST는 옵션을 읽어 items를 그대로 돌려주고, FLOORPLAN에는 시험용 평면도 응답을, PHOTO에는 합성 방 사진의 영역을,
 * 그 밖의 기능에는 TEST_POINTS의 답을 준다.
 */
export function echoTransport(): AiTransport {
  return {
    async createMessage(params, { signal }) {
      const content = params.messages.at(-1)?.content
      const last = Array.isArray(content) ? content.filter((b) => b.type === 'text').at(-1) : undefined
      const text = last && 'text' in last ? last.text : ''
      const floorplan = floorplanAnswer(params.system, text)
      if (floorplan) return fakeMessage({ body: floorplan, usage: { input_tokens: 1800, output_tokens: 2500 } })
      const photo = photoAnswer(params.system, text)
      if (photo) return fakeMessage({ body: photo, usage: { input_tokens: 1600, output_tokens: 900 } })
      const parsed = suggestOptions.safeParse((() => {
        try { return JSON.parse(text) as unknown } catch { return null }
      })())
      if (!parsed.success) return fakeMessage({ body: { points: [{ x: 1, y: 1, label: 'a' }] } })
      if (parsed.data.waitMs) await waitFor(parsed.data.waitMs, signal)
      if (parsed.data.fail === 'refusal') return fakeMessage({ stopReason: 'refusal' })
      if (parsed.data.fail === 'format') return fakeMessage({ text: '읽을 수 없는 답' })
      return fakeMessage({ body: { items: parsed.data.items }, usage: { input_tokens: 1200, output_tokens: 300 } })
    },
    async countTokens() {
      return { input_tokens: 1200 }
    },
  }
}
