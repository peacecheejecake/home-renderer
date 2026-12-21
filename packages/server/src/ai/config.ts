import { DEFAULT_PRICE_TABLE, modelEnvName, parsePriceTable, priceFor, type PriceTable } from '@home-renderer/ai'
import { readFileSync } from 'node:fs'
import { ConfigError } from '../config.ts'

/**
 * 서버 AI 설정(M4-3, 계획 2.1·2.10). 다른 설정과 따로 읽어 AI 설정이 틀려도 원인이 바로 보이게 한다.
 * - ANTHROPIC_API_KEY ★: 없으면 AI 경로가 AI_DISABLED로 답하고 서버의 다른 기능은 그대로다.
 * - HOME_RENDERER_AI_AUTH: 자격. 기본 api-key(위 키만 쓴다). sign-in이면 키 대신 `ant auth login` 로그인 자격을 쓴다(사용자 결정:
 *   로컬·집 컴퓨터 서버에서만). 키와 함께 쓸 수 없고, ANTHROPIC_BASE_URL이 있거나 macOS가 아니면 받지 않는다.
 * - HOME_RENDERER_AI_USERS: AI를 쓸 수 있는 사람의 로그인 sub(쉼표로 여럿). 비면 아무도 쓸 수 없다(사용자 결정: 운영자가 정한 목록).
 * - HOME_RENDERER_AI_MONTHLY_USD, HOME_RENDERER_AI_USER_MONTHLY_USD: 월 상한(서버 전체, 사람마다). 기본 10, 3(M4-1 실측 뒤 사용자 결정).
 * - HOME_RENDERER_AI_MODEL_<기능>: 기능별 모델. 가격표에 있는 모델만 받는다.
 * - HOME_RENDERER_AI_PRICE_FILE: 가격표 JSON 파일. 없으면 ai 패키지의 처음 값.
 * - HOME_RENDERER_AI_KRW_PER_USD: 원화 참고 표시의 환율. 없으면 원화를 보이지 않는다.
 */
export type AiAuth = 'api-key' | 'sign-in'

export interface AiConfig {
  /** 자격을 고르는 방법. 'sign-in'이면 apiKey는 늘 null이다 */
  readonly auth: AiAuth
  /** 비밀값. 기록과 오류 문장에 넣지 않는다 */
  readonly apiKey: string | null
  readonly users: readonly string[]
  readonly monthlyMicroUsd: number
  readonly userMonthlyMicroUsd: number
  readonly prices: PriceTable
  /** HOME_RENDERER_AI_MODEL_* 값만 모은 것(modelFor에 넘긴다) */
  readonly modelEnv: Readonly<Record<string, string>>
  readonly krwPerUsd: number | null
}

/** M4-1 실측(sonnet 한 사람 한 달 보통 약 $1.3, 많을 때 약 $2.1)에 작업마다 최대 비용을 먼저 예약하는 몫을 더한 값. 허용 사용자 3명까지 가정 */
export const DEFAULT_MONTHLY_USD = 10
export const DEFAULT_USER_MONTHLY_USD = 3

/**
 * 로그인 자격을 받는 운영체제. 로컬 실행과 집 컴퓨터 서버(docs/operations.md 9장)는 macOS이고 바깥 운영 서버(Lightsail)는 Ubuntu다.
 * 서버는 자기가 어느 기기인지 알 수 없으므로, 환경 파일을 운영 서버로 옮겨도 로그인 자격이 켜지지 않게 이것으로 막는다.
 */
const SIGN_IN_PLATFORMS: readonly NodeJS.Platform[] = ['darwin']

function aiAuth(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): AiAuth {
  const value = env.HOME_RENDERER_AI_AUTH?.trim()
  if (value === undefined || value === '' || value === 'api-key') return 'api-key'
  if (value !== 'sign-in') throw new ConfigError('HOME_RENDERER_AI_AUTH는 api-key 또는 sign-in이다')
  if (!SIGN_IN_PLATFORMS.includes(platform)) {
    throw new ConfigError('HOME_RENDERER_AI_AUTH=sign-in은 로컬·집 컴퓨터(macOS) 서버에서만 쓴다. 바깥 운영 서버는 ANTHROPIC_API_KEY를 쓴다')
  }
  // 두 자격이 섞이면 어느 계정으로 요금이 나는지 흐려진다(전송도 같은 이유로 거절한다).
  if (env.ANTHROPIC_API_KEY?.trim()) throw new ConfigError('HOME_RENDERER_AI_AUTH=sign-in이면 ANTHROPIC_API_KEY를 함께 두지 않는다')
  // 전송이 시작 때 TypeError로 거절하는 것을 설정 오류로 먼저 알린다(토큰 갱신이 그 주소로 갈 수 있다).
  if (env.ANTHROPIC_BASE_URL?.trim()) throw new ConfigError('HOME_RENDERER_AI_AUTH=sign-in은 ANTHROPIC_BASE_URL이 있으면 쓰지 않는다')
  return 'sign-in'
}

/** 설정에 맞는 전송 옵션(createAnthropicTransport에 넘긴다). 'sign-in'이면 SDK가 로그인 프로필에서 자격을 찾는다 */
export function aiTransportOptions(config: Pick<AiConfig, 'auth' | 'apiKey'>): { apiKey: string | null; auth: AiAuth } {
  return config.auth === 'sign-in' ? { apiKey: null, auth: 'sign-in' } : { apiKey: config.apiKey, auth: 'api-key' }
}

/** 서버 시작 기록의 AI 상태. 자격 값은 넣지 않는다 */
export function aiState(config: Pick<AiConfig, 'auth' | 'apiKey'>): 'on' | 'sign-in' | 'off' {
  return config.auth === 'sign-in' ? 'sign-in' : config.apiKey ? 'on' : 'off'
}

/** 달러 설정값을 마이크로달러 정수로. 0 이상 10000 이하, 소수 둘째 자리까지 */
function usd(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined || value.trim() === '') return Math.round(fallback * 1_000_000)
  const text = value.trim()
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text) || Number(text) > 10_000) throw new ConfigError(`${name}는 0~10000 사이의 달러 금액이다(예: 5 또는 2.50)`)
  return Math.round(Number(text) * 1_000_000)
}

export function loadAiConfig(
  env: Readonly<Record<string, string | undefined>>,
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
  platform: NodeJS.Platform = process.platform,
): AiConfig {
  const auth = aiAuth(env, platform)
  const key = auth === 'api-key' ? env.ANTHROPIC_API_KEY?.trim() : undefined
  const users = (env.HOME_RENDERER_AI_USERS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  for (const user of users) {
    if (!/^[\x21-\x7e]{1,255}$/.test(user)) throw new ConfigError('HOME_RENDERER_AI_USERS는 로그인 sub를 쉼표로 나눈 목록이다')
  }

  let prices: PriceTable = DEFAULT_PRICE_TABLE
  const priceFile = env.HOME_RENDERER_AI_PRICE_FILE?.trim()
  if (priceFile) {
    let text: string
    try {
      text = readFile(priceFile)
    } catch {
      throw new ConfigError('HOME_RENDERER_AI_PRICE_FILE을 읽지 못했다')
    }
    try {
      prices = parsePriceTable(JSON.parse(text))
    } catch {
      // 파일 내용은 오류 문장에 넣지 않는다(잘못 넣은 비밀값일 수 있다).
      throw new ConfigError('HOME_RENDERER_AI_PRICE_FILE이 가격표 형식이 아니다(version, source, models)')
    }
  }

  const modelEnv: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith('HOME_RENDERER_AI_MODEL_') || value === undefined || value.trim() === '') continue
    const feature = name.slice('HOME_RENDERER_AI_MODEL_'.length)
    try {
      modelEnvName(feature)
    } catch {
      throw new ConfigError(`${name}: 기능 이름은 대문자와 밑줄만 쓴다`)
    }
    if (!priceFor(prices, value.trim())) throw new ConfigError(`${name}: 가격표에 없는 모델이다`)
    modelEnv[name] = value.trim()
  }

  let krwPerUsd: number | null = null
  const krw = env.HOME_RENDERER_AI_KRW_PER_USD?.trim()
  if (krw) {
    if (!/^\d{1,5}(\.\d{1,4})?$/.test(krw) || Number(krw) <= 0) throw new ConfigError('HOME_RENDERER_AI_KRW_PER_USD는 양수다(예: 1400)')
    krwPerUsd = Number(krw)
  }

  return {
    auth,
    apiKey: key ? key : null,
    users,
    monthlyMicroUsd: usd(env.HOME_RENDERER_AI_MONTHLY_USD, 'HOME_RENDERER_AI_MONTHLY_USD', DEFAULT_MONTHLY_USD),
    userMonthlyMicroUsd: usd(env.HOME_RENDERER_AI_USER_MONTHLY_USD, 'HOME_RENDERER_AI_USER_MONTHLY_USD', DEFAULT_USER_MONTHLY_USD),
    prices,
    modelEnv,
    krwPerUsd,
  }
}
