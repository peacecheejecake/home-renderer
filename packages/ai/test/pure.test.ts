import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  DEFAULT_MODEL, DEFAULT_PRICE_TABLE, HIGH_RES_LIMITS, STANDARD_LIMITS, UnknownModelPriceError,
  countImageTokens, costMicroUsd, fitImageSize, imageLimitsFor, maxCallCostMicroUsd, modelEnvName, modelFor,
  parsePriceTable, readImageInfo, reuseKey, scaleBack, segmentCostMicroUsd, sha256Hex, structuredOutputProblems, toOutputFormat,
  type ReuseKeyInput, type UsageSegment,
} from '../src/index.ts'
import { jpegBytes, pngBytes } from './fixtures.ts'

const seg = (over: Partial<UsageSegment> = {}): UsageSegment => ({
  model: 'claude-sonnet-5-5', inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, ...over,
})

describe('비용 계산', () => {
  it('가격표 단가와 사용량으로 마이크로달러를 낸다', () => {
    expect(segmentCostMicroUsd(seg({ inputTokens: 1_000_000 }), DEFAULT_PRICE_TABLE)).toBe(2_000_000)
    expect(segmentCostMicroUsd(seg({ outputTokens: 1_000_000 }), DEFAULT_PRICE_TABLE)).toBe(10_000_000)
    expect(segmentCostMicroUsd(seg({ model: 'claude-opus-5-5', inputTokens: 10, outputTokens: 10, cacheReadTokens: 100 }), DEFAULT_PRICE_TABLE)).toBe(40 + 200 + 20)
    expect(costMicroUsd([seg({ inputTokens: 1 }), seg({ inputTokens: 1 })], DEFAULT_PRICE_TABLE)).toBe(4)
  })

  it('소수 마이크로달러는 올린다(장부가 적게 잡히지 않게)', () => {
    // 3 × $0.1 = 0.3 → 1, 10 × $0.1 = 1(부동소수 오차로 2가 되지 않는다)
    expect(segmentCostMicroUsd(seg({ cacheReadTokens: 3 }), DEFAULT_PRICE_TABLE)).toBe(1)
    expect(segmentCostMicroUsd(seg({ cacheReadTokens: 10 }), DEFAULT_PRICE_TABLE)).toBe(1)
    expect(segmentCostMicroUsd(seg({ model: 'claude-haiku-5-5', inputTokens: 30 }), DEFAULT_PRICE_TABLE)).toBe(3)
  })

  it('길이별 가격 모델은 캐시를 포함한 입력 전체로 단가를 고른다', () => {
    const small = seg({ model: 'claude-haiku-5-5', inputTokens: 100_000, outputTokens: 1000 })
    expect(segmentCostMicroUsd(small, DEFAULT_PRICE_TABLE)).toBe(100_000 * 0.1 + 1000 * 0.5)
    const big = seg({ model: 'claude-haiku-5-5', inputTokens: 60_000, cacheReadTokens: 50_000, outputTokens: 1000 })
    expect(segmentCostMicroUsd(big, DEFAULT_PRICE_TABLE)).toBe(60_000 * 0.5 + 50_000 * 0.05 + 1000 * 2.5)
  })

  it('가격표에 없는 모델은 던진다', () => {
    expect(() => segmentCostMicroUsd(seg({ model: 'nope' }), DEFAULT_PRICE_TABLE)).toThrow(UnknownModelPriceError)
    expect(() => maxCallCostMicroUsd({ model: 'nope', inputTokens: 1, maxOutputTokens: 1 }, DEFAULT_PRICE_TABLE)).toThrow(UnknownModelPriceError)
    // 객체 원형의 이름도 모델로 보지 않는다
    expect(() => segmentCostMicroUsd(seg({ model: 'toString' }), DEFAULT_PRICE_TABLE)).toThrow(UnknownModelPriceError)
  })

  it('최대 비용은 출력 한도를 다 쓴다고 보고, 캐시를 쓰면 5분 쓰기 단가로 본다', () => {
    expect(maxCallCostMicroUsd({ model: 'claude-sonnet-5-5', inputTokens: 1000, maxOutputTokens: 2000 }, DEFAULT_PRICE_TABLE)).toBe(2000 + 20000)
    expect(maxCallCostMicroUsd({ model: 'claude-sonnet-5-5', inputTokens: 1000, maxOutputTokens: 2000, cacheSystem: true }, DEFAULT_PRICE_TABLE)).toBe(2500 + 20000)
  })

  it('설정 파일 가격표를 검사해 읽는다', () => {
    expect(parsePriceTable(JSON.parse(JSON.stringify(DEFAULT_PRICE_TABLE)))).toEqual(DEFAULT_PRICE_TABLE)
    expect(() => parsePriceTable({ ...DEFAULT_PRICE_TABLE, version: '어제' })).toThrow()
    expect(() => parsePriceTable({ ...DEFAULT_PRICE_TABLE, models: { m: { input: -1, output: 1, cacheWrite5m: 1, cacheWrite1h: 1, cacheRead: 1 } } })).toThrow()
    expect(() => parsePriceTable({ ...DEFAULT_PRICE_TABLE, models: { m: { input: 1, output: 1, cacheWrite5m: 1, cacheWrite1h: 1 } } })).toThrow()
  })
})

describe('재사용 열쇠', () => {
  const base: ReuseKeyInput = {
    feature: 'FLOORPLAN', model: 'claude-sonnet-5-5', promptVersion: 3, schemaVersion: 2,
    imageHashes: [sha256Hex('a'), sha256Hex('b')], options: { tiles: true, scale: 1 },
  }

  it('같은 입력이면 같다. 옵션 키 순서는 상관없다', () => {
    expect(reuseKey(base)).toBe(reuseKey({ ...base, options: { scale: 1, tiles: true } }))
    expect(reuseKey(base)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('요소 하나만 달라도 다르다', () => {
    const variants: ReuseKeyInput[] = [
      { ...base, feature: 'PHOTO' },
      { ...base, model: 'claude-opus-5-5' },
      { ...base, promptVersion: 4 },
      { ...base, schemaVersion: 3 },
      { ...base, imageHashes: [sha256Hex('a'), sha256Hex('c')] },
      { ...base, imageHashes: [sha256Hex('a')] },
      { ...base, options: { tiles: false, scale: 1 } },
      { ...base, options: { tiles: true, scale: 1, extra: null } },
      { ...base, options: { tiles: true, scale: '1' } },
    ]
    const keys = new Set([reuseKey(base), ...variants.map(reuseKey)])
    expect(keys.size).toBe(variants.length + 1)
  })

  it('이미지 순서가 같으면 같고, 바뀌면 다르다', () => {
    expect(reuseKey({ ...base, imageHashes: [...base.imageHashes] })).toBe(reuseKey(base))
    expect(reuseKey({ ...base, imageHashes: [...base.imageHashes].reverse() })).not.toBe(reuseKey(base))
  })

  it('필드 경계를 섞어 같은 열쇠를 만들 수 없다', () => {
    expect(reuseKey({ ...base, feature: 'A', model: 'BC' })).not.toBe(reuseKey({ ...base, feature: 'AB', model: 'C' }))
    expect(reuseKey({ ...base, options: { a: 'x,"b":1' } })).not.toBe(reuseKey({ ...base, options: { a: 'x', b: 1 } }))
  })

  it('잘못된 입력은 던진다', () => {
    expect(() => reuseKey({ ...base, imageHashes: ['abc'] })).toThrow()
    expect(() => reuseKey({ ...base, promptVersion: 1.5 })).toThrow()
    expect(() => reuseKey({ ...base, options: { n: Number.NaN } })).toThrow()
  })
})

describe('이미지 크기', () => {
  it('공식 문서의 예와 같은 크기로 줄인다', () => {
    expect(fitImageSize(1075, 1520, STANDARD_LIMITS)).toEqual({ width: 924, height: 1307 })
    expect(fitImageSize(1920, 1080, STANDARD_LIMITS)).toEqual({ width: 1456, height: 819 })
    // 문서 표는 2000×1500 → 1269×952라 적었지만 같은 문서의 참조 구현은 1270×952를 낸다(둘 다 1564토큰).
    // 참조 구현을 따랐다. 1270×952도 한도 안이라 서버가 줄이거나 거절하지 않는다.
    expect(fitImageSize(2000, 1500, STANDARD_LIMITS)).toEqual({ width: 1270, height: 952 })
    expect(fitImageSize(3840, 2160, HIGH_RES_LIMITS)).toEqual({ width: 2576, height: 1449 })
    expect(fitImageSize(1920, 1080, HIGH_RES_LIMITS)).toEqual({ width: 1920, height: 1080 })
    expect(fitImageSize(1075, 1520, HIGH_RES_LIMITS)).toEqual({ width: 1075, height: 1520 })
  })

  it('시각 토큰 수가 문서 표와 같다', () => {
    expect(countImageTokens(200, 200)).toBe(64)
    expect(countImageTokens(1000, 1000)).toBe(1296)
    expect(countImageTokens(1456, 819)).toBe(1560)
    expect(countImageTokens(2576, 1449)).toBe(4784)
  })

  it('줄인 크기는 언제나 한도 안이고 비율을 지킨다(무작위)', () => {
    let seed = 7
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 }
    for (let i = 0; i < 300; i++) {
      const w = 1 + Math.floor(rand() * 8000)
      const h = 1 + Math.floor(rand() * 8000)
      for (const limits of [STANDARD_LIMITS, HIGH_RES_LIMITS]) {
        const fit = fitImageSize(w, h, limits)
        expect(Math.ceil(fit.width / 28) * 28).toBeLessThanOrEqual(limits.maxEdge)
        expect(Math.ceil(fit.height / 28) * 28).toBeLessThanOrEqual(limits.maxEdge)
        expect(countImageTokens(fit.width, fit.height)).toBeLessThanOrEqual(limits.maxTokens)
        expect(fit.width).toBeLessThanOrEqual(w)
        expect(fit.height).toBeLessThanOrEqual(h)
        if (fit.width > 20 && fit.height > 20) expect(Math.abs(fit.width / fit.height - w / h) / (w / h)).toBeLessThan(0.06)
      }
    }
  })

  it('되돌리는 배율', () => {
    expect(scaleBack({ width: 1456, height: 819 }, { width: 2912, height: 1638 })).toEqual({ x: 2, y: 2 })
  })

  it('PNG와 JPEG 머리에서 형식과 크기를 읽는다', () => {
    expect(readImageInfo(pngBytes(640, 480))).toEqual({ mediaType: 'image/png', width: 640, height: 480 })
    expect(readImageInfo(jpegBytes(1234, 567))).toEqual({ mediaType: 'image/jpeg', width: 1234, height: 567 })
    expect(readImageInfo(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull()
    expect(readImageInfo(pngBytes(640, 480).slice(0, 20))).toBeNull()
    expect(readImageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull()
  })
})

describe('모델 설정', () => {
  it('기능별 설정이 없으면 기본 모델', () => {
    expect(DEFAULT_MODEL).toBe('claude-sonnet-5-5')
    expect(modelEnvName('FLOORPLAN')).toBe('HOME_RENDERER_AI_MODEL_FLOORPLAN')
    expect(modelFor('FLOORPLAN', {})).toBe('claude-sonnet-5-5')
    expect(modelFor('FLOORPLAN', { HOME_RENDERER_AI_MODEL_FLOORPLAN: ' claude-opus-5-5 ' })).toBe('claude-opus-5-5')
    expect(modelFor('PHOTO', { HOME_RENDERER_AI_MODEL_FLOORPLAN: 'claude-opus-5-5', HOME_RENDERER_AI_MODEL_PHOTO: '' })).toBe('claude-sonnet-5-5')
    expect(() => modelEnvName('floor plan')).toThrow()
  })

  it('이미지 한도 단계', () => {
    expect(imageLimitsFor('claude-sonnet-5-5')).toBe(HIGH_RES_LIMITS)
    expect(imageLimitsFor('claude-sonnet-4-6')).toBe(STANDARD_LIMITS)
  })
})

describe('구조화 출력 스키마', () => {
  it('보통 스키마는 문제가 없다. 속성 이름이 not이어도 된다', () => {
    const schema = toOutputFormat(z.object({ not: z.string(), oneOf: z.number().int().min(0), list: z.array(z.object({ a: z.boolean() })), n: z.string().nullable() })).schema
    expect(structuredOutputProblems(schema)).toEqual([])
  })

  it('키를 나열하지 않은 객체(z.record)를 찾는다', () => {
    const schema = toOutputFormat(z.object({ r: z.record(z.string(), z.number()) })).schema
    expect(structuredOutputProblems(schema).join()).toContain('$.properties.r')
  })

  it('oneOf, not, 선택 필드와 합집합 한도를 찾는다', () => {
    expect(structuredOutputProblems({ type: 'object', properties: { a: { oneOf: [] } }, required: ['a'], additionalProperties: false })).toHaveLength(1)
    expect(structuredOutputProblems({ not: {} })).toHaveLength(1)
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`f${i}`, z.string().optional()]))
    expect(structuredOutputProblems(toOutputFormat(z.object(many)).schema).join()).toContain('선택 필드가 25개')
    const unions = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`u${i}`, z.string().nullable()]))
    expect(structuredOutputProblems(toOutputFormat(z.object(unions)).schema).join()).toContain('합집합 필드가 17개')
  })

  it('바꿀 수 없는 스키마는 변환 오류다', () => {
    expect(() => toOutputFormat(z.object({ t: z.tuple([z.number(), z.number()]) }))).toThrow('구조화 출력')
  })
})
