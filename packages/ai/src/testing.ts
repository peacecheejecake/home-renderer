// 시험용 가짜 클라이언트. 서버(M4-3)와 기능 모듈 시험도 이것으로 실제 호출 없이 돈다.

import Anthropic from '@anthropic-ai/sdk'
import type { AiTransport, CountTokensParams, MessageParams, TransportCallOptions } from './transport.ts'

export interface FakeUsage {
  readonly input_tokens?: number
  readonly output_tokens?: number
  readonly cache_creation_input_tokens?: number
  readonly cache_read_input_tokens?: number
  readonly cache_creation?: { readonly ephemeral_5m_input_tokens: number; readonly ephemeral_1h_input_tokens: number } | null
}

export interface FakeMessageInput {
  /** 응답 본문. 객체면 JSON으로 바꾼다 */
  readonly body?: unknown
  readonly text?: string
  readonly stopReason?: Anthropic.StopReason
  readonly refusalCategory?: string | null
  readonly usage?: FakeUsage
  readonly model?: string
  readonly requestId?: string
}

/** API가 돌려주는 모양의 메시지 */
export function fakeMessage(input: FakeMessageInput = {}): Anthropic.Message {
  const text = input.text ?? (input.body === undefined ? '' : JSON.stringify(input.body))
  const stop = input.stopReason ?? 'end_turn'
  const message = {
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model: input.model ?? 'claude-sonnet-5-5',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: stop,
    stop_sequence: null,
    stop_details: stop === 'refusal'
      ? { type: 'refusal', category: input.refusalCategory ?? null, explanation: null }
      : null,
    container: null,
    usage: {
      input_tokens: input.usage?.input_tokens ?? 100,
      output_tokens: input.usage?.output_tokens ?? 50,
      cache_creation_input_tokens: input.usage?.cache_creation_input_tokens ?? 0,
      cache_read_input_tokens: input.usage?.cache_read_input_tokens ?? 0,
      cache_creation: input.usage?.cache_creation ?? null,
      inference_geo: null,
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: 'standard',
      speed: null,
    },
  } as unknown as Anthropic.Message
  if (input.requestId) Object.defineProperty(message, '_request_id', { value: input.requestId, enumerable: false })
  return message
}

/** API 오류 응답과 같은 SDK 오류 객체 */
export function fakeApiError(status: number, input: { readonly type?: string; readonly errorCode?: string; readonly headers?: Record<string, string> } = {}): Anthropic.APIError {
  const body = {
    type: 'error',
    error: {
      type: input.type ?? (status === 429 ? 'rate_limit_error' : status === 529 ? 'overloaded_error' : status >= 500 ? 'api_error' : 'invalid_request_error'),
      message: 'fake',
      ...(input.errorCode ? { details: { error_code: input.errorCode } } : {}),
    },
  }
  return Anthropic.APIError.generate(status, body, undefined, new Headers(input.headers ?? {}))
}

export type FakeStep =
  | Anthropic.Message
  | Error
  /** 신호가 올 때까지 끝나지 않는 호출(취소·시간 초과 시험) */
  | 'hang'
  /** 신호를 무시하고 주어진 ms 뒤에 응답(늦게 온 결과를 버리는지 시험) */
  | { readonly lateMs: number; readonly message: Anthropic.Message }

export interface FakeTransport extends AiTransport {
  /** 받은 요청 파라미터(순서대로) */
  readonly sent: MessageParams[]
  readonly counted: CountTokensParams[]
}

/** 정해 둔 순서대로 응답하는 가짜 전송. 순서가 다 떨어지면 시험을 실패시키는 오류를 던진다 */
export function createFakeTransport(steps: readonly FakeStep[], countResult = 1000): FakeTransport {
  const queue = [...steps]
  const sent: MessageParams[] = []
  const counted: CountTokensParams[] = []
  return {
    sent,
    counted,
    async createMessage(params: MessageParams, options: TransportCallOptions) {
      sent.push(structuredClone(params))
      const step = queue.shift()
      if (step === undefined) throw new Error('가짜 전송: 준비한 응답보다 많이 불렸다')
      if (step === 'hang') {
        return await new Promise<never>((_, reject) => {
          options.signal.addEventListener('abort', () => reject(new Anthropic.APIUserAbortError()), { once: true })
        })
      }
      if (step instanceof Error) throw step
      if ('lateMs' in step) {
        await new Promise((r) => setTimeout(r, step.lateMs))
        return step.message
      }
      return step
    },
    async countTokens(params: CountTokensParams) {
      counted.push(structuredClone(params))
      return { input_tokens: countResult }
    },
  }
}

/** 기다리지 않는 sleep. 기다린 시간을 기록한다 */
export function instantSleep(record: number[] = []): (ms: number, signal: AbortSignal) => Promise<void> {
  return async (ms, signal) => {
    if (signal.aborted) throw signal.reason
    record.push(ms)
  }
}
