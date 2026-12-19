import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { applyChanges, createSceneSuggestions, suggestedId, updateEntity, type Change } from '@home-renderer/scene-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiApi, AiEstimate, AiJobView, AiUsage } from '../src/state/ai/api.ts'
import { testSuggestDrafts, testSuggestFeature } from '../src/state/ai/features.ts'
import { AiJobs } from '../src/state/ai/jobs.ts'
import { aiAvailability, availabilityText, costLines, estimateProblem, krw, usd } from '../src/state/ai/status.ts'
import {
  applySuggestions, loadSuggestions, rebase, resultText, saveSuggestions, splitChanges, suggestionRows, type SavedSuggestions,
} from '../src/state/ai/suggestions.ts'
import { ServerError, OfflineError } from '../src/state/server/api.ts'

const signedIn = { status: 'signedIn', user: { id: 'u', name: null, email: null } } as const
const budget = (remaining: number) => ({ limitUsd: 2, usedUsd: 2 - remaining, reservedUsd: 0, remainingUsd: remaining })
const usage = (extra: Partial<AiUsage> = {}): AiUsage => ({
  status: 'ok', month: '2026-12', resetsAt: Date.UTC(2026, 11, 31, 15), server: budget(4), user: budget(1.5), features: ['TEST_SUGGEST'], krwPerUsd: 1400, ...extra,
})

describe('AI 단추의 상태와 이유(M4-5 기준 1)', () => {
  it('로그인 안 함, 서버 없음, 키 없음, 허용 안 됨, 상한 도달, 기능 없음을 구분하고 이유를 보인다', () => {
    const cases = [
      [aiAvailability({ status: 'signedOut' }, null, 'TEST_SUGGEST'), 'signedOut', /로그인/],
      [aiAvailability({ status: 'offline' }, null, 'TEST_SUGGEST'), 'offline', /서버에 닿지/],
      [aiAvailability(signedIn, { error: new OfflineError('x') }, 'TEST_SUGGEST'), 'offline', /서버에 닿지/],
      [aiAvailability(signedIn, { error: new ServerError(401, 'SIGNED_OUT') }, 'TEST_SUGGEST'), 'signedOut', /로그인/],
      [aiAvailability(signedIn, { usage: { status: 'disabled' } }, 'TEST_SUGGEST'), 'disabled', /설정되어 있지 않습니다/],
      [aiAvailability(signedIn, { usage: { status: 'forbidden' } }, 'TEST_SUGGEST'), 'forbidden', /허용한 사람/],
      [aiAvailability(signedIn, { usage: usage({ user: budget(0) }) }, 'TEST_SUGGEST'), 'budget', /한도에 닿았습니다. 1월 1일에 다시/],
      [aiAvailability(signedIn, { usage: usage() }, 'FLOORPLAN'), 'unsupported', /아직 처리하지/],
      [aiAvailability(signedIn, { usage: usage() }, 'TEST_SUGGEST', true), 'readOnly', /고칠 수 없어/],
    ] as const
    for (const [availability, state, text] of cases) {
      expect(availability.state).toBe(state)
      expect(availabilityText(availability)).toMatch(text)
    }
    expect(aiAvailability(signedIn, { usage: usage() }, 'TEST_SUGGEST').state).toBe('ok')
    expect(aiAvailability({ status: 'checking' }, null, null).state).toBe('checking')
  })
})

describe('비용 문장(M4-5 기준 2)', () => {
  const estimate = (extra: Partial<AiEstimate> = {}): AiEstimate => ({
    feature: 'TEST_SUGGEST', model: 'm', reuse: false, maxUsd: 0.123, typicalUsd: 0.031, usage: usage(), ...extra,
  })
  it('최대·보통 비용과 원화 참고, 이번 달 남은 금액을 보인다. 재사용은 비용 없음이다', () => {
    expect(costLines(estimate())).toEqual({
      cost: '최대 $0.12(약 180원), 보통 $0.03(약 50원)',
      remaining: '이번 달 남은 금액: 내 몫 $1.50 / $2.00, 서버 전체 $4.00',
    })
    expect(costLines(estimate({ reuse: true, maxUsd: 0, typicalUsd: 0 })).cost).toMatch(/비용 없음/)
    expect(costLines(estimate({ typicalUsd: null, usage: usage({ krwPerUsd: null }) })).cost).toBe('최대 $0.12')
    expect(usd(0.004)).toBe('$0.01 미만')
    expect(krw(0.1, null)).toBeNull()
  })
  it('최대 비용이 남은 금액보다 크면 시작하지 못한다. 재사용은 막지 않는다', () => {
    expect(estimateProblem(estimate({ maxUsd: 1.6 }))).toMatch(/남은 금액보다 커서/)
    expect(estimateProblem(estimate({ maxUsd: 1.5 }))).toBeNull()
    expect(estimateProblem(estimate({ maxUsd: 0, reuse: true, usage: usage({ user: budget(0) }) }))).toBeNull()
  })
})

describe('제안 목록(M4-5 기준 5, M4-4에서 넘어온 다시 만들기)', () => {
  const scene = homeScene
  const level = Object.keys(scene.levels)[0]!
  const make = (): SavedSuggestions => ({
    jobId: 'job1', applied: [],
    suggestions: testSuggestFeature.toSuggestions({ items: testSuggestDrafts(scene, level, 'img').map((d) => JSON.stringify(d)) }, { scene, jobId: 'job1', request: null }),
  })

  it('빈 필드와 새 요소는 고른 상태, 직접 정한 값은 고르지 않은 상태다', () => {
    const rows = suggestionRows(scene, make())
    expect(rows.map((r) => [r.item.id, r.status, r.userValue, r.selected])).toEqual([
      ['floor-1', 'ready', false, true], ['name-1', 'ready', true, false], ['floor-2', 'ready', false, true], ['fixture', 'ready', false, true],
    ])
  })

  it('고른 것만 한 묶음으로 적용하고, 그사이 바뀐 것과 지워진 것은 건너뛴다', () => {
    const saved = make()
    const target = (saved.suggestions.items[0] as { target: string }).target
    const other = (saved.suggestions.items[2] as { target: string }).target
    // 다른 편집자가 그사이 첫 방 바닥 색을 정하고 둘째 방을 지웠다.
    let now = applyChanges(scene, updateEntity(scene, 'rooms', target, { floorColor: '#000000' }))
    now = applyChanges(now, [{ type: 'remove', kind: 'rooms', id: other, before: now.rooms[other]! } as Change])
    const rows = suggestionRows(now, saved)
    expect(rows.find((r) => r.item.id === 'floor-1')!.status).toBe('changed')
    expect(rows.find((r) => r.item.id === 'floor-2')!.status).toBe('gone')
    const { result } = applySuggestions(now, saved, ['floor-1', 'floor-2', 'name-1', 'fixture'])
    expect(result.applied).toEqual(['fixture', 'name-1'])
    expect(resultText(result)).toBe('제안 2개를 적용했습니다. 2개는 건너뛰었습니다(그사이 바뀜 1, 대상 없음 1).')
    // 그사이 바뀜은 지금 값으로 다시 보면 고를 수 있다(이제 사용자 값이라 기본은 고르지 않음).
    const again = suggestionRows(now, rebase(now, saved, ['floor-1'])).find((r) => r.item.id === 'floor-1')!
    expect([again.status, again.userValue, again.selected]).toEqual(['ready', true, false])
  })

  it('이 묶음으로 만든 요소를 지우면 다시 만들기로 보이고 처음에는 고르지 않는다. 고르면 같은 id로 다시 생긴다', () => {
    const first = applySuggestions(scene, make(), ['fixture'])
    const id = suggestedId(first.saved.suggestions, 'fixture')
    expect(first.result.scene.fixtures[id]).toBeDefined()
    expect(suggestionRows(first.result.scene, first.saved).find((r) => r.item.id === 'fixture')!.status).toBe('applied')
    // 적용한 값 수정은 '그사이 바뀜'이 아니라 이미 같은 값으로 숨긴다.
    const done = applySuggestions(scene, make(), ['floor-1'])
    expect(suggestionRows(done.result.scene, done.saved).map((r) => r.item.id)).not.toContain('floor-1')
    const removed = applyChanges(first.result.scene, [{ type: 'remove', kind: 'fixtures', id, before: first.result.scene.fixtures[id]! } as Change])
    const row = suggestionRows(removed, first.saved).find((r) => r.item.id === 'fixture')!
    expect([row.status, row.recreate, row.selected]).toEqual(['ready', true, false])
    expect(applySuggestions(removed, first.saved, ['fixture']).result.scene.fixtures[id]).toBeDefined()
  })

  it('이 브라우저에 저장하고 다시 읽는다', () => {
    const saved = { ...make(), applied: ['fixture'] }
    saveSuggestions(saved, 'device')
    expect(loadSuggestions('job1', 'device')).toEqual(saved)
    expect(loadSuggestions('none', 'device')).toBeNull()
    // 범위(사람)가 다르면 보이지 않고, 범위가 없으면(서버 집인데 로그인 안 함) 읽지도 쓰지도 않는다.
    saveSuggestions({ ...saved, jobId: 'job2' }, 'user:a')
    expect(loadSuggestions('job2', 'user:a')).not.toBeNull()
    expect(loadSuggestions('job2', 'user:b')).toBeNull()
    expect(loadSuggestions('job1', 'user:a')).toBeNull()
    saveSuggestions({ ...saved, jobId: 'job3' }, null)
    expect(loadSuggestions('job3', null)).toBeNull()
  })

  it('공동 편집 묶음 한도에 맞춰 순서를 지키며 나눈다', () => {
    const changes = Array.from({ length: 10 }, (_, i) => ({ type: 'update', kind: 'rooms', id: `r${i}`, field: 'name', before: 'a', after: 'x'.repeat(100) }) as unknown as Change)
    const parts = splitChanges(changes, 400)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.flat()).toEqual(changes)
    expect(splitChanges(changes)).toEqual([changes])
  })

  it('형식이 틀린 제안은 만들지 않는다', () => {
    expect(() => createSceneSuggestions(scene, { items: [{ type: 'update', kind: 'rooms', target: 'x', field: 'id', value: 'y', source: 'ai' }] })).toThrow()
  })
})

describe('작업 목록(M4-5 기준 4)', () => {
  const view = (id: string, state: AiJobView['state'], extra: Partial<AiJobView> = {}): AiJobView => ({
    id, feature: 'TEST_SUGGEST', state, source: 'upload', spaceId: null, createdAt: 1, startedAt: null, finishedAt: null,
    reused: false, maxUsd: 0.1, costUsd: 0, uncertainCost: false, ...extra,
  })
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('도는 작업이 있으면 끝날 때까지 다시 묻고, 집별로 나눈다. 다른 기기의 작업도 서버 집이면 찾는다', async () => {
    let calls = 0
    const api = {
      async create() { return view('a', 'queued') },
      async jobs() {
        calls++
        return calls < 3 ? [view('a', 'running'), view('b', 'done', { source: 'space', spaceId: 's1' })] : [view('a', 'done'), view('b', 'done', { source: 'space', spaceId: 's1' })]
      },
    } as unknown as AiApi
    const jobs = new AiJobs(api, () => 'u1')
    await jobs.start({ feature: 'TEST_SUGGEST', home: { kind: 'local', homeId: 'h1' }, images: ['i'] }, { feature: 'TEST_SUGGEST', source: { kind: 'upload', inputs: ['x'] } })
    expect(jobs.requestOf('a')!.home).toEqual({ kind: 'local', homeId: 'h1' })
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(3)
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls).toBe(3)
    expect(jobs.forHome({ kind: 'local', homeId: 'h1' }).map((j) => [j.id, j.state])).toEqual([['a', 'done']])
    expect(jobs.forHome({ kind: 'local', homeId: 'h2' })).toEqual([])
    expect(jobs.forHome({ kind: 'server', spaceId: 's1' }).map((j) => j.id)).toEqual(['b'])
    jobs.dispose()
  })
})
