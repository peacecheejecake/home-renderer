import { updateEntity } from '@home-renderer/scene-core'
import { describe, expect, it } from 'vitest'
import { ROOM, world, type Tab } from './helpers.ts'

const rename = (tab: Tab, name: string) => {
  const result = tab.client.submit({ label: `이름 ${name}`, changes: updateEntity(tab.client.view()!, 'rooms', 'room-living', { name }) })
  if (!result.ok) throw new Error(result.reason)
  return result.batchId
}

describe('앱 연결에 쓰는 것 (M3-14)', () => {
  it('되돌리기·브랜치 삭제 예고를 받으면 처리 예정 시각과 함께 알린다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    const sentAt = w.clock.now()
    w.room.upcoming('reset', 3000)
    await w.run(10)
    const [event] = a.of('upcoming')
    expect(event?.action).toBe('reset')
    expect(event!.at).toBeGreaterThanOrEqual(sentAt + 3000)
    expect(event!.at).toBeLessThanOrEqual(sentAt + 3010)
    w.room.upcoming('branchGone', 1000)
    await w.run(10)
    expect(a.of('upcoming').map((e) => e.action)).toEqual(['reset', 'branchGone'])
  })

  it('force로 다시 연결하면 연결된 것으로 보이던 탭도 새로 hello를 보내고 그사이 잃은 확정을 받는다', async () => {
    let dead = false
    const w = world({ net: { dropServerMessage: () => dead } })
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    // 화면이 꺼진 동안 소켓이 알림 없이 죽은 상태: 서버가 보낸 것이 오지 않는다.
    dead = true
    rename(b, '꺼진 동안')
    await w.run(100)
    dead = false
    expect(a.client.state.status).toBe('online')
    expect(a.client.view()!.rooms['room-living']!.name).not.toBe('꺼진 동안')
    const hellos = w.room.hellos.length
    a.client.reconnectNow()
    await w.run(10)
    expect(w.room.hellos.length).toBe(hellos)
    a.client.reconnectNow({ force: true })
    await w.run(100)
    expect(w.room.hellos.length).toBe(hellos + 1)
    expect(a.client.view()!.rooms['room-living']!.name).toBe('꺼진 동안')
  })

  it('실행 취소와 다시 실행의 이름을 알려 준다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    expect(a.client.undoLabel()).toBeNull()
    rename(a, '하나')
    rename(a, '둘')
    await w.run(100)
    expect(a.client.undoLabel()).toBe('이름 둘')
    expect(a.client.undo().ok).toBe(true)
    await w.run(100)
    expect(a.client.undoLabel()).toBe('이름 하나')
    expect(a.client.redoLabel()).toBe('이름 둘')
  })

  it('보낸 편집의 확정을 받은 자리에서 바로 실행 취소해도 그 편집을 되돌린다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    const before = a.client.view()!.rooms['room-living']!.name
    rename(a, '바로 되돌림')
    expect(a.client.undo()).toEqual({ ok: false, reason: 'waiting' })
    const results: unknown[] = []
    a.client.on((event) => {
      if (event.type === 'confirmed' && results.length === 0) results.push(a.client.undo())
    })
    await w.run(100)
    expect(results).toEqual([expect.objectContaining({ ok: true, cancelled: false })])
    await w.run(100)
    expect(w.room.scene.rooms['room-living']!.name).toBe(before)
    expect(a.client.redoLabel()).toBe('이름 바로 되돌림')
  })
})

describe('끊긴 사이의 되돌리기 (M3-14에서 보완)', () => {
  it('다시 연결한 welcome에 자동 커밋 브랜치가 있으면 보낼 수 없게 된 묶음에 그 브랜치를 남긴다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    a.offline()
    await w.run()
    rename(a, '끊긴 동안')
    const scene = structuredClone(w.room.scene)
    scene.rooms['room-living']!.name = '되돌린 거실'
    w.room.reset(scene, 'auto-1')
    a.online()
    await w.run()
    expect(a.client.stranded().map((s) => [s.reason, s.autoCommitBranch, s.canMove])).toEqual([['epoch', 'auto-1', true]])
    expect(a.of('reset').at(-1)).toEqual({ type: 'reset', epoch: 2, autoCommitBranch: 'auto-1' })
  })
})

describe('권한 회수와 장면 사본 (M3-14에서 보완)', () => {
  it('볼 권한이 없어지면 이 방의 장면 사본을 지우고, 보내지 못한 묶음과 다른 방의 사본은 남긴다', async () => {
    const w = world()
    const browser = w.browser()
    const a = await browser.open()
    await w.run(3000)
    expect(await browser.store.readScene(ROOM)).not.toBeNull()
    await browser.store.writeScene('space-2/main', { scene: w.room.scene, seq: 1, epoch: 1 })
    a.offline()
    await w.run()
    rename(a, '회수 전 편집')
    w.room.revoke()
    a.online()
    await w.run(3000)
    expect(a.client.state.status).toBe('forbidden')
    expect(await browser.store.readScene(ROOM)).toBeNull()
    expect(await browser.store.readScene('space-2/main')).not.toBeNull()
    expect((await browser.store.read(ROOM, a.client.clientId)).batches).toHaveLength(1)
    // 그 뒤에 장면이 바뀌어도 다시 쓰지 않는다.
    await w.run(3000)
    expect(await browser.store.readScene(ROOM)).toBeNull()
  })
})
