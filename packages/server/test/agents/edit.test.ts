import type { EditStep, HomeState } from '@home-renderer/mcp'
import type { Change, Scene } from '@home-renderer/scene-core'
import { afterEach, describe, expect, it } from 'vitest'
import { runTool } from '@home-renderer/mcp'
import { AgentConnection } from '../../src/agents/connection.ts'
import { AgentHost } from '../../src/agents/host.ts'
import { principalOfToken } from '../../src/agents/tokens.ts'
import { mcpClient, rid, startAgents, TWO_ROOMS, type AgentHarness, type Json } from './helpers.ts'

let a: AgentHarness | null = null
afterEach(async () => {
  await a?.close()
  a = null
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const roomId = (scene: Scene, name: string) => Object.values(scene.rooms).find((r) => r.name === name)!.id
const rename = (id: string, name: string): Change => ({ type: 'patch', kind: 'rooms', id, set: { name }, unset: [] })

async function setup() {
  a = await startAgents()
  const agent = await mcpClient(a.mcpUrl, a.token().secret)
  await agent.call('edit_home', { request_id: rid('build'), home_id: a.f.spaceId, label: '방', edits: TWO_ROOMS })
  await agent.close()
  const token = a.agents.tokens.verify(a.token().secret, a.h.clock.now)!
  const host = new AgentHost(a.agents.deps, principalOfToken(token))
  const scene = await a.scene(a.f.spaceId)
  return { host, living: roomId(scene, '거실'), bedroom: roomId(scene, '침실') }
}

const stepOf = (make: (home: HomeState) => Change[], wait = 0) => {
  const calls: HomeState[] = []
  const step = async (home: HomeState): Promise<EditStep> => {
    calls.push(home)
    const changes = make(home)
    if (wait) await sleep(wait)
    return { batch: { id: 'b', actor: { type: 'agent', name: '느린 에이전트' }, label: '계산', changes }, reply: { isError: false, body: { message: 'ok', batch_id: 'b' } } }
  }
  return { step, calls }
}

const request = (id: string) => ({ id: `${id}-7k2m9qxd`, agent: '느린 에이전트', fingerprint: id })

describe('에이전트의 계산은 방의 차례 밖에서 한다(계획 6장)', () => {
  it('에이전트가 오래 계산하는 동안 같은 집의 사람 편집은 기다리지 않는다(p95 300ms 기준)', async () => {
    const { host, living, bedroom } = await setup()
    const { step } = stepOf(() => [rename(bedroom, '안방')], 1500)
    const agentEdit = host.edit(request('slow'), a!.f.spaceId, step)
    await sleep(20)
    const took: number[] = []
    for (let i = 0; i < 20; i++) {
      const start = performance.now()
      await a!.editAsUser(a!.f.spaceId, () => [rename(living, `거실 ${i}`)])
      took.push(performance.now() - start)
    }
    took.sort((x, y) => x - y)
    const p95 = took[Math.ceil(took.length * 0.95) - 1]!
    // 계산이 끝나기 전에 사람 편집이 모두 끝났다.
    expect(p95).toBeLessThan(300)
    expect((await a!.scene(a!.f.spaceId)).rooms[bedroom]!.name).toBe('침실')
    const outcome = await agentEdit
    expect(outcome.reply.isError).toBe(false)
    const scene = await a!.scene(a!.f.spaceId)
    expect(scene.rooms[bedroom]!.name).toBe('안방')
    expect(scene.rooms[living]!.name).toBe('거실 19')
  })

  it('계산하는 사이 같은 요소를 사람이 고쳤으면 새 장면으로 다시 계산한다', async () => {
    const { host, living } = await setup()
    let first = true
    const { step, calls } = stepOf((home) => {
      if (first) {
        first = false
        // 계산 중에 사람이 같은 방을 고친다.
        void a!.editAsUser(a!.f.spaceId, () => [rename(living, '사람이 고친 거실')])
      }
      return [rename(living, `${home.scene.rooms[living]!.name}!`)]
    }, 50)
    const outcome = await host.edit(request('stale'), a!.f.spaceId, step)
    expect(outcome.reply.isError).toBe(false)
    expect(calls).toHaveLength(2)
    expect(calls[1]!.scene.rooms[living]!.name).toBe('사람이 고친 거실')
    expect((await a!.scene(a!.f.spaceId)).rooms[living]!.name).toBe('사람이 고친 거실!')
  })

  it('다른 요소만 바뀌었으면 다시 계산하지 않고 넘긴다', async () => {
    const { host, living, bedroom } = await setup()
    let first = true
    const { step, calls } = stepOf(() => {
      if (first) {
        first = false
        void a!.editAsUser(a!.f.spaceId, () => [rename(bedroom, '안방')])
      }
      return [rename(living, '큰 거실')]
    }, 50)
    await host.edit(request('other'), a!.f.spaceId, step)
    expect(calls).toHaveLength(1)
    const scene = await a!.scene(a!.f.spaceId)
    expect([scene.rooms[living]!.name, scene.rooms[bedroom]!.name]).toEqual(['큰 거실', '안방'])
  })

  it('두 번 다시 계산해도 겹치면 마지막은 방의 차례 안에서 계산해 적용한다', async () => {
    const { host, living } = await setup()
    let n = 0
    const { step, calls } = stepOf((home) => {
      void a!.editAsUser(a!.f.spaceId, () => [rename(living, `사람 ${++n}`)])
      return [rename(living, `${home.scene.rooms[living]!.name} 고침`)]
    }, 30)
    const outcome = await host.edit(request('busy'), a!.f.spaceId, step)
    expect(outcome.reply.isError).toBe(false)
    // 처음, 다시 두 번(차례 밖), 마지막 한 번(차례 안)
    expect(calls).toHaveLength(4)
    expect(calls[3]!.scene.rooms[living]!.name).toBe('사람 3')
    await sleep(50)
    expect((await a!.scene(a!.f.spaceId)).rooms[living]!.name).toBe('사람 4')
  })
})

describe('계산하는 동안 사람이 더한 딸린 요소를 함께 지우지 않는다', () => {
  /** 에이전트가 계산을 마친 직후(넘기기 전) 사람이 무엇인가 하게 한다. */
  async function withPause(during: () => Promise<void>) {
    const { living, bedroom } = await setup()
    const token = a!.agents.tokens.verify(a!.token().secret, a!.h.clock.now)!
    const host = new AgentHost(a!.agents.deps, principalOfToken(token))
    const edit = host.edit.bind(host)
    let first = true
    host.edit = (req, id, step) => edit(req, id, async (home) => {
      const result = await step(home)
      if (first) {
        first = false
        await during()
      }
      return result
    })
    return { connection: new AgentConnection(host, token.userId), living, bedroom }
  }
  const remove = (connection: AgentConnection, target: string, n: string) =>
    runTool(connection, { tool: 'edit_home', agent: '시험', input: { request_id: rid(n), home_id: a!.f.spaceId, label: '지우기', edits: [{ action: 'remove', target }] } }, (e) => console.error('INTERNAL', e))

  /** 에이전트로 더한 요소를 사람의 것(출처 없음)으로 바꾼다. */
  async function asUser(kind: 'openings' | 'fixtures' | 'dividers', make: () => Promise<unknown>) {
    const before = new Set(Object.keys((await a!.scene(a!.f.spaceId))[kind]))
    await make()
    const scene = await a!.scene(a!.f.spaceId)
    const id = Object.keys(scene[kind]).find((k) => !before.has(k))!
    const { provenance: _, ...entity } = scene[kind][id] as unknown as Record<string, unknown>
    // 같은 자리에 사람이 만든 것(출처 없음)으로 바꿔 둔다.
    const mine = `${id}-user`
    await a!.editAsUser(a!.f.spaceId, () => [{ type: 'remove', kind, id }, { type: 'put', kind, entity: { ...entity, id: mine } }] as Change[])
    return mine
  }
  const other = () => mcpClient(a!.mcpUrl, a!.token().secret, '다른 에이전트')

  it('방을 지우는 동안 사람이 그 방에 사진을 올리면 다시 계산해 허락을 묻는다', async () => {
    const { connection, living } = await withPause(() => a!.editAsUser(a!.f.spaceId, () => [
      { type: 'put', kind: 'photos', entity: { id: 'photo-1', roomId: living, imageId: 'img-1', width: 10, height: 10 } },
    ]))
    const reply = await remove(connection, '거실', 'photo')
    expect(reply.body).toMatchObject({ applied: false })
    expect((reply.body.needs as Json).allow_remove).toContainEqual(expect.objectContaining({ kind: 'photos', id: 'photo-1' }))
    expect(Object.keys((await a!.scene(a!.f.spaceId)).photos)).toEqual(['photo-1'])
  })

  it('벽을 지우는 동안 사람이 그 벽에 문을 달면 다시 계산해 허락을 묻는다', async () => {
    let door = ''
    const { connection } = await withPause(async () => {
      const c = await other()
      door = await asUser('openings', () => c.call('edit_home', { request_id: rid('door'), home_id: a!.f.spaceId, label: '문', edits: [{ action: 'add_opening', kind: 'door', wall: { room: '침실', side: 'right' } }] }))
      await c.close()
    })
    // 문이 달릴 벽(침실 오른쪽)을 계산 전에 찾아 둔다. 그 벽을 지운다.
    const scene = await a!.scene(a!.f.spaceId)
    const bedroom = roomId(scene, '침실')
    const walls = Object.values(scene.walls).filter((w) => w.start.x === w.end.x)
    const right = walls.reduce((best, w) => (w.start.x > best.start.x ? w : best), walls[0]!)
    void bedroom
    const reply = await remove(connection, right.id, 'door')
    expect(reply.body).toMatchObject({ applied: false })
    expect((reply.body.needs as Json).allow_remove).toContainEqual(expect.objectContaining({ kind: 'openings', id: door }))
    expect((await a!.scene(a!.f.spaceId)).openings[door]?.position.wallId).toBe(right.id)
  })

  it('방을 지우는 동안 사람이 그 방에 설비를 두면 다시 계산한다', async () => {
    let fixture = ''
    const { connection } = await withPause(async () => {
      const c = await other()
      fixture = await asUser('fixtures', () => c.call('edit_home', {
        request_id: rid('fix'), home_id: a!.f.spaceId, label: '설비',
        edits: [{ action: 'add_fixture', kind: 'other', name: '상자', room: '거실', center: { x: 1000, y: 1000 }, size: { width: 300, depth: 300, height: 300 } }],
      }))
      await c.close()
    })
    const reply = await remove(connection, '거실', 'fix')
    // 설비가 방에 딸려 함께 지워지는 구조라면 허락을 묻고, 딸리지 않으면 설비는 그대로 남는다. 어느 쪽이든 사람의 설비는 남는다.
    expect(reply.isError).toBe(false)
    expect((await a!.scene(a!.f.spaceId)).fixtures[fixture]).toBeDefined()
  })
})
