// 기능을 모르는 일반 실행 함수. 명세(지시문, 이미지, 스키마, 최대 출력)를 받아
// 검사를 통과한 결과나 구분되는 실패를 돌려준다. 실패해도 그때까지 쓴 토큰과 비용을 함께 돌려준다.

import Anthropic from '@anthropic-ai/sdk'
// 로그인 자격 오류 종류. SDK가 최상위에서 내보내지 않아 하위 경로로 가져온다(SDK를 올리면 자리를 확인한다).
import { WorkloadIdentityError } from '@anthropic-ai/sdk/lib/credentials/types'
import type { z } from 'zod'
import type { AiErrorDetail, AiErrorKind, LimitReason } from './errors.ts'
import { fitsImageLimits, fitImageSize, readImageInfo, type AiImageMediaType, type ImageSize } from './images.ts'
import { imageLimitsFor } from './models.ts'
import { costMicroUsd, maxCallCostMicroUsd, priceFor, type PriceTable, type UsageSegment } from './prices.ts'
import { SchemaConversionError, toOutputFormat, type OutputFormat } from './schema.ts'
import { ResponseInterruptedError, type AiTransport, type CountTokensParams, type MessageParams } from './transport.ts'

export type AiEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AiImageInput {
  readonly mediaType: AiImageMediaType
  /** 모델 한도 안으로 이미 줄인 바이트(fitImageSize). 메타데이터는 서버가 이미 지웠다 */
  readonly data: Uint8Array
}

export interface AiCheckContext {
  /** 보낸 이미지들의 실제 크기(바이트에서 읽음). 픽셀 좌표 범위 검사에 쓴다 */
  readonly images: readonly ImageSize[]
}

/** 기능 모듈의 요청 명세를 입력에 적용해 만든, 보낼 요청 하나. */
export interface AiRequest<T> {
  /** 기록용 기능 이름. 이 패키지는 뜻을 모른다 */
  readonly feature: string
  readonly system: string
  /** 이미지 뒤에 붙는 사용자 글 */
  readonly text: string
  readonly images: readonly AiImageInput[]
  /** 응답 스키마. 구조화 출력으로 보내고, 받은 뒤 이것으로 다시 검사한다 */
  readonly schema: z.ZodType<T>
  /** 범위 검사(픽셀 좌표가 이미지 안인지, 길이 한도 등). 문제 목록을 돌려준다. 비면 통과 */
  readonly check?: (value: T, context: AiCheckContext) => readonly string[]
  /** 최대 출력 토큰(생각 토큰 포함). 최대 비용 계산의 기준이다 */
  readonly maxOutputTokens: number
  /** 생략하면 모델 기본값 */
  readonly effort?: AiEffort
  /** 지시문을 프롬프트 캐시에 쓴다. 짧은 지시문은 캐시되지 않고, 쓸 때는 입력 단가가 1.25배라 기본은 끈다 */
  readonly cacheSystem?: boolean
}

export interface AiRunOptions {
  readonly model: string
  readonly signal?: AbortSignal
}

export interface AiRunBase {
  readonly model: string
  /** 실제로 보낸 호출 수(재시도 포함) */
  readonly calls: number
  /** 응답을 받은 호출의 사용량. 거절·형식 불일치 응답도 요금이 나가므로 들어간다 */
  readonly usage: readonly UsageSegment[]
  readonly costMicroUsd: number
  /**
   * 응답을 받지 못한 채 끊은 호출이 있어 실제 비용이 usage보다 클 수 있다(취소, 시간 초과, 스트림 중 끊김).
   * 서버는 이때 예약을 바로 돌려주지 말고 안내해야 한다.
   */
  readonly uncertainCost: boolean
  readonly requestIds: readonly string[]
}

export interface AiSuccess<T> extends AiRunBase {
  readonly ok: true
  readonly value: T
}

export interface AiFailure extends AiRunBase {
  readonly ok: false
  readonly error: AiErrorDetail
}

export type AiRunResult<T> = AiSuccess<T> | AiFailure

export interface AiLogEvent {
  readonly feature: string
  readonly model: string
  readonly call: number
  readonly outcome: 'ok' | AiErrorKind
  readonly status?: number
  readonly requestId?: string
  readonly retryInMs?: number
}

export interface AiRunnerOptions {
  /** null이면 키가 없는 것이다. 모든 실행이 'no-key'로 끝나고 네트워크를 쓰지 않는다 */
  readonly transport: AiTransport | null
  readonly prices: PriceTable
  /** 일시적 오류의 최대 재시도 횟수. 기본 3 */
  readonly maxRetries?: number
  /** 형식 불일치일 때 다시 요청하는 횟수. 기본 1 */
  readonly formatRetries?: number
  /** 호출 한 번의 제한 시간. 기본 5분 */
  readonly callTimeoutMs?: number
  /** retry-after가 이보다 길면 기다리지 않고 실패로 돌려준다. 기본 60초 */
  readonly maxRetryWaitMs?: number
  /** 시험에서 바꾼다 */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly random?: () => number
  /** 기록. 키, 지시문, 이미지, 응답 내용은 넘기지 않는다 */
  readonly log?: (event: AiLogEvent) => void
}

export interface AiRunner {
  run<T>(request: AiRequest<T>, options: AiRunOptions): Promise<AiRunResult<T>>
  /** 입력 토큰을 API로 센다(무료). 키가 없거나 실패하면 오류 내용을 돌려준다 */
  countInputTokens<T>(request: AiRequest<T>, options: AiRunOptions): Promise<{ readonly ok: true; readonly inputTokens: number } | { readonly ok: false; readonly error: AiErrorDetail }>
  /**
   * 한 번의 실행(run)이 낼 수 있는 최대 비용. 형식 불일치 재요청까지 넣는다.
   * 다시 보내는 일시적 오류(429, 5xx, 응답 전 연결 실패)는 응답을 만들지 않아 요금이 없으므로 넣지 않는다.
   * 응답이 시작된 뒤 끊긴 호출은 다시 보내지 않으므로 이 상한을 넘지 않는다.
   */
  maxRunCostMicroUsd(input: { readonly model: string; readonly inputTokens: number; readonly maxOutputTokens: number; readonly cacheSystem?: boolean }): number
}

const ONE_RETRY_WAIT_CAP_MS = 8_000

export function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

class Cancelled extends Error {}
class TimedOut extends Error {}

interface Prepared {
  readonly params: MessageParams
  readonly sizes: readonly ImageSize[]
}

function toBase64(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')
}

// 공식 문서 Vision: 이미지 하나 base64 10MB, 21장 이상이면 장마다 더 엄격한 한도.
// 문서는 '10 MB'라고만 적는다. 1MB = 10^6바이트로 보수적으로 잡는다.
const MAX_IMAGE_BASE64_BYTES = 10_000_000
const MAX_IMAGES = 20

function prepare<T>(request: AiRequest<T>, model: string, format: OutputFormat): Prepared | AiErrorDetail {
  if (!(Number.isInteger(request.maxOutputTokens) && request.maxOutputTokens > 0)) {
    return { kind: 'invalid-request', message: '최대 출력 토큰은 1 이상의 정수여야 한다' }
  }
  if (request.images.length > MAX_IMAGES) {
    return { kind: 'invalid-request', message: `이미지는 한 번에 ${MAX_IMAGES}장까지 보낸다` }
  }
  const limits = imageLimitsFor(model)
  const sizes: ImageSize[] = []
  const content: Anthropic.ContentBlockParam[] = []
  const many = request.images.length > 1
  for (const [i, image] of request.images.entries()) {
    const info = readImageInfo(image.data)
    if (!info || info.mediaType !== image.mediaType) {
      return { kind: 'invalid-request', message: `이미지 ${i + 1}의 형식이 PNG나 JPEG가 아니거나 적힌 형식과 다르다` }
    }
    if (!fitsImageLimits(info.width, info.height, limits)) {
      const fit = fitImageSize(info.width, info.height, limits)
      return { kind: 'invalid-request', message: `이미지 ${i + 1}(${info.width}×${info.height})이 모델 한도를 넘는다. ${fit.width}×${fit.height}로 줄여 보낸다` }
    }
    const data = toBase64(image.data)
    if (data.length > MAX_IMAGE_BASE64_BYTES) {
      return { kind: 'invalid-request', message: `이미지 ${i + 1}이 10MB(base64)를 넘는다` }
    }
    sizes.push({ width: info.width, height: info.height })
    // 공식 문서는 여러 장이면 'Image 1:'처럼 이름을 붙이라고 권한다. 지시문이 이 이름으로 가리킨다.
    if (many) content.push({ type: 'text', text: `Image ${i + 1}:` })
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: image.mediaType, data },
      // 서버가 몰래 줄이면 응답 좌표가 보낸 이미지와 어긋난다. 줄이는 대신 거절하게 한다.
      transformations: { oversized_image: 'error' },
    })
  }
  content.push({ type: 'text', text: request.text })
  const system: Anthropic.TextBlockParam[] = [{
    type: 'text',
    text: request.system,
    ...(request.cacheSystem ? { cache_control: { type: 'ephemeral' as const } } : {}),
  }]
  // temperature·top_p·top_k와 thinking은 보내지 않는다. claude-sonnet-5-5는 thinking disabled와
  // budget_tokens를 거절하고, 생략하면 적응형 생각이다. 도구와 미리 채우기도 쓰지 않는다.
  const params: MessageParams = {
    model,
    max_tokens: request.maxOutputTokens,
    system,
    messages: [{ role: 'user', content }],
    output_config: {
      format: { type: 'json_schema', schema: format.schema as Record<string, unknown> },
      ...(request.effort ? { effort: request.effort } : {}),
    },
  }
  return { params, sizes }
}

// 응답이 알려 준 모델이 가격표에 없으면(날짜 붙은 id 등) 요청한 모델 단가로 센다.
// 이미 요금이 난 호출의 결과와 사용량을 잃지 않으려는 것이다. 원래 id는 responseModel에 남긴다.
function billedModel(requested: string, reported: unknown, prices: PriceTable): { model: string; responseModel?: string } {
  if (typeof reported !== 'string' || reported === '' || reported === requested) return { model: requested }
  return priceFor(prices, reported) ? { model: reported } : { model: requested, responseModel: reported }
}

function usageSegments(model: string, message: Anthropic.Message, prices: PriceTable): UsageSegment[] {
  const u = message.usage
  const breakdown = u.cache_creation
  const write1h = breakdown?.ephemeral_1h_input_tokens ?? 0
  const writeTotal = u.cache_creation_input_tokens ?? 0
  const write5m = breakdown ? (breakdown.ephemeral_5m_input_tokens ?? 0) : writeTotal
  // 서버 쪽 대체 모델(fallbacks)을 켜면 usage.iterations에 단계마다 모델과 사용량이 온다.
  // 지금은 켜지 않지만(사용자 결정 전), 켜면 단계마다 그 모델 단가로 장부에 들어가게 미리 나눈다.
  const iterations = (u as unknown as { iterations?: unknown }).iterations
  if (Array.isArray(iterations) && iterations.length > 0) {
    const segments: UsageSegment[] = []
    for (const it of iterations as Array<Record<string, unknown>>) {
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
      const cc = it.cache_creation as { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null | undefined
      const total = num(it.cache_creation_input_tokens)
      segments.push({
        ...billedModel(model, it.model, prices),
        inputTokens: num(it.input_tokens),
        outputTokens: num(it.output_tokens),
        cacheWrite5mTokens: cc ? num(cc.ephemeral_5m_input_tokens) : total,
        cacheWrite1hTokens: cc ? num(cc.ephemeral_1h_input_tokens) : 0,
        cacheReadTokens: num(it.cache_read_input_tokens),
      })
    }
    return segments
  }
  return [{
    ...billedModel(model, message.model, prices),
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheWrite5mTokens: write5m,
    cacheWrite1hTokens: write1h,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
  }]
}

function headerValue(headers: Headers | undefined, name: string): string | null {
  try {
    return headers?.get(name) ?? null
  } catch {
    return null
  }
}

/** retry-after-ms, retry-after(초 또는 HTTP 날짜). 없으면 null */
export function retryAfterMs(headers: Headers | undefined, now = Date.now()): number | null {
  const ms = headerValue(headers, 'retry-after-ms')
  if (ms !== null && /^\d+(\.\d+)?$/.test(ms.trim())) return Math.ceil(Number(ms))
  const value = headerValue(headers, 'retry-after')
  if (value === null) return null
  const trimmed = value.trim()
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.ceil(Number(trimmed) * 1000)
  const date = Date.parse(trimmed)
  return Number.isNaN(date) ? null : Math.max(0, date - now)
}

const SPEND_CODES = new Set([
  'enforced_spend_limit_reached',
  'contract_spend_limit_reached',
  'linked_organization_spend_limit_reached',
])

interface Classified {
  readonly detail: AiErrorDetail
  readonly retryable: boolean
  /** 응답 일부를 받은 뒤 끊겼을 수 있어 요금이 났을 수 있다 */
  readonly uncertainCost: boolean
  readonly requestId?: string
}

/** SDK 오류를 종류로 나눈다. 오류 객체 자체는 밖으로 내보내지 않는다(요청 정보가 딸려 있다). */
export function classifyError(error: unknown): Classified {
  if (error instanceof ResponseInterruptedError) {
    // 응답이 시작된 뒤 끊김: 종류는 원래 오류를 따르되, 요금이 났을 수 있어 다시 보내지 않는다.
    // 다시 보내면 최대 비용(maxRunCostMicroUsd) 계산 밖으로 나간다.
    const inner = classifyError(error.cause)
    return { ...inner, retryable: false, uncertainCost: true }
  }
  if (error instanceof Cancelled || error instanceof Anthropic.APIUserAbortError) {
    return { detail: { kind: 'cancelled', message: '취소했다' }, retryable: false, uncertainCost: true }
  }
  if (error instanceof TimedOut || error instanceof Anthropic.APIConnectionTimeoutError) {
    return { detail: { kind: 'timeout', message: '응답이 제한 시간 안에 오지 않았다' }, retryable: false, uncertainCost: true }
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return { detail: { kind: 'network', message: 'Claude API에 연결하지 못했다' }, retryable: true, uncertainCost: false }
  }
  if (error instanceof Anthropic.CredentialsError || error instanceof WorkloadIdentityError) {
    // 로그인 자격(auth: 'sign-in')을 쓰지 못하면 SDK가 메시지 요청을 만들기 전에 던진다. 프로필이 없으면 CredentialsError,
    // 자격 파일이 없거나 깨졌거나 만료된 토큰의 갱신이 실패하면 WorkloadIdentityError(APIError가 아니다)다.
    // 메시지는 보내지 않았으니 요금이 나지 않았다. '알 수 없는 오류'로 두면 예약한 최대 비용이 '비용 불확실'로 장부에 들어간다.
    // 원래 메시지에는 자격 파일 경로가 들어갈 수 있어 고정 문장만 쓴다.
    return { detail: { kind: 'auth', message: '로그인 자격을 찾지 못했다(ant auth login을 다시 한다)' }, retryable: false, uncertainCost: false }
  }
  if (error instanceof Anthropic.APIError) {
    const status = typeof error.status === 'number' ? error.status : undefined
    const apiType = error.type ?? undefined
    const errorCode = error.errorCode ?? undefined
    const requestId = error.requestID ?? undefined
    const shouldRetry = headerValue(error.headers, 'x-should-retry')
    const after = retryAfterMs(error.headers)
    const base = {
      ...(status !== undefined ? { status } : {}),
      ...(apiType ? { apiType } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...(after !== null ? { retryAfterMs: after } : {}),
    }
    const make = (kind: AiErrorKind, message: string, defaultRetry: boolean, extra: Partial<AiErrorDetail> = {}): Classified => ({
      detail: { kind, message, ...base, ...extra },
      // 헤더가 있으면 상태 코드보다 헤더를 따른다(공식 문서 Retries).
      retryable: shouldRetry === 'true' ? true : shouldRetry === 'false' ? false : defaultRetry,
      uncertainCost: status === undefined,
      ...(requestId ? { requestId } : {}),
    })
    if (errorCode && SPEND_CODES.has(errorCode)) {
      // 지출 상한은 다시 보내도 상한이 풀릴 때까지 실패한다.
      return { ...make('limit', 'Claude API 지출 상한에 닿았다', false, { limitReason: 'spend' as LimitReason }), retryable: false }
    }
    if (status === undefined) {
      // 스트림 중에 온 오류 이벤트. 상태 코드가 없어 error.type으로 나눈다.
      // 응답이 이미 시작된 뒤라 요금이 났을 수 있으므로 헤더와 상관없이 다시 보내지 않는다.
      const streamed = (kind: AiErrorKind, message: string, extra: Partial<AiErrorDetail> = {}): Classified => ({ ...make(kind, message, false, extra), retryable: false, uncertainCost: true })
      if (apiType === 'overloaded_error') return streamed('overloaded', 'Claude API가 과부하다')
      if (apiType === 'rate_limit_error') return streamed('limit', 'Claude API 요청 한도에 닿았다', { limitReason: 'rate' })
      return streamed('server', 'Claude API 응답 중 오류')
    }
    if (status === 401 || status === 403) return make('auth', 'API 키가 틀리거나 권한이 없다', false)
    if (status === 402) return make('limit', 'Claude API 결제 문제로 쓸 수 없다', false, { limitReason: 'billing' })
    if (status === 429) return make('limit', 'Claude API 요청 한도에 닿았다', true, { limitReason: 'rate' })
    if (status === 529 || apiType === 'overloaded_error') return make('overloaded', 'Claude API가 과부하다', true)
    if (status === 408 || status === 409 || status >= 500) return make('server', 'Claude API 서버 오류', true)
    return make('invalid-request', `Claude API가 요청을 거절했다(${status})`, false)
  }
  return { detail: { kind: 'server', message: '알 수 없는 오류' }, retryable: false, uncertainCost: true }
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.slice(0, 20).map((issue) => `${issue.path.map(String).join('.') || '$'}: ${issue.message}`)
}

function textOf(message: Anthropic.Message): string {
  let text = ''
  for (const block of message.content) if (block.type === 'text') text += block.text
  return text
}

export function createAiRunner(options: AiRunnerOptions): AiRunner {
  const maxRetries = options.maxRetries ?? 3
  const formatRetries = options.formatRetries ?? 1
  const callTimeoutMs = options.callTimeoutMs ?? 5 * 60_000
  const maxRetryWaitMs = options.maxRetryWaitMs ?? 60_000
  const sleep = options.sleep ?? defaultSleep
  const random = options.random ?? Math.random
  const log = options.log ?? (() => {})
  const transport = options.transport

  // 한 번의 호출. 사용자 취소·제한 시간이 오면 전송이 끝나기를 기다리지 않고 바로 끝낸다.
  async function callOnce<R>(signal: AbortSignal, send: (s: AbortSignal) => Promise<R>): Promise<R> {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort(new TimedOut()) }, callTimeoutMs)
    const onAbort = () => controller.abort(new Cancelled())
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    try {
      const stopped = new Promise<never>((_, reject) => {
        const fail = () => reject(timedOut ? new TimedOut() : new Cancelled())
        if (controller.signal.aborted) fail()
        else controller.signal.addEventListener('abort', fail, { once: true })
      })
      // 전송이 신호를 무시해도 결과를 버리고 끝난다. 늦게 온 결과는 쓰지 않는다.
      const sent = send(controller.signal)
      sent.catch(() => {})
      return await Promise.race([sent, stopped])
    } catch (e) {
      // 신호로 끊긴 SDK 오류(APIUserAbortError)는 끊은 이유로 바꾼다.
      if (controller.signal.aborted) throw timedOut ? new TimedOut() : new Cancelled()
      throw e
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  function backoffMs(retry: number): number {
    // 0.5초에서 8초까지 지수 간격, 0.75~1배 흔들기(SDK와 같은 범위)
    const base = Math.min(500 * 2 ** retry, ONE_RETRY_WAIT_CAP_MS)
    return Math.round(base * (1 - random() * 0.25))
  }

  async function run<T>(request: AiRequest<T>, runOptions: AiRunOptions): Promise<AiRunResult<T>> {
    const model = runOptions.model
    const signal = runOptions.signal ?? new AbortController().signal
    const usage: UsageSegment[] = []
    const requestIds: string[] = []
    let calls = 0
    let uncertainCost = false
    const base = (): AiRunBase => ({
      model, calls, usage: [...usage], costMicroUsd: costMicroUsd(usage, options.prices), uncertainCost, requestIds: [...requestIds],
    })
    const fail = (error: AiErrorDetail): AiFailure => ({ ok: false, error, ...base() })

    if (!transport) return fail({ kind: 'no-key', message: 'ANTHROPIC_API_KEY가 설정되지 않았다' })
    if (!priceFor(options.prices, model)) return fail({ kind: 'unknown-model', message: `가격표에 없는 모델이라 부르지 않는다: ${model}` })
    if (signal.aborted) return fail({ kind: 'cancelled', message: '취소했다' })

    let format: OutputFormat
    try {
      format = toOutputFormat(request.schema)
    } catch (e) {
      return fail({ kind: 'invalid-request', message: e instanceof SchemaConversionError ? e.message : '응답 스키마 오류' })
    }
    const prepared = prepare(request, model, format)
    if (!('params' in prepared)) return fail(prepared)

    let transientRetries = 0
    let formatAttempts = 0
    for (;;) {
      calls += 1
      let message: Anthropic.Message
      try {
        message = await callOnce(signal, (s) => transport.createMessage(prepared.params, { signal: s, timeoutMs: callTimeoutMs }))
      } catch (e) {
        const c = classifyError(e)
        if (e instanceof ResponseInterruptedError && e.partial) {
          // 끊기기 전까지 받은 사용량(입력 토큰 등)은 장부에 넣는다. 실제는 이보다 클 수 있다(uncertainCost).
          usage.push(...usageSegments(model, e.partial, options.prices))
        }
        if (c.requestId) requestIds.push(c.requestId)
        if (c.uncertainCost) uncertainCost = true
        const wait = c.detail.retryAfterMs ?? backoffMs(transientRetries)
        const willRetry = c.retryable && transientRetries < maxRetries && wait <= maxRetryWaitMs
        log({
          feature: request.feature, model, call: calls, outcome: c.detail.kind,
          ...(c.detail.status !== undefined ? { status: c.detail.status } : {}),
          ...(c.requestId ? { requestId: c.requestId } : {}),
          ...(willRetry ? { retryInMs: wait } : {}),
        })
        if (!willRetry) return fail(c.detail)
        transientRetries += 1
        try {
          await sleep(wait, signal)
        } catch {
          return fail({ kind: 'cancelled', message: '취소했다' })
        }
        if (signal.aborted) return fail({ kind: 'cancelled', message: '취소했다' })
        continue
      }
      // 취소 뒤에 도착한 응답은 버린다. 요금은 났으므로 사용량에는 넣는다.
      usage.push(...usageSegments(model, message, options.prices))
      const requestId = (message as { _request_id?: string | null })._request_id
      if (requestId) requestIds.push(requestId)
      if (signal.aborted) return fail({ kind: 'cancelled', message: '취소했다' })

      const logOutcome = (outcome: AiLogEvent['outcome']) => log({ feature: request.feature, model, call: calls, outcome, ...(requestId ? { requestId } : {}) })
      if (message.stop_reason === 'refusal') {
        logOutcome('refusal')
        return fail({ kind: 'refusal', message: 'Claude가 이 요청을 거절했다', refusalCategory: message.stop_details?.category ?? null })
      }
      if (message.stop_reason === 'max_tokens') {
        logOutcome('output-limit')
        return fail({ kind: 'output-limit', message: '응답이 최대 출력 한도에서 잘렸다' })
      }
      if (message.stop_reason === 'model_context_window_exceeded') {
        logOutcome('invalid-request')
        return fail({ kind: 'invalid-request', message: '입력이 모델의 문맥 한도를 넘었다' })
      }
      // 공식 문서: JSON은 stop_reason이 end_turn일 때만 해석한다.
      let problems: string[]
      if (message.stop_reason !== 'end_turn') {
        problems = [`예상하지 못한 stop_reason: ${String(message.stop_reason)}`]
      } else {
        let raw: unknown
        let parsedJson = true
        try {
          raw = JSON.parse(textOf(message))
        } catch {
          parsedJson = false
        }
        if (!parsedJson) {
          problems = ['응답이 JSON이 아니다']
        } else {
          const parsed = request.schema.safeParse(raw)
          if (!parsed.success) {
            problems = formatIssues(parsed.error)
          } else {
            let checkProblems: readonly string[]
            try {
              checkProblems = request.check ? request.check(parsed.data, { images: prepared.sizes }) : []
            } catch {
              checkProblems = ['범위 검사가 예외를 던졌다']
            }
            if (checkProblems.length === 0) {
              logOutcome('ok')
              return { ok: true, value: parsed.data, ...base() }
            }
            problems = [...checkProblems].slice(0, 20)
          }
        }
      }
      logOutcome('format')
      if (formatAttempts >= formatRetries) {
        return fail({ kind: 'format', message: '응답이 정한 형식이나 범위에 맞지 않는다', formatProblems: problems })
      }
      formatAttempts += 1
    }
  }

  return {
    run,
    async countInputTokens<T>(request: AiRequest<T>, runOptions: AiRunOptions) {
      if (!transport) return { ok: false, error: { kind: 'no-key', message: 'ANTHROPIC_API_KEY가 설정되지 않았다' } }
      const model = runOptions.model
      if (!priceFor(options.prices, model)) return { ok: false, error: { kind: 'unknown-model', message: `가격표에 없는 모델이다: ${model}` } }
      let format: OutputFormat
      try {
        format = toOutputFormat(request.schema)
      } catch (e) {
        return { ok: false, error: { kind: 'invalid-request', message: (e as Error).message } }
      }
      const prepared = prepare(request, model, format)
      if (!('params' in prepared)) return { ok: false, error: prepared }
      const p = prepared.params
      const params: CountTokensParams = {
        model: p.model,
        messages: p.messages,
        ...(p.system !== undefined ? { system: p.system } : {}),
        ...(p.output_config ? { output_config: p.output_config as Anthropic.OutputConfig } : {}),
      }
      try {
        const result = await callOnce(runOptions.signal ?? new AbortController().signal, (s) => transport.countTokens(params, { signal: s, timeoutMs: callTimeoutMs }))
        return { ok: true, inputTokens: result.input_tokens }
      } catch (e) {
        return { ok: false, error: classifyError(e).detail }
      }
    },
    maxRunCostMicroUsd(input) {
      return maxCallCostMicroUsd(input, options.prices) * (1 + formatRetries)
    },
  }
}
