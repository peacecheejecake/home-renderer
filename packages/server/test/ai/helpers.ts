// AI 작업 시험의 도구. 실제 Claude를 부르지 않는다(가짜 전송만 쓴다).
import type { AiTransport } from '@home-renderer/ai'
import { deflateSync } from 'node:zlib'
import { AiFeatureRegistry, type AnyAiFeature } from '../../src/ai/features.ts'
import { loadAiConfig } from '../../src/ai/config.ts'
import { createMemoryAiInputFiles } from '../../src/ai/inputs.ts'
import { aiRoutes } from '../../src/ai/routes.ts'
import { AiService, type AiServiceOptions } from '../../src/ai/service.ts'
import { testPointsFeature } from '../../src/ai/testing.ts'
import type { DiskGate } from '../../src/ops/disk.ts'
import { pngChunk } from '../image-fixtures.ts'
import { startServer, type Harness } from '../helpers.ts'

export const AI_USERS = 'owner,writer,reader,outsider'

export interface AiHarness {
  h: Harness
  ai: AiService
  inputs: ReturnType<typeof createMemoryAiInputFiles>
}

/** AI 경로를 붙인 시험 서버. 기본은 시험 기능 TEST_POINTS와 fixture의 네 사람을 허용한다 */
export async function startAi(options: {
  transport?: AiTransport | null
  env?: Record<string, string>
  features?: readonly AnyAiFeature[]
  limits?: AiServiceOptions['limits']
  disk?: DiskGate
  runner?: AiServiceOptions['runner']
} = {}): Promise<AiHarness> {
  let ai!: AiService
  const inputs = createMemoryAiInputFiles()
  let harness!: Harness
  const h = await startServer({
    withRoutes: (store, now) => {
      ai = new AiService({
        db: store.db, accounts: store,
        // 저장소(이미지)는 startServer 안에서 만들어지므로 늦게 잇는다.
        images: { read: (...args) => harness.storage.images.read(...args), get records() { return harness.storage.images.records } },
        inputs,
        config: loadAiConfig({ HOME_RENDERER_AI_USERS: AI_USERS, ...options.env }),
        loginProvider: 'fake',
        features: new AiFeatureRegistry(options.features ?? [testPointsFeature]),
        transport: options.transport === undefined ? null : options.transport,
        now,
        ...(options.limits ? { limits: options.limits } : {}),
        runner: { sleep: async () => {}, ...options.runner },
      })
      return () => aiRoutes({ ai, ...(options.disk ? { disk: options.disk } : {}) })
    },
  })
  harness = h
  return { h, ai, inputs }
}

/**
 * 실제로 그릴 수 있는 큰 RGB PNG를 빨리 만든다(image-fixtures의 png는 큰 크기에서 느리다).
 * seed로 내용을 바꿔 다른 해시를 만든다.
 */
export function bigPng(width: number, height: number, seed = 0): Buffer {
  const stride = 1 + width * 3
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const row = y * stride
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3
      raw[i] = (x + seed) & 255
      raw[i + 1] = (y * 3 + seed) & 255
      raw[i + 2] = ((x ^ y) + seed * 7) & 255
    }
  }
  const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b }
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    pngChunk('IHDR', Buffer.from([...u32(width), ...u32(height), 8, 2, 0, 0, 0])),
    pngChunk('IDAT', deflateSync(raw, { level: 1 })),
    pngChunk('IEND'),
  ])
}

/** 공간 작업 요청 본문 */
export const spaceJob = (spaceId: string, images: string[], extra: Record<string, unknown> = {}) => ({
  feature: 'TEST_POINTS', source: { kind: 'space', spaceId, images }, ...extra,
})

export const uploadJob = (inputs: string[], extra: Record<string, unknown> = {}) => ({
  feature: 'TEST_POINTS', source: { kind: 'upload', inputs }, ...extra,
})

/** 끝날 때까지 기다리지 않는 전송. 신호로 끊으면 취소 오류를 던진다. called는 불린 횟수 */
export function hangingTransport(): AiTransport & { calls: number; started: Promise<void> } {
  let notify!: () => void
  const started = new Promise<void>((r) => { notify = r })
  const transport = {
    calls: 0,
    started,
    async createMessage(_params: unknown, options: { signal: AbortSignal }) {
      transport.calls++
      notify()
      return await new Promise<never>((_, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    },
    async countTokens() {
      return { input_tokens: 1 }
    },
  }
  return transport as never
}
