import { DEFAULT_PRICE_TABLE } from '@home-renderer/ai'
import { describe, expect, it } from 'vitest'
import { loadAiConfig } from '../../src/ai/config.ts'
import { ConfigError } from '../../src/config.ts'

describe('AI 설정(M4-3)', () => {
  it('기본: 키 없음, 허용 사용자 없음, 월 상한 전체 $5·사람마다 $2(사용자 결정의 임시값), 공식 가격표', () => {
    expect(loadAiConfig({})).toEqual({
      apiKey: null, users: [], monthlyMicroUsd: 5_000_000, userMonthlyMicroUsd: 2_000_000,
      prices: DEFAULT_PRICE_TABLE, modelEnv: {}, krwPerUsd: null,
    })
    expect(loadAiConfig({ ANTHROPIC_API_KEY: '  ' }).apiKey).toBeNull()
  })

  it('값을 읽고, 잘못된 값은 거절하되 오류 문장에 값을 넣지 않는다', () => {
    const key = 'test-ai-key-SECRETSECRET'
    const config = loadAiConfig({
      ANTHROPIC_API_KEY: key, HOME_RENDERER_AI_USERS: ' 1234567890 , 42 ', HOME_RENDERER_AI_MONTHLY_USD: '10.5',
      HOME_RENDERER_AI_USER_MONTHLY_USD: '0', HOME_RENDERER_AI_MODEL_FLOORPLAN: 'claude-opus-5-5', HOME_RENDERER_AI_KRW_PER_USD: '1400',
    })
    expect(config).toMatchObject({
      apiKey: key, users: ['1234567890', '42'], monthlyMicroUsd: 10_500_000, userMonthlyMicroUsd: 0,
      modelEnv: { HOME_RENDERER_AI_MODEL_FLOORPLAN: 'claude-opus-5-5' }, krwPerUsd: 1400,
    })
    const bad: Record<string, string>[] = [
      { HOME_RENDERER_AI_MONTHLY_USD: '-1' }, { HOME_RENDERER_AI_MONTHLY_USD: '1e3' }, { HOME_RENDERER_AI_USER_MONTHLY_USD: '20000' },
      { HOME_RENDERER_AI_MODEL_FLOORPLAN: 'claude-unknown' }, { HOME_RENDERER_AI_MODEL_floor: 'claude-sonnet-5-5' },
      { HOME_RENDERER_AI_KRW_PER_USD: 'abc' }, { HOME_RENDERER_AI_USERS: 'a b' },
    ]
    for (const env of bad) {
      expect(() => loadAiConfig({ ANTHROPIC_API_KEY: key, ...env }), JSON.stringify(env)).toThrow(ConfigError)
      try {
        loadAiConfig({ ANTHROPIC_API_KEY: key, ...env })
      } catch (error) {
        expect((error as Error).message).not.toContain(key)
      }
    }
  })

  it('가격표 파일을 읽고, 형식이 틀리면 내용 없이 거절한다', () => {
    const table = { ...DEFAULT_PRICE_TABLE, version: '2027-01-01' }
    expect(loadAiConfig({ HOME_RENDERER_AI_PRICE_FILE: '/p.json' }, () => JSON.stringify(table)).prices.version).toBe('2027-01-01')
    expect(() => loadAiConfig({ HOME_RENDERER_AI_PRICE_FILE: '/p.json' }, () => '{"secret-ish": 1}')).toThrow(/가격표 형식/)
    expect(() => loadAiConfig({ HOME_RENDERER_AI_PRICE_FILE: '/p.json' }, () => { throw new Error('ENOENT') })).toThrow(/읽지 못했다/)
    // 가격표에 없는 모델을 기능 모델로 고를 수 없다.
    const only = { ...DEFAULT_PRICE_TABLE, models: { 'claude-haiku-5-5': DEFAULT_PRICE_TABLE.models['claude-haiku-5-5']! } }
    expect(() => loadAiConfig({ HOME_RENDERER_AI_PRICE_FILE: '/p.json', HOME_RENDERER_AI_MODEL_PHOTO: 'claude-sonnet-5-5' }, () => JSON.stringify(only)))
      .toThrow(ConfigError)
  })
})
