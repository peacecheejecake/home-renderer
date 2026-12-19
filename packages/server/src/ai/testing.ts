// 시험용 가짜 기능과 전송. 실제 Claude를 부르지 않는다. 뒤 task(M4-7 등)의 서버 시험도 이것을 쓴다.
import type { AiTransport } from '@home-renderer/ai'
import { fakeMessage } from '@home-renderer/ai/testing'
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
