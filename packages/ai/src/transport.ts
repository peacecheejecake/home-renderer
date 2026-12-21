// Claude API와 실제로 주고받는 자리. 시험은 이것을 가짜로 바꾼다(testing.ts).
// 재시도는 실행 함수(run.ts)가 직접 한다. 그래서 SDK의 재시도는 끈다(maxRetries: 0).

import Anthropic from '@anthropic-ai/sdk'

export type MessageParams = Anthropic.MessageStreamParams
export type CountTokensParams = Anthropic.MessageCountTokensParams

export interface TransportCallOptions {
  readonly signal: AbortSignal
  /** 이 호출의 제한 시간(ms) */
  readonly timeoutMs: number
}

/**
 * 메시지 한 번 보내기와 토큰 세기. 실패하면 SDK의 오류 객체(Anthropic.APIError 계열)를 던진다.
 * 가짜 구현도 같은 오류 객체를 던져야 실행 함수의 분류가 같게 동작한다.
 */
export interface AiTransport {
  createMessage(params: MessageParams, options: TransportCallOptions): Promise<Anthropic.Message>
  countTokens(params: CountTokensParams, options: TransportCallOptions): Promise<{ readonly input_tokens: number }>
}

/**
 * 응답(200)이 시작된 뒤에 끊긴 호출. 요금이 났을 수 있으므로 실행 함수는 다시 보내지 않고
 * 비용이 확실하지 않다고 표시한다. partial은 끊기기 전까지 받은 메시지(입력 토큰 등)다.
 */
export class ResponseInterruptedError extends Error {
  readonly partial: Anthropic.Message | null
  constructor(cause: unknown, partial: Anthropic.Message | null) {
    super('응답을 받는 도중 끊겼다', { cause })
    this.name = 'ResponseInterruptedError'
    this.partial = partial
  }
}

export interface AnthropicTransportOptions {
  /** 서버 환경 파일의 ANTHROPIC_API_KEY. 비었으면 전송을 만들지 않는다. auth가 'sign-in'이면 주지 않는다 */
  readonly apiKey: string | null | undefined
  /**
   * 자격을 고르는 방법. 기본 'api-key'는 apiKey만 쓴다.
   * 'sign-in'은 M4-1 실측 도구와, 서버에서 HOME_RENDERER_AI_AUTH=sign-in으로 켠 경우(로컬·집 컴퓨터 서버 전용)가 쓴다.
   * 키 대신 SDK가 `ant auth login` 프로필(ANTHROPIC_PROFILE 또는 활성 프로필)에서 자격을 찾게 하고,
   * 환경 변수의 키·토큰은 읽지 않는다. ANTHROPIC_BASE_URL이 있으면 거절한다.
   */
  readonly auth?: 'api-key' | 'sign-in'
  /** 시험에서 주입한다. 없으면 전역 fetch */
  readonly fetch?: typeof globalThis.fetch
  /** 기본 https://api.anthropic.com */
  readonly baseURL?: string
}

export const DEFAULT_BASE_URL = 'https://api.anthropic.com'

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} }

/**
 * 공식 SDK로 만든 전송. 키가 없으면 null을 돌려주고 SDK 객체도 만들지 않는다.
 * SDK는 키를 주지 않으면 환경 변수나 `ant auth login` 프로필을 찾아 쓰므로, 키를 명시하고
 * 다른 자격(authToken)과 주소 환경 변수(ANTHROPIC_BASE_URL)를 막는다. 서버에 다른 자격이 있어도
 * 이 앱의 비용 장부 밖에서 쓰이지 않게 하려는 것이다.
 * auth: 'sign-in'(실측 도구, 로컬·집 컴퓨터 서버)은 키 대신 로그인 프로필을 쓰고 항상 전송을 돌려준다. 프로필이 없으면 첫 요청이 실패한다.
 */
export function createAnthropicTransport(options: AnthropicTransportOptions): AiTransport | null {
  // 주소를 명시하면 SDK는 ANTHROPIC_BASE_URL도 프로필의 base_url도 따르지 않는다.
  const common = {
    baseURL: options.baseURL ?? DEFAULT_BASE_URL,
    maxRetries: 0,
    // SDK 기록에는 요청 내용이 들어갈 수 있다. ANTHROPIC_LOG 환경 변수로도 켜지지 않게 막는다.
    logLevel: 'off',
    logger: silentLogger,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  } as const
  if (options.auth === 'sign-in') {
    // 두 자격이 섞이면 어느 쪽으로 요금이 나는지 흐려진다.
    if (options.apiKey?.trim()) throw new TypeError("auth: 'sign-in'에는 apiKey를 함께 주지 않는다")
    // 프로필 파일에 base_url이 없으면 SDK가 ANTHROPIC_BASE_URL로 채워 토큰 갱신(refresh_token)을 그 주소로 보낸다.
    // 메시지 주소만 고정해서는 막을 수 없으므로 아예 거절한다. 프로필 파일 자체의 base_url은 사용자가 로그인 때 정한 값이라 둔다.
    if (process.env.ANTHROPIC_BASE_URL?.trim()) throw new TypeError("auth: 'sign-in'은 ANTHROPIC_BASE_URL이 있으면 쓰지 않는다")
    // apiKey·authToken을 null로 주면 SDK가 ANTHROPIC_API_KEY·ANTHROPIC_AUTH_TOKEN을 읽지 않고 프로필 자격 사슬로 간다.
    return wrapClient(new Anthropic({ apiKey: null, authToken: null, ...common }))
  }
  const apiKey = options.apiKey?.trim()
  if (!apiKey) return null
  return wrapClient(new Anthropic({ apiKey, authToken: null, ...common }))
}

function wrapClient(client: Anthropic): AiTransport {
  return {
    async createMessage(params, { signal, timeoutMs }) {
      // 출력 한도가 크면 SDK가 비스트리밍 요청을 막고, 긴 요청은 연결이 끊기기 쉬워 스트리밍으로 받는다.
      const stream = client.messages.stream(params, { signal, timeout: timeoutMs, maxRetries: 0 })
      let connected = false
      let snapshot: Anthropic.Message | null = null
      stream.on('connect', () => { connected = true })
      stream.on('streamEvent', (_event, current) => { snapshot = current })
      try {
        return await stream.finalMessage()
      } catch (e) {
        // 200 응답을 받은 뒤의 오류(끊긴 스트림, 스트림 중 오류 이벤트)는 이미 요금이 났을 수 있다.
        // 취소·시간 초과로 끊은 것은 실행 함수가 따로 알아보므로 그대로 둔다.
        if (connected && !signal.aborted) throw new ResponseInterruptedError(e, snapshot ? structuredClone(snapshot) : null)
        throw e
      }
    },
    async countTokens(params, { signal, timeoutMs }) {
      const result = await client.messages.countTokens(params, { signal, timeout: timeoutMs, maxRetries: 0 })
      return { input_tokens: result.input_tokens }
    },
  }
}
