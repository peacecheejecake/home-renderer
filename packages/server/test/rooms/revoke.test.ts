import { afterEach, describe, expect, it } from 'vitest'
import { Browser } from '../helpers.ts'
import { LiveClient, sleep, startRooms, thickness, type RoomHarness } from './helpers.ts'

let r: RoomHarness
afterEach(async () => {
  await r?.close()
})

describe('기준 4: 권한을 회수하면', () => {
  it('그 사람의 모든 탭이 1초 안에 닫힌다', async () => {
    r = await startRooms()
    const second = new Browser(r.h)
    await second.login('writer')
    const tabs = [await LiveClient.open(r.f.writer, r.path()), await LiveClient.open(second, r.path())]
    await Promise.all(tabs.map((t) => t.hello()))
    const owner = await LiveClient.open(r.f.owner, r.path())
    await owner.hello()
    const started = performance.now()
    expect((await r.f.owner.request('DELETE', `/api/spaces/${r.f.spaceId}/members/${r.f.ids.writer}`)).status).toBe(204)
    expect(await Promise.all(tabs.map((t) => t.closed(1000)))).toEqual([4403, 4403])
    expect(performance.now() - started).toBeLessThan(1000)
    for (const t of tabs) expect(t.messages.at(-1)).toEqual({ type: 'closed', reason: 'FORBIDDEN' })
    expect(owner.closeCode).toBeNull()
  })

  it('회수 직전에 보내 차례를 기다리던 묶음은 적용하지 않는다', async () => {
    r = await startRooms()
    const writer = await LiveClient.open(r.f.writer, r.path())
    const owner = await LiveClient.open(r.f.owner, r.path())
    await writer.hello()
    await owner.hello()
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    // 방의 차례를 붙잡아 writer의 묶음이 줄에서 기다리게 한다.
    let release!: () => void
    const held = room.exclusive(() => new Promise<void>((resolve) => { release = resolve }))
    for (let i = 1; i <= 5; i++) writer.submit([thickness('w1', 200 + i)])
    await sleep(30)
    expect(room.pending).toBe(6)
    expect((await r.f.owner.request('DELETE', `/api/spaces/${r.f.spaceId}/members/${r.f.ids.writer}`)).status).toBe(204)
    release()
    await held
    expect(await writer.closed()).toBe(4403)
    await room.exclusive(() => {})
    expect(room.view.seq).toBe(0)
    expect(room.view.scene.walls.w1!.thickness).toBe(100)
    expect(owner.confirms()).toHaveLength(0)
  })

  it('소켓을 닫지 못한 회수(다른 경로로 DB만 바뀐 경우)도 다음 묶음에서 막는다', async () => {
    r = await startRooms()
    const writer = await LiveClient.open(r.f.writer, r.path())
    await writer.hello()
    writer.submit([thickness('w1', 150)])
    expect(await writer.result(1)).toMatchObject({ type: 'confirm' })
    // 역할 낮추기를 저장소에서 직접 한다. 연결 목록의 닫기를 거치지 않는다.
    await r.h.store.setMemberRole(r.f.spaceId, r.f.ids.writer, 'reader')
    writer.submit([thickness('w1', 160)])
    expect(await writer.closed()).toBe(4403)
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    expect(room.view.scene.walls.w1!.thickness).toBe(150)
  })

  it('로그아웃하면 그 세션의 연결이 닫히고 묶음을 적용하지 않는다', async () => {
    r = await startRooms()
    const writer = await LiveClient.open(r.f.writer, r.path())
    await writer.hello()
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    let release!: () => void
    const held = room.exclusive(() => new Promise<void>((resolve) => { release = resolve }))
    writer.submit([thickness('w1', 150)])
    await sleep(20)
    expect((await r.f.writer.request('POST', '/auth/logout')).status).toBeLessThan(400)
    release()
    await held
    expect(await writer.closed()).toBe(4403)
    await room.exclusive(() => {})
    expect(room.view.seq).toBe(0)
  })
})
