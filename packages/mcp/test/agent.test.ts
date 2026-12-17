import { describe, expect, it } from 'vitest'
import { rid, sound, twoRooms, type Json } from './helpers.ts'

const room = (body: Json, name: string) => body.rooms.find((r: Json) => r.name === name)

describe('좌표를 모르는 사람의 부탁', () => {
  it('방 두 개짜리 집을 좌표 없이 만든다', async () => {
    const { home, scene, built } = await twoRooms()
    const body = await home()
    expect(room(body, '거실')).toMatchObject({ width: 5000, depth: 4000, area_m2: 20, next_to: { right: ['침실'], left: ['outside'] }, set_by: 'ai' })
    expect(room(body, '침실')).toMatchObject({ width: 3000, depth: 4000, next_to: { left: ['거실'] } })
    expect(body.openings[0].connects.toSorted()).toEqual(['거실', '침실'])
    expect(body.issues.total).toBe(0)
    // 맞닿은 벽은 하나를 함께 쓴다.
    expect(Object.keys(scene().walls)).toHaveLength(7)
    expect(built.created.find((c: Json) => c.kind === 'openings')).toMatchObject({ type: 'door', connects: expect.arrayContaining(['거실', '침실']) })
  })

  it('이어서 일상적인 변경 열 가지를 한다', async () => {
    const { id, edit, call, home, scene } = await twoRooms()
    const ok = async (...edits: object[]) => {
      const body = await edit(id, edits)
      expect(body, JSON.stringify(body)).toMatchObject({ isError: false, applied: true })
      expect(body.skipped).toBeUndefined()
      expect(body.new_issues, JSON.stringify(body)).toBeUndefined()
      return body
    }
    // 1. 거실을 아래로 50cm 넓혀 줘
    expect((await ok({ action: 'resize_room', room: '거실', side: 'down', by: 500 })).rooms).toEqual([
      expect.objectContaining({ name: '거실', before: { width: 5000, depth: 4000, area_m2: 20 }, after: { width: 5000, depth: 4500, area_m2: 22.5 } })])
    // 2. 침실 폭을 3.5m로
    expect((await ok({ action: 'resize_room', room: '침실', side: 'right', to: 3500 })).rooms[0].after.width).toBe(3500)
    // 3. 거실 위에 주방을 붙이고 싱크대를 놓아 줘
    const kitchen = await ok({ action: 'add_room', name: '주방', type: 'kitchen', depth: 2500, attach: { room: '거실', side: 'up' } },
      { action: 'add_fixture', kind: 'kitchen-counter', room: '주방', against: 'up' })
    expect(kitchen.created.at(-1)).toMatchObject({ type: 'kitchen-counter', room: '주방', front: 'down' })
    // 4. 거실과 주방 사이 벽을 터 줘
    await ok({ action: 'join_rooms', rooms: ['거실', '주방'] })
    expect(room(await home(), '거실').next_to.up).toEqual(['주방'])
    // 5. 침실 위에 화장실을 만들고 문과 변기를 놓아 줘
    await ok({ action: 'add_room', name: '화장실', type: 'bathroom', width: 1500, depth: 2000, attach: { room: '침실', side: 'up', align: 'end' } },
      { action: 'add_opening', kind: 'door', wall: { between: ['침실', '화장실'] }, at: { from: 'left', distance: 200 }, opens_to: '화장실', hinge: 'left' },
      { action: 'add_fixture', kind: 'toilet', room: '화장실', against: 'right' })
    const details = await call('get_home_details', { home_id: id, room: '화장실' })
    expect(details.openings[0]).toMatchObject({ distance_from_ends: { left: 200 }, opens_to: '화장실', hinge: 'left' })
    // 6. 침실 아래쪽에 2m 창을 내 줘
    const window = await ok({ action: 'add_opening', kind: 'window', wall: { room: '침실', side: 'down' }, width: 2000 })
    // 7. 그 창을 왼쪽으로 30cm 옮겨 줘
    const windowId = window.created[0].id
    await ok({ action: 'move_opening', opening: windowId, toward: 'left', distance: 300 })
    expect((await call('get_home_details', { home_id: id, ids: [windowId] })).openings[0].distance_from_ends).toEqual({ left: 450, right: 1050 })
    // 8. 거실과 침실 사이 벽을 침실 쪽으로 30cm 밀어 줘
    const moved = await ok({ action: 'move_wall', wall: { between: ['거실', '침실'] }, toward: 'right', distance: 300 })
    expect(moved.rooms.find((r: Json) => r.name === '침실').after.width).toBe(3200)
    // 9. 침실 이름을 안방으로 바꾸고 바닥을 나무색으로
    await ok({ action: 'update_room', room: '침실', name: '안방', floor_color: '#c8a27a' })
    // 10. 화장실은 필요 없으니 없애 줘. 아니다, 되돌려 줘
    const removed = await ok({ action: 'remove', target: '화장실', with_walls: true })
    expect(room(await home(), '화장실')).toBeUndefined()
    expect(await call('undo_edit', { request_id: rid('undo'), home_id: id, batch_id: removed.batch_id })).toMatchObject({ isError: false, undone: true })

    const last = await home()
    expect(last.rooms.map((r: Json) => r.name).toSorted()).toEqual(['거실', '안방', '주방', '화장실'])
    expect(sound(scene())).toEqual([])
    // 수평·수직이던 벽은 그대로 수평·수직이다.
    for (const w of Object.values(scene().walls)) expect(w.start.x === w.end.x || w.start.y === w.end.y).toBe(true)
    expect(JSON.stringify(last).length).toBeLessThan(4000)
  })

  it('중심선 치수와 안목치수를 구분한다', async () => {
    const { id, edit, home } = await twoRooms()
    await edit(id, [{ action: 'add_room', name: '방3', width: 3000, depth: 2000, size_basis: 'center', attach: { room: '거실', side: 'left' } }])
    expect(room(await home(), '방3')).toMatchObject({ width: 2900, depth: 1900 })
  })

  it('방을 나누면 이름은 말한 쪽에 붙고 나머지는 원래 방으로 남는다', async () => {
    for (const from of ['left', 'right', 'up', 'down']) {
      const { id, edit, home } = await twoRooms()
      await edit(id, [{ action: 'split_room', room: '거실', with: 'wall', from, size: 1200, name: '드레스룸' }])
      const body = await home()
      const beside = from === 'left' || from === 'right'
      expect(room(body, '드레스룸')).toMatchObject(beside ? { width: 1200, depth: 4000 } : { width: 5000, depth: 1200 })
      expect(room(body, '거실')).toMatchObject(beside ? { width: 3700, depth: 4000 } : { width: 5000, depth: 2700 })
    }
  })

  it('두 방을 하나로 합친다. 다른 방도 쓰는 벽은 두 방 사이만 튼다', async () => {
    const { id, edit, home, scene } = await twoRooms()
    await edit(id, [{ action: 'add_room', name: '작은방', width: 2000, depth: 1500, attach: { room: '침실', side: 'right' } }])
    const body = await edit(id, [{ action: 'join_rooms', rooms: ['침실', '작은방'], keep: '침실' }])
    expect(body).toMatchObject({ applied: true })
    expect((await home()).rooms.map((r: Json) => r.name)).toEqual(['거실', '침실'])
    expect(sound(scene())).toEqual([])
  })

  it('벽을 그릴 수 없으면 이유와 고칠 방법을 알리고 집을 바꾸지 않는다', async () => {
    const { id, edit, scene } = await twoRooms()
    await edit(id, [{ action: 'add_room', name: '주방', depth: 2500, attach: { room: '거실', side: 'up' } }])
    const before = scene()
    const cases: [object, RegExp][] = [
      [{ action: 'add_room', name: 'x', width: 3000, depth: 3000 }, /attach/],
      [{ action: 'add_room', name: 'x', width: 3000, depth: 4000, attach: { room: '침실', side: 'left' } }, /다른 방 안|이미 벽/],
      [{ action: 'add_room', name: 'x', width: 3050, depth: 2000, attach: { room: '침실', side: 'up', align: 'end' } }, /50mm 조절/],
      [{ action: 'add_opening', kind: 'door', wall: { between: ['거실', '침실'] } , width: 5000 }, /가장 넓은 빈자리/],
      [{ action: 'move_wall', wall: { between: ['거실', '침실'] }, toward: 'up', distance: 100 }, /left나 right/],
      [{ action: 'move_wall', wall: { between: ['거실', '침실'] }, toward: 'right', distance: 9000 }, /최대/],
      [{ action: 'resize_room', room: '서재', side: 'right', by: 100 }, /그런 방이 없습니다/],
      [{ action: 'remove', target: 'none' }, /없습니다/],
    ]
    for (const [e, reason] of cases) {
      const body = await edit(id, [{ action: 'set_ceiling_height', height: 2500 }, e])
      expect(body, JSON.stringify(e)).toMatchObject({ isError: true, edit: 1, reason: expect.stringMatching(reason) })
      expect(scene()).toBe(before)
    }
  })
})
