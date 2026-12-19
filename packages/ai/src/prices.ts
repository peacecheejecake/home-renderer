// 가격표와 비용 계산. 금액은 마이크로달러(1e-6 USD) 단위로 다룬다.
// 단가가 $/MTok이므로 토큰 수 × 단가가 곧 마이크로달러다. 소수가 생기면 올림한다(장부가 적게 잡히지 않게).

import { z } from 'zod'

const rate = z.number().finite().nonnegative()

const modelPriceSchema = z.object({
  /** 기본 입력, $/MTok */
  input: rate,
  /** 출력(생각 토큰 포함), $/MTok */
  output: rate,
  /** 5분 캐시 쓰기, $/MTok */
  cacheWrite5m: rate,
  /** 1시간 캐시 쓰기, $/MTok */
  cacheWrite1h: rate,
  /** 캐시 읽기, $/MTok */
  cacheRead: rate,
  /** 입력이 이 토큰 수를 넘으면 longContext 단가를 쓴다(Haiku 5.5처럼 길이별 가격인 모델) */
  longContextThreshold: z.number().int().positive().optional(),
  longContext: z.object({ input: rate, output: rate, cacheWrite5m: rate, cacheWrite1h: rate, cacheRead: rate }).strict().optional(),
}).strict()

export const priceTableSchema = z.object({
  /** 가격표를 확인한 날짜(판) */
  version: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source: z.string(),
  models: z.record(z.string().min(1), modelPriceSchema),
}).strict()

export type ModelPrice = z.infer<typeof modelPriceSchema>
export type PriceTable = z.infer<typeof priceTableSchema>

/**
 * 처음 값. 공식 가격표(https://platform.claude.com/docs/en/about-claude/pricing)를 2026-12-19에 확인했다.
 * 서버는 설정 파일의 가격표를 parsePriceTable로 읽어 이것을 대신한다.
 */
export const DEFAULT_PRICE_TABLE: PriceTable = {
  version: '2026-12-19',
  source: 'https://platform.claude.com/docs/en/about-claude/pricing',
  models: {
    'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 },
    'claude-sonnet-5': { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.2 },
    'claude-opus-5-5': { input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 },
    'claude-haiku-5-5': {
      input: 0.1, output: 0.5, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01,
      longContextThreshold: 100_000,
      longContext: { input: 0.5, output: 2.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05 },
    },
  },
}

export function parsePriceTable(value: unknown): PriceTable {
  return priceTableSchema.parse(value)
}

export function priceFor(table: PriceTable, model: string): ModelPrice | null {
  return Object.hasOwn(table.models, model) ? table.models[model]! : null
}

/** 호출 한 번(또는 대체 모델 한 단계)의 사용량. */
export interface UsageSegment {
  /** 단가를 매긴 모델 */
  readonly model: string
  /** 응답이 알려 준 모델이 가격표에 없어 model 단가로 센 경우, 응답의 모델 id */
  readonly responseModel?: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheWrite5mTokens: number
  readonly cacheWrite1hTokens: number
  readonly cacheReadTokens: number
}

function unitPrices(price: ModelPrice, promptTokens: number) {
  if (price.longContext && price.longContextThreshold !== undefined && promptTokens > price.longContextThreshold) return price.longContext
  return price
}

export class UnknownModelPriceError extends Error {
  readonly model: string
  constructor(model: string) {
    super(`가격표에 없는 모델이다: ${model}`)
    this.name = 'UnknownModelPriceError'
    this.model = model
  }
}

/** 사용량 하나의 비용(마이크로달러, 올림). 가격표에 없는 모델이면 던진다. */
export function segmentCostMicroUsd(segment: UsageSegment, table: PriceTable): number {
  const price = priceFor(table, segment.model)
  if (!price) throw new UnknownModelPriceError(segment.model)
  // 길이별 가격은 캐시 읽기·쓰기를 포함한 입력 전체로 정한다(공식 문서 Long context pricing).
  const prompt = segment.inputTokens + segment.cacheWrite5mTokens + segment.cacheWrite1hTokens + segment.cacheReadTokens
  const p = unitPrices(price, prompt)
  const exact = segment.inputTokens * p.input
    + segment.outputTokens * p.output
    + segment.cacheWrite5mTokens * p.cacheWrite5m
    + segment.cacheWrite1hTokens * p.cacheWrite1h
    + segment.cacheReadTokens * p.cacheRead
  // 부동소수 오차로 정수가 한 칸 올라가지 않게 아주 작은 차이는 버린다.
  return Math.ceil(exact - 1e-9)
}

export function costMicroUsd(segments: readonly UsageSegment[], table: PriceTable): number {
  let total = 0
  for (const s of segments) total += segmentCostMicroUsd(s, table)
  return total
}

/**
 * 호출 한 번의 최대 비용: 입력은 모두 기본 단가(캐시를 쓰면 5분 쓰기 단가)로, 출력은 한도까지 다 쓴다고 본다.
 * 실제 출력 길이는 미리 알 수 없으므로 '최대'다(계획 1장 4).
 */
export function maxCallCostMicroUsd(input: {
  readonly model: string
  readonly inputTokens: number
  readonly maxOutputTokens: number
  readonly cacheSystem?: boolean
}, table: PriceTable): number {
  const price = priceFor(table, input.model)
  if (!price) throw new UnknownModelPriceError(input.model)
  const p = unitPrices(price, input.inputTokens)
  const inputRate = input.cacheSystem ? Math.max(p.input, p.cacheWrite5m) : p.input
  return Math.ceil(input.inputTokens * inputRate + input.maxOutputTokens * p.output - 1e-9)
}

/** 마이크로달러 → 달러(표시용) */
export function microUsdToUsd(micro: number): number {
  return micro / 1_000_000
}
