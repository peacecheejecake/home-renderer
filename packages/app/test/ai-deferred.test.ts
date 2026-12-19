import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiApi, AiJobInput, AiJobView } from '../src/state/ai/api.ts'
import { AiJobs, type AiHomeRef, type DeferredJob } from '../src/state/ai/jobs.ts'
import { afterStart } from '../src/state/ai/status.ts'
import { ServerError } from '../src/state/server/api.ts'

/**
 * 사진마다 작업 하나인 기능은 방 사진이 많으면 서버 대기열 한도(사람마다 3개)를 넘는다(M4-9 재리뷰 지적 1).
 * 넘는 것은 이 브라우저에 남겨 두었다가 앞 작업이 끝나면 이어서 만든다.
 */

const home: AiHomeRef = { kind: 'server', spaceId: 's1' }
const PER_USER = 3

/** 사람마다 3개까지만 받는 느린 서버. finish()를 부르기 전에는 작업이 끝나지 않는다 */
function slowServer() {
  const jobs: AiJobView[] = []
  const created: string[] = []
  const deleted: string[] = []
  const session: { id: string | null } = { id: 'u1' }
  let n = 0
  const api = {
    async create(input: AiJobInput) {
      if (jobs.filter((j) => j.state === 'queued' || j.state === 'running').length >= PER_USER) throw new ServerError(429, 'BUSY')
      if (input.source.kind === 'upload' && input.source.inputs.includes('gone')) throw new ServerError(404, 'INPUT_NOT_FOUND')
      n += 1
      const job: AiJobView = {
        id: `j${n}`, feature: 'PHOTO', state: 'queued', source: 'space', spaceId: 's1', createdAt: n, startedAt: null, finishedAt: null,
        reused: false, maxUsd: 0.01, costUsd: 0, uncertainCost: false,
      }
      jobs.push(job)
      created.push(input.source.kind === 'space' ? input.source.images[0]! : input.source.inputs[0]!)
      return { ...job }
    },
    async jobs() { return jobs.map((j) => ({ ...j })) },
    async deleteInput(id: string) { deleted.push(id) },
    /** 서버 세션(쿠키)의 사람. 다른 탭에서 계정을 바꾸면 바뀐다 */
    server: { session: async () => (session.id === null ? null : { id: session.id }) },
  } as unknown as AiApi
  const finish = (count: number) => {
    for (const job of jobs.filter((j) => j.state === 'queued').slice(0, count)) Object.assign(job, { state: 'done', finishedAt: 100 })
  }
  return { api, created, deleted, finish, session }
}

const photo = (imageId: string): DeferredJob => ({
  request: { feature: 'PHOTO', home, images: [imageId], target: 'room' },
  input: { feature: 'PHOTO', source: { kind: 'space', spaceId: 's1', images: [imageId] } },
})

beforeEach(() => {
  vi.useFakeTimers()
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k),
  })
})
afterEach(() => { vi.useRealTimers() })

describe('서버 대기열이 차면 기다렸다가 이어서 만든다', () => {
  it('한도를 넘는 사진은 기다리고, 앞 작업이 끝나는 만큼 이어서 만들어 결국 모두 분석한다', async () => {
    const server = slowServer()
    const jobs = new AiJobs(server.api, () => 'u1')
    const list = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map(photo)
    const outcome = await jobs.startAll(list)
    expect(outcome.started.map((j) => j.id)).toEqual(['j1', 'j2', 'j3'])
    expect(outcome.deferred).toBe(4)
    expect(jobs.waitingFor(home).map((d) => d.request.images[0])).toEqual(['p4', 'p5', 'p6', 'p7'])
    expect(jobs.waitingFor({ kind: 'server', spaceId: 'other' })).toEqual([])
    // 아직 아무것도 끝나지 않았으면 다시 묻기만 하고 만들지 않는다.
    await vi.advanceTimersByTimeAsync(3000)
    expect(server.created).toHaveLength(3)
    // 하나가 끝나면 하나를 더 만든다.
    server.finish(1)
    await vi.advanceTimersByTimeAsync(1100)
    expect(server.created).toEqual(['p1', 'p2', 'p3', 'p4'])
    server.finish(3)
    await vi.advanceTimersByTimeAsync(1100)
    expect(server.created).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'])
    expect(jobs.waitingFor(home)).toEqual([])
    // 새로 연 화면(새로고침)도 기다리는 것을 이어받는다.
    expect(localStorage.getItem('home-renderer:ai-deferred:u1')).toBe('[]')
    jobs.dispose()
  })

  it('새로고침해도 기다리는 작업을 이어받고, 만들 수 없게 된 것은 버리고 입력을 지운다. 취소하면 모두 버린다', async () => {
    const server = slowServer()
    const first = new AiJobs(server.api, () => 'u1')
    const upload = (id: string): DeferredJob => ({ request: photo(id).request, input: { feature: 'PHOTO', source: { kind: 'upload', inputs: [id] } } })
    await first.startAll([photo('p1'), photo('p2'), photo('p3'), upload('gone'), upload('u5')])
    first.dispose()
    server.finish(3)
    const again = new AiJobs(server.api, () => 'u1')
    expect(again.waitingFor(home)).toHaveLength(2)
    await again.refresh()
    expect(server.created).toEqual(['p1', 'p2', 'p3', 'u5'])
    expect(server.deleted).toEqual(['gone'])
    again.dispose()

    const third = new AiJobs(server.api, () => 'u1')
    await third.refresh()
    await third.startAll([photo('a'), photo('b'), photo('c'), upload('u9')])
    expect(third.waitingFor(home).length).toBeGreaterThan(0)
    third.dropWaiting(home)
    expect(third.waitingFor(home)).toEqual([])
    expect(server.deleted).toContain('u9')
    third.dispose()
  })

  it('한 시간 가까이 기다린 것은 버린다(서버가 입력을 지운다)', async () => {
    const server = slowServer()
    let now = 0
    const jobs = new AiJobs(server.api, () => 'u1', () => now)
    await jobs.startAll(['p1', 'p2', 'p3', 'p4'].map(photo))
    now = 51 * 60 * 1000
    server.finish(3)
    await jobs.refresh()
    expect(server.created).toEqual(['p1', 'p2', 'p3'])
    expect(jobs.waitingFor(home)).toEqual([])
    jobs.dispose()
  })

  it('첫 작업부터 만들지 못하면 오류를 그대로 던지고, 내 작업이 돌지 않는데 BUSY면(다른 사람 작업으로 찬 것) 기다리지 않는다', async () => {
    const api = { async create() { throw new ServerError(429, 'BUSY') }, async jobs() { return [] } } as unknown as AiApi
    const jobs = new AiJobs(api, () => 'u1')
    await expect(jobs.startAll([photo('p1')])).rejects.toMatchObject({ code: 'BUSY' })
    expect(jobs.waitingFor(home)).toEqual([])
    jobs.dispose()
  })

  it('내 작업이 이미 한도만큼 돌면 모두 기다린다. 시작 뒤 화면은 틀린 알림 없이 작업 목록으로 간다(재리뷰 지적 A)', async () => {
    const server = slowServer()
    const jobs = new AiJobs(server.api, () => 'u1')
    await jobs.startAll(['a', 'b', 'c'].map(photo))
    const outcome = await jobs.startAll(['d', 'e'].map(photo))
    expect(outcome).toEqual({ started: [], deferred: 2, problem: null })
    expect(afterStart(outcome.started, outcome.deferred, '사진 색 분석')).toEqual({ notice: null, open: null })
    jobs.dispose()
  })

  it('두 탭(같은 저장소의 두 AiJobs)이 이어받아도 같은 사진은 한 번만 만든다(재리뷰 지적 B)', async () => {
    const server = slowServer()
    const tabA = new AiJobs(server.api, () => 'u1')
    await tabA.startAll(['a', 'b', 'c', 'd', 'e'].map(photo))
    const tabB = new AiJobs(server.api, () => 'u1')
    expect(tabB.waitingFor(home)).toHaveLength(2)
    for (let i = 0; i < 4; i++) {
      server.finish(1)
      await Promise.all([tabA.refresh(), tabB.refresh()])
    }
    expect(server.created).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(tabA.waitingFor(home)).toEqual([])
    expect(tabB.waitingFor(home)).toEqual([])
    tabA.dispose()
    tabB.dispose()
  })
})

describe('시작 뒤 알림과 열 창', () => {
  it('모두 이전 결과면 제안을 열고, 하나라도 돌거나 기다리면 작업 목록으로 간다', () => {
    const done = { id: 'x', state: 'done' as const }
    const queued = { id: 'y', state: 'queued' as const }
    expect(afterStart([done], 0, 'T')).toEqual({ notice: '이전 결과를 비용 없이 받았습니다.', open: 'x' })
    expect(afterStart([done], 1, 'T')).toEqual({ notice: 'T을(를) 시작했습니다. 끝나면 알려 드립니다.', open: null })
    expect(afterStart([done, queued], 0, 'T').open).toBeNull()
  })
})

describe('계정을 바꾸면 앞 사람의 기다림을 시작하지 않는다(main thread 지시)', () => {
  it('같은 탭에서 다른 계정으로 바꾸면 앞 사람의 기다림과 기록이 보이지 않고 시작되지 않는다. 다시 그 사람으로 들어오면 이어진다', async () => {
    const server = slowServer()
    let me: string | null = 'u1'
    const jobs = new AiJobs(server.api, () => me)
    await jobs.startAll(['a', 'b', 'c', 'd', 'e'].map(photo))
    expect(jobs.waitingFor(home)).toHaveLength(2)
    expect(jobs.requestOf('j1')).not.toBeNull()

    // 로그아웃: 기다림도 기록도 보이지 않고, 작업이 끝나도 아무것도 시작하지 않는다.
    me = null
    server.session.id = null
    jobs.ownerChanged()
    expect(jobs.waitingFor(home)).toEqual([])
    expect(jobs.requestOf('j1')).toBeNull()
    server.finish(3)
    await jobs.refresh()
    await vi.advanceTimersByTimeAsync(3000)
    expect(server.created).toEqual(['a', 'b', 'c'])

    // 다른 사람(u2)으로 로그인해도 마찬가지다.
    me = 'u2'
    server.session.id = 'u2'
    jobs.ownerChanged()
    await jobs.refresh()
    await vi.advanceTimersByTimeAsync(3000)
    expect(server.created).toEqual(['a', 'b', 'c'])
    expect(jobs.waitingFor(home)).toEqual([])

    // 앞 사람이 다시 들어오면 그 사람의 기다림을 잇는다.
    me = 'u1'
    server.session.id = 'u1'
    jobs.ownerChanged()
    await jobs.refresh()
    expect(server.created).toEqual(['a', 'b', 'c', 'd', 'e'])
    jobs.dispose()
  })

  it('다른 탭에서 계정을 바꿔 이 탭이 모르더라도, 서버 세션이 다른 사람이면 앞 사람의 기다림을 시작하지 않는다', async () => {
    const server = slowServer()
    const jobs = new AiJobs(server.api, () => 'u1')
    await jobs.startAll(['a', 'b', 'c', 'd'].map(photo))
    server.session.id = 'u2'
    server.finish(3)
    await jobs.refresh()
    await vi.advanceTimersByTimeAsync(3000)
    expect(server.created).toEqual(['a', 'b', 'c'])
    expect(jobs.waitingFor(home)).toHaveLength(1)
    server.session.id = 'u1'
    await vi.advanceTimersByTimeAsync(1100)
    expect(server.created).toEqual(['a', 'b', 'c', 'd'])
    jobs.dispose()
  })
})
