import { DEFAULT_PRICE_TABLE, modelEnvName, parsePriceTable, priceFor, type PriceTable } from '@home-renderer/ai'
import { readFileSync } from 'node:fs'
import { ConfigError } from '../config.ts'

/**
 * 서버 AI 설정(M4-3, 계획 2.1·2.10). 다른 설정과 따로 읽어 AI 설정이 틀려도 원인이 바로 보이게 한다.
 * - ANTHROPIC_API_KEY ★: 없으면 AI 경로가 AI_DISABLED로 답하고 서버의 다른 기능은 그대로다.
 * - HOME_RENDERER_AI_USERS: AI를 쓸 수 있는 사람의 로그인 sub(쉼표로 여럿). 비면 아무도 쓸 수 없다(사용자 결정: 운영자가 정한 목록).
 * - HOME_RENDERER_AI_MONTHLY_USD, HOME_RENDERER_AI_USER_MONTHLY_USD: 월 상한(서버 전체, 사람마다). 임시값 5, 2(사용자 결정).
 * - HOME_RENDERER_AI_MODEL_<기능>: 기능별 모델. 가격표에 있는 모델만 받는다.
 * - HOME_RENDERER_AI_PRICE_FILE: 가격표 JSON 파일. 없으면 ai 패키지의 처음 값.
 * - HOME_RENDERER_AI_KRW_PER_USD: 원화 참고 표시의 환율. 없으면 원화를 보이지 않는다.
 */
export interface AiConfig {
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

export const DEFAULT_MONTHLY_USD = 5
export const DEFAULT_USER_MONTHLY_USD = 2

/** 달러 설정값을 마이크로달러 정수로. 0 이상 10000 이하, 소수 둘째 자리까지 */
function usd(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined || value.trim() === '') return Math.round(fallback * 1_000_000)
  const text = value.trim()
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text) || Number(text) > 10_000) throw new ConfigError(`${name}는 0~10000 사이의 달러 금액이다(예: 5 또는 2.50)`)
  return Math.round(Number(text) * 1_000_000)
}

export function loadAiConfig(env: Readonly<Record<string, string | undefined>>, readFile: (path: string) => string = (p) => readFileSync(p, 'utf8')): AiConfig {
  const key = env.ANTHROPIC_API_KEY?.trim()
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
    apiKey: key ? key : null,
    users,
    monthlyMicroUsd: usd(env.HOME_RENDERER_AI_MONTHLY_USD, 'HOME_RENDERER_AI_MONTHLY_USD', DEFAULT_MONTHLY_USD),
    userMonthlyMicroUsd: usd(env.HOME_RENDERER_AI_USER_MONTHLY_USD, 'HOME_RENDERER_AI_USER_MONTHLY_USD', DEFAULT_USER_MONTHLY_USD),
    prices,
    modelEnv,
    krwPerUsd,
  }
}
