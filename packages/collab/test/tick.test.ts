import { updateEntity } from '@home-renderer/scene-core'
import { describe, expect, it } from 'vitest'
import { COLLAB_LIMITS, DEFAULT_TIMING } from '../src/index.ts'
import { world, type Tab } from './helpers.ts'

const edit = (tab: Tab, name: string) => {
  const result = tab.client.submit({ label: '이름', changes: updateEntity(tab.client.view()!, 'rooms', 'room-living', { name }) })
  if (!result.ok) throw new Error(result.reason)
  return result.batchId
}

describe('서버의 tick (M3-7에서 넘어온 일)', () => {
  it('마지막 확정을 잃은 탭은 조용한 방의 tick으로 빈틈을 알고 다시 맞춘다', async () => {
    let drop = true
    const w = world({ net: { dropServerMessage: (m) => drop && m.type === 'confirm' && m.seq === 1 && (drop = false, true) } })
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    edit(b, '마지막 편집')
    await w.run(100)
    const lagging = [a, b].find((t) => t.client.state.seq === 0)!
    expect(lagging).toBeDefined()
    // 뒤따르는 확정이 없어 빈틈을 모른다(gapTimeoutMs가 돌지 않는다).
    await w.run(COLLAB_LIMITS.tickMs - 500)
    expect(lagging.client.state.seq).toBe(0)
    await w.run(1000)
    expect(lagging.client.state.seq).toBe(1)
    expect(lagging.client.view()).toEqual(w.room.scene)
    expect(w.room.ticks).toBeGreaterThan(0)
  })

  it('tick의 세대가 다르면(되돌리기 알림을 잃었다) 다시 연결해 새 장면을 받는다', async () => {
    let drop = true
    const w = world({ net: { dropServerMessage: (m) => drop && m.type === 'reset' && (drop = false, true) } })
    const a = await w.browser().open()
    await w.run()
    const scene = structuredClone(w.room.scene)
    scene.rooms['room-living']!.name = '되돌린 거실'
    w.room.reset(scene)
    await w.run(100)
    expect(a.client.state.epoch).toBe(1)
    await w.run(COLLAB_LIMITS.tickMs + 500)
    expect(a.client.state.epoch).toBe(2)
    expect(a.client.view()!.rooms['room-living']!.name).toBe('되돌린 거실')
    expect(a.of('reset').map((e) => e.epoch)).toEqual([2])
  })

  it('번호가 같은 tick은 아무것도 하지 않는다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    const hellos = w.room.hellos.length
    await w.run(COLLAB_LIMITS.tickMs * 5)
    expect(w.room.ticks).toBeGreaterThanOrEqual(4)
    expect(w.room.hellos.length).toBe(hellos)
    expect(a.client.state.status).toBe('online')
  })

  it('연결된 채 서버에서 아무것도 오지 않으면 liveTimeoutMs 뒤에 다시 연결한다(반쯤 끊긴 연결)', async () => {
    let dead = false
    const w = world({ net: { dropServerMessage: () => dead } })
    const a = await w.browser().open()
    await w.run()
    const hellos = w.room.hellos.length
    dead = true
    // 마지막으로 받은 것은 첫 w.run()의 처음(welcome)이다.
    await w.run(DEFAULT_TIMING.liveTimeoutMs - 1100)
    expect(a.client.state.status).toBe('online')
    expect(w.room.hellos.length).toBe(hellos)
    await w.run(200)
    expect(w.room.hellos.length).toBe(hellos + 1)
    expect(a.client.state.status).toBe('connecting')
    // welcome도 오지 않는 연결은 다시 liveTimeoutMs 뒤에 버린다.
    await w.run(DEFAULT_TIMING.liveTimeoutMs)
    expect(w.room.hellos.length).toBe(hellos + 2)
    dead = false
    await w.run(DEFAULT_TIMING.liveTimeoutMs + 1000)
    expect(a.client.state.status).toBe('online')
    edit(a, '살아남')
    await w.run()
    expect(a.client.state.pending).toBe(0)
  })
})
