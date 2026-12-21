import { DEFAULT_PRICE_TABLE } from '@home-renderer/ai'
import { describe, expect, it } from 'vitest'
import { aiState, aiTransportOptions, loadAiConfig } from '../../src/ai/config.ts'
import { ConfigError } from '../../src/config.ts'

describe('AI 설정(M4-3)', () => {
  it('기본: 키 자격, 키 없음, 허용 사용자 없음, 월 상한 전체 $10·사람마다 $3(M4-1 뒤 사용자 결정), 공식 가격표', () => {
    expect(loadAiConfig({})).toEqual({
      auth: 'api-key', apiKey: null, users: [], monthlyMicroUsd: 10_000_000, userMonthlyMicroUsd: 3_000_000,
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

  describe('로그인 자격(HOME_RENDERER_AI_AUTH=sign-in, 로컬·집 컴퓨터 서버 전용)', () => {
    const key = 'test-ai-key-SECRETSECRET'

    it('켜지 않으면 지금처럼 키만 쓰고, 셸의 다른 값이 있어도 로그인 자격으로 가지 않는다', () => {
      for (const value of [undefined, '', 'api-key']) {
        const config = loadAiConfig({ ANTHROPIC_API_KEY: key, HOME_RENDERER_AI_AUTH: value }, undefined, 'darwin')
        expect(config.auth).toBe('api-key')
        expect(aiTransportOptions(config)).toEqual({ apiKey: key, auth: 'api-key' })
        expect(aiState(config)).toBe('on')
      }
      expect(aiState(loadAiConfig({}, undefined, 'darwin'))).toBe('off')
    })

    it('macOS에서 명시적으로 켜면 키 없이 로그인 자격 전송 옵션을 만든다', () => {
      const config = loadAiConfig({ HOME_RENDERER_AI_AUTH: ' sign-in ', HOME_RENDERER_AI_USERS: 'me' }, undefined, 'darwin')
      expect(config).toMatchObject({ auth: 'sign-in', apiKey: null, users: ['me'], monthlyMicroUsd: 10_000_000 })
      expect(aiTransportOptions(config)).toEqual({ apiKey: null, auth: 'sign-in' })
      expect(aiState(config)).toBe('sign-in')
    })

    it('바깥 운영 서버(macOS가 아닌 곳)에서는 받지 않는다', () => {
      for (const platform of ['linux', 'win32', 'freebsd'] as const) {
        expect(() => loadAiConfig({ HOME_RENDERER_AI_AUTH: 'sign-in' }, undefined, platform), platform).toThrow(/로컬·집 컴퓨터/)
      }
    })

    it('키와 함께, 또는 ANTHROPIC_BASE_URL이 있으면 거절하고 오류 문장에 값을 넣지 않는다', () => {
      const cases: Record<string, string>[] = [
        { HOME_RENDERER_AI_AUTH: 'sign-in', ANTHROPIC_API_KEY: key },
        { HOME_RENDERER_AI_AUTH: 'sign-in', ANTHROPIC_BASE_URL: 'http://proxy.invalid' },
        { HOME_RENDERER_AI_AUTH: 'oauth' },
      ]
      for (const env of cases) {
        let error: unknown
        try {
          loadAiConfig(env, undefined, 'darwin')
        } catch (e) {
          error = e
        }
        expect(error, JSON.stringify(env)).toBeInstanceOf(ConfigError)
        expect((error as Error).message).not.toContain(key)
        expect((error as Error).message).not.toContain('proxy.invalid')
      }
    })
  })
})
