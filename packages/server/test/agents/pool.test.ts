import { emptyScene } from '@home-renderer/scene-core'
import { afterEach, describe, expect, it } from 'vitest'
import type { HostPort } from '../../src/agents/connection.ts'
import { AgentPool } from '../../src/agents/pool.ts'

const home = { id: 'h1', name: '집', scene: emptyScene(), lastBatch: null }

/** 필요한 메서드만 갖춘 가짜 AgentHost */
function fakeHost(over: Partial<HostPort> = {}): HostPort {
  return {
    listHomes: async () => [{ id: 'h1', name: '집', rooms: 0 }],
    readHome: async () => home,
    findRequest: async () => null,
    lockRequest: async (_r: unknown, fn: () => Promise<unknown>) => fn(),
    ...over,
  } as unknown as HostPort
}

const editInput = { request_id: 'req-7k2m9qxd-1', home_id: 'h1', label: '방', edits: [{ action: 'add_room', name: '거실', type: 'living', width: 4000, depth: 3000 }] }

let pool: AgentPool | null = null
afterEach(async () => {
  await pool?.close()
  pool = null
})

// 시험마다 작업자 스레드를 새로 띄운다(모듈을 읽는 데 부하 때 몇 초). 묶음 자신도 띄우는 시간은 한도에 넣지 않고 20초까지 기다리므로
// vitest 기본 5초에 맞추지 않는다. 여기서 보는 한도(stepMs, callMs)는 시험마다 따로 준다.
describe('작업자 스레드 묶음', { timeout: 30_000 }, () => {
  it('도구를 작업자 스레드에서 실행하고 집은 주 스레드에서 읽는다', async () => {
    pool = new AgentPool({ size: 1 })
    const reply = await pool.run(fakeHost(), 'u1', { tool: 'list_homes', input: {}, agent: '시험' })
    expect(reply).toMatchObject({ isError: false, body: { homes: [{ id: 'h1' }] } })
  })

  it('편집 계산을 넘겨받은 콜백이 한도를 넘으면 스레드를 끝내고 TIMEOUT으로 답한다. 아무것도 적용하지 않는다', async () => {
    pool = new AgentPool({ size: 1, stepMs: 1 })
    let applied = false
    // 아주 긴 값을 넘기면 작업자에게 전하는 데만 1ms보다 오래 걸린다.
    const heavy = { ...home, name: 'x'.repeat(30_000_000) }
    const host = fakeHost({
      edit: (async (_request: unknown, _id: string, step: (h: typeof home) => Promise<unknown>) => {
        await step(heavy)
        applied = true
        return { reply: { isError: false, body: { message: 'ok' } }, replayed: false }
      }) as unknown as HostPort['edit'],
    })
    const reply = await pool.run(host, 'u1', { tool: 'edit_home', input: editInput, agent: '시험' })
    expect(reply).toMatchObject({ isError: true, body: { code: 'TIMEOUT' } })
    expect(applied).toBe(false)
    // 새 스레드로 다음 요청을 받는다
    expect((await pool.run(fakeHost(), 'u1', { tool: 'list_homes', input: {}, agent: '시험' })).isError).toBe(false)
  })

  it('도구 하나가 한도를 넘으면 TIMEOUT으로 답하고 다음 요청은 받는다', async () => {
    // 한도는 묶음 전체에 걸리므로 뒤의 정상 요청도 그 안에 끝나야 한다. 50ms로 두면 부하 때 정상 요청(새 스레드의 첫 실행)도 넘어 TIMEOUT이 났다.
    // 막힌 도구는 끝나지 않으니 한도가 얼마든 TIMEOUT이 된다.
    pool = new AgentPool({ size: 1, callMs: 2000 })
    const stuck = fakeHost({ listHomes: () => new Promise(() => {}) })
    expect(await pool.run(stuck, 'u1', { tool: 'list_homes', input: {}, agent: '시험' })).toMatchObject({ isError: true, body: { code: 'TIMEOUT' } })
    expect((await pool.run(fakeHost(), 'u1', { tool: 'list_homes', input: {}, agent: '시험' })).isError).toBe(false)
  })

  it('기다리는 요청이 한도를 넘으면 BUSY로 답한다', async () => {
    pool = new AgentPool({ size: 1, queue: 1, callMs: 2000 })
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const slow = fakeHost({ listHomes: async () => { await gate; return [] } })
    const first = pool.run(slow, 'u1', { tool: 'list_homes', input: {}, agent: '시험' })
    const second = pool.run(fakeHost(), 'u1', { tool: 'list_homes', input: {}, agent: '시험' })
    const third = await pool.run(fakeHost(), 'u1', { tool: 'list_homes', input: {}, agent: '시험' })
    expect(third).toMatchObject({ isError: true, body: { code: 'BUSY' } })
    release()
    expect((await first).isError).toBe(false)
    expect((await second).isError).toBe(false)
  })

  it('주 스레드에서 던진 오류는 같은 종류로 작업자에게 돌아가 안내가 된다', async () => {
    pool = new AgentPool({ size: 1 })
    const reply = await pool.run(fakeHost({ readHome: async () => null }), 'u1', { tool: 'get_home', input: { home_id: 'x' }, agent: '시험' })
    expect(reply).toMatchObject({ isError: true, body: { code: 'HOME_NOT_FOUND' } })
  })
})
