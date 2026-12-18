import type { Scene } from '@home-renderer/scene-core'
import { afterEach, describe, expect, it } from 'vitest'
import { LiveClient } from '../rooms/helpers.ts'
import { mcpClient, rawMcp, rid, startAgents, TWO_ROOMS, type AgentHarness, type Json } from './helpers.ts'

let a: AgentHarness | null = null
afterEach(async () => {
  await a?.close()
  a = null
})

const roomId = (scene: Scene, name: string) => Object.values(scene.rooms).find((r) => r.name === name)!.id

async function homeWithRooms(h: AgentHarness, secret: string, name = '시험 집') {
  const agent = await mcpClient(h.mcpUrl, secret)
  const { home } = await agent.call('create_home', { request_id: rid(`c-${name}`), name })
  const built = await agent.call('edit_home', { request_id: rid(`b-${name}`), home_id: home.id, label: '방 두 개', edits: TWO_ROOMS })
  expect(built).toMatchObject({ isError: false, applied: true })
  return { agent, homeId: home.id as string, batchId: built.batch_id as string }
}

describe('토큰 경로(로그인한 사람)', () => {
  it('만들면 비밀값을 한 번만 주고, 목록에는 비밀값과 해시가 없다', async () => {
    a = await startAgents()
    const made = await a.f.owner.request('POST', '/api/agent-tokens', {
      json: { name: '노트북 Claude Code', homes: 'all', access: 'write', photos: false, library: 'read', expiresInDays: 30 },
    })
    expect(made.status).toBe(201)
    expect(made.data.secret).toMatch(/^hra_/)
    expect(made.data.mcpUrl).toBe('http://localhost:5331/mcp')
    const listed = await a.f.owner.get('/api/agent-tokens')
    expect(listed.status).toBe(200)
    expect(listed.data.tokens).toHaveLength(1)
    expect(JSON.stringify(listed.data)).not.toContain(made.data.secret)
    expect(listed.data.tokens[0]).not.toHaveProperty('token_hash')
    // 남의 목록에는 없다
    expect((await a.f.writer.get('/api/agent-tokens')).data.tokens).toEqual([])
  })

  it('구성원이 아닌 집은 고를 수 없고, 기간은 1~365일이다', async () => {
    a = await startAgents()
    const base = { name: 't', access: 'read', photos: false, library: 'none', expiresInDays: 30 }
    expect((await a.f.outsider.request('POST', '/api/agent-tokens', { json: { ...base, homes: [a.f.spaceId] } })).status).toBe(422)
    expect((await a.f.owner.request('POST', '/api/agent-tokens', { json: { ...base, homes: 'all', expiresInDays: 366 } })).status).toBe(422)
    expect((await a.f.owner.request('POST', '/api/agent-tokens', { json: { ...base, homes: 'all', expiresInDays: 0 } })).status).toBe(422)
    expect((await a.f.owner.request('POST', '/api/agent-tokens', { json: { ...base, homes: [a.f.spaceId] } })).status).toBe(201)
  })

  it('로그인하지 않았거나 Origin이 없으면 만들 수 없다', async () => {
    a = await startAgents()
    const json = { name: 't', homes: 'all', access: 'read', photos: false, library: 'none', expiresInDays: 1 }
    expect((await a.f.anonymous.request('POST', '/api/agent-tokens', { json })).status).toBe(401)
    expect((await a.f.owner.request('POST', '/api/agent-tokens', { json, origin: null })).status).toBe(403)
  })

  it('회수하면 다음 요청부터 막힌다. 남의 토큰은 회수할 수 없다', async () => {
    a = await startAgents()
    const { secret, id } = a.token()
    const agent = await mcpClient(a.mcpUrl, secret)
    expect((await agent.call('list_homes', {})).isError).toBe(false)
    expect((await a.f.writer.request('DELETE', `/api/agent-tokens/${id}`)).status).toBe(404)
    expect((await a.f.owner.request('DELETE', `/api/agent-tokens/${id}`)).status).toBe(204)
    await expect(agent.call('list_homes', {})).rejects.toThrow()
    expect((await rawMcp(a.mcpUrl, { authorization: `Bearer ${secret}` })).status).toBe(401)
    await agent.close().catch(() => {})
  })
})

describe('/mcp의 인증', () => {
  it('토큰이 없거나 맞지 않거나 만료됐으면 401이고 Bearer를 알린다', async () => {
    a = await startAgents()
    const none = await rawMcp(a.mcpUrl, {})
    expect(none.status).toBe(401)
    expect(none.headers.get('www-authenticate')).toMatch(/^Bearer/)
    expect((await rawMcp(a.mcpUrl, { authorization: 'Bearer hra_wrong' })).status).toBe(401)
    const { secret } = a.token({ expiresAt: a.h.clock.now + 1000 })
    expect((await rawMcp(a.mcpUrl, { authorization: `Bearer ${secret}` })).status).toBe(200)
    a.h.clock.now += 2000
    expect((await rawMcp(a.mcpUrl, { authorization: `Bearer ${secret}` })).status).toBe(401)
  })

  it('토큰은 주소로 받지 않는다', async () => {
    a = await startAgents()
    const { secret } = a.token()
    expect((await rawMcp(`${a.mcpUrl}?token=${secret}`, {})).status).toBe(401)
    expect((await rawMcp(`${a.mcpUrl}?access_token=${secret}`, {})).status).toBe(401)
    expect((await rawMcp(`${a.mcpUrl}`, { 'x-token': secret })).status).toBe(401)
  })

  it('브라우저에서 보낸 요청(Origin)은 받지 않는다', async () => {
    a = await startAgents()
    const { secret } = a.token()
    expect((await rawMcp(a.mcpUrl, { authorization: `Bearer ${secret}`, origin: 'https://evil.example' })).status).toBe(403)
    expect((await rawMcp(a.mcpUrl, { authorization: `Bearer ${secret}`, origin: 'http://localhost:5304' })).status).toBe(403)
  })

  it('맞지 않는 토큰을 많이 보낸 주소는 잠시 맞는 토큰도 막는다', async () => {
    a = await startAgents({ strangersPerMinute: 2 })
    const { secret } = a.token()
    await rawMcp(a.mcpUrl, { authorization: 'Bearer hra_a' })
    await rawMcp(a.mcpUrl, { authorization: 'Bearer hra_b' })
    expect((await rawMcp(a.mcpUrl, { authorization: `Bearer ${secret}` })).status).toBe(429)
    a.h.clock.now += 61_000
    expect((await rawMcp(a.mcpUrl, { authorization: `Bearer ${secret}` })).status).toBe(200)
  })

  it('세션 id는 받은 토큰에 묶여 다른 토큰으로 보내면 없는 세션이다(M3-18 보안)', async () => {
    a = await startAgents()
    const mine = a.token()
    const other = a.token({ access: 'read' }, a.f.ids.writer)
    const opened = await rawMcp(a.mcpUrl, { authorization: `Bearer ${mine.secret}` })
    const session = opened.headers.get('mcp-session-id')!
    expect(session).toMatch(/^[0-9a-f-]{36}\.[\w-]+\.[\w-]{22}$/)
    const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    const send = (secret: string, id: string) =>
      rawMcp(a!.mcpUrl, { authorization: `Bearer ${secret}`, 'mcp-session-id': id, 'mcp-protocol-version': '2025-06-18' }, list)
    expect((await send(mine.secret, session)).status).toBe(200)
    expect((await send(other.secret, session)).status).toBe(404)
    // 묶음 표시를 떼거나 바꾼 세션 id도 받지 않는다.
    const [uuid, name] = session.split('.')
    expect((await send(mine.secret, `${uuid}.${name}`)).status).toBe(404)
    expect((await send(mine.secret, `${uuid}.${name}.${'A'.repeat(22)}`)).status).toBe(404)
  })

  it('토큰마다 요청 빈도를 제한한다', async () => {
    a = await startAgents({ limits: { burst: 1, perSecond: 0.001 } })
    const agent = await mcpClient(a.mcpUrl, a.token().secret)
    expect((await agent.call('list_homes', {})).isError).toBe(false)
    expect(await agent.call('list_homes', {})).toMatchObject({ isError: true, code: 'BUSY' })
    // 다른 토큰은 따로 센다
    const other = await mcpClient(a.mcpUrl, a.token().secret)
    expect((await other.call('list_homes', {})).isError).toBe(false)
    await agent.close()
    await other.close()
  })
})

describe('도구 목록(기준 8)', () => {
  it('집 삭제, 공유 변경, 토큰 만들기 도구가 없고 사진 파일 도구는 쓸 수 없다', async () => {
    a = await startAgents()
    const agent = await mcpClient(a.mcpUrl, a.token().secret)
    const { tools } = await agent.client.listTools()
    const names = tools.map((t) => t.name)
    expect(names).toContain('edit_home')
    expect(names).toContain('list_memos')
    expect(names).not.toContain('add_furniture_photo')
    expect(names.filter((n) => /delete|share|token|member|invite/.test(n))).toEqual([])
    expect(await agent.call('add_furniture_photo', { request_id: rid('p'), furniture_id: 'x', path: '/tmp/a.jpg' })).toMatchObject({ isError: true, code: 'NOT_SUPPORTED' })
    await agent.close()
  })
})

describe('토큰 범위와 주인의 역할(기준 3)', () => {
  it('읽기 토큰은 읽기만 하고 메모도 다루지 못한다', async () => {
    a = await startAgents()
    const { homeId, agent: writer } = await homeWithRooms(a, a.token().secret)
    const reader = await mcpClient(a.mcpUrl, a.token({ access: 'read' }).secret)
    expect((await reader.call('get_home', { home_id: homeId })).isError).toBe(false)
    expect(await reader.call('edit_home', { request_id: rid('r'), home_id: homeId, label: 'x', edits: [{ action: 'update_room', room: '거실', name: 'x' }] }))
      .toMatchObject({ isError: true, code: 'FORBIDDEN' })
    expect(await reader.call('create_home', { request_id: rid('rc'), name: 'x' })).toMatchObject({ isError: true, code: 'FORBIDDEN' })
    expect(await reader.call('list_memos', { home_id: homeId })).toMatchObject({ isError: true, code: 'FORBIDDEN' })
    await reader.close()
    await writer.close()
  })

  it('고른 집 밖은 없는 집과 같고 새 집을 만들 수 없다', async () => {
    a = await startAgents()
    const { homeId: other, agent: all } = await homeWithRooms(a, a.token().secret, '다른 집')
    const agent = await mcpClient(a.mcpUrl, a.token({ homes: [a.f.spaceId] }).secret)
    const listed = await agent.call('list_homes', {})
    expect(listed.homes.map((h: Json) => h.id)).toEqual([a.f.spaceId])
    expect(await agent.call('get_home', { home_id: other })).toMatchObject({ isError: true, code: 'HOME_NOT_FOUND' })
    expect(await agent.call('create_home', { request_id: rid('c'), name: 'x' })).toMatchObject({ isError: true, code: 'FORBIDDEN' })
    expect((await agent.call('edit_home', { request_id: rid('e'), home_id: a.f.spaceId, label: '방', edits: TWO_ROOMS })).isError).toBe(false)
    await agent.close()
    await all.close()
  })

  it('주인의 역할이 줄면 토큰도 다음 요청부터 줄고, 빠지면 집이 보이지 않는다', async () => {
    a = await startAgents()
    const agent = await mcpClient(a.mcpUrl, a.token({}, a.f.ids.writer).secret)
    const edit = (n: string) => agent.call('edit_home', { request_id: rid(n), home_id: a!.f.spaceId, label: n, edits: [{ action: 'add_room', name: n, type: 'other', width: 2000, depth: 2000 }] })
    expect((await edit('방1')).isError).toBe(false)
    await a.h.store.setMemberRole(a.f.spaceId, a.f.ids.writer, 'reader')
    expect(await edit('방2')).toMatchObject({ isError: true, code: 'FORBIDDEN' })
    expect((await agent.call('get_home', { home_id: a.f.spaceId })).isError).toBe(false)
    await a.h.store.removeMember(a.f.spaceId, a.f.ids.writer)
    expect(await agent.call('get_home', { home_id: a.f.spaceId })).toMatchObject({ isError: true, code: 'HOME_NOT_FOUND' })
    expect((await agent.call('list_homes', {})).homes).toEqual([])
    await agent.close()
  })

  it('라이브러리는 토큰이 허용한 만큼만 쓴다', async () => {
    a = await startAgents()
    const bed = { name: '침대', category: 'bed', unit: 'cm', size: { width: 160, depth: 210, height: 40 } }
    const none = await mcpClient(a.mcpUrl, a.token({ library: 'none' }).secret)
    expect(await none.call('search_furniture', {})).toMatchObject({ isError: true, code: 'FORBIDDEN' })
    const read = await mcpClient(a.mcpUrl, a.token({ library: 'read' }).secret)
    expect(await read.call('register_furniture', { request_id: rid('bed'), ...bed })).toMatchObject({ isError: true, code: 'FORBIDDEN' })
    const write = await mcpClient(a.mcpUrl, a.token({ library: 'write' }).secret)
    const saved = await write.call('register_furniture', { request_id: rid('bed'), ...bed })
    expect(saved.isError).toBe(false)
    // 다시 보내도 하나만 있다
    expect((await write.call('register_furniture', { request_id: rid('bed'), ...bed })).isError).toBe(false)
    const found = await read.call('search_furniture', { text: '침대' })
    expect(found.isError).toBe(false)
    expect(found.furniture ?? found.hits ?? found.results).toHaveLength(1)
    for (const c of [none, read, write]) await c.close()
  })

  it('원본 사진을 허용하지 않은 토큰은 답에서 사진과 평면도 그림의 흔적을 받지 않지만, 계산은 전체 장면으로 해 사진을 보호한다', async () => {
    a = await startAgents()
    const { homeId, agent } = await homeWithRooms(a, a.token().secret)
    await agent.close()
    const levelId = Object.keys((await a.scene(homeId)).levels)[0]!
    const living = roomId(await a.scene(homeId), '거실')
    await a.editAsUser(homeId, () => [
      { type: 'patch', kind: 'levels', id: levelId, set: { underlay: { imageId: 'img-under', width: 100, height: 100, position: { x: 0, y: 0 }, mmPerPixel: 10 } }, unset: [] },
      { type: 'put', kind: 'photos', entity: { id: 'photo-1', roomId: living, imageId: 'img-photo', width: 100, height: 100 } },
    ])
    const hidden = await mcpClient(a.mcpUrl, a.token({ photos: false }).secret)
    const shown = await mcpClient(a.mcpUrl, a.token({ photos: true }).secret)
    const hiddenHome = JSON.stringify(await hidden.call('get_home', { home_id: homeId }))
    const shownHome = JSON.stringify(await shown.call('get_home', { home_id: homeId }))
    expect(shownHome).toContain('has_floorplan_image')
    expect(hiddenHome).not.toContain('has_floorplan_image')
    expect(JSON.parse(shownHome).home?.totals?.photos ?? JSON.parse(shownHome).totals?.photos).toBe(1)
    expect(JSON.parse(hiddenHome).home?.totals?.photos ?? JSON.parse(hiddenHome).totals?.photos).toBe(0)
    expect(JSON.stringify(await shown.call('get_home_details', { home_id: homeId, room: '거실' }))).toContain('"photos":1')
    expect(JSON.stringify(await hidden.call('get_home_details', { home_id: homeId, room: '거실' }))).not.toContain('"photos"')
    expect(JSON.stringify(await hidden.call('get_home', { home_id: homeId }))).not.toContain('img-')

    // 사용자 사진이 있는 방을 지우라고 해도 토큰 옵션과 관계없이 사진을 지키고 허락을 묻는다.
    for (const [n, client] of [['h', hidden], ['s', shown]] as const) {
      const removed = await client.call('edit_home', { request_id: rid(`rm-${n}`), home_id: homeId, label: '거실 지우기', edits: [{ action: 'remove', target: '거실' }] })
      expect(removed, n).toMatchObject({ isError: false, applied: false })
      expect(removed.needs.allow_remove, n).toContainEqual(expect.objectContaining({ kind: 'photos', id: 'photo-1' }))
      expect(Object.keys((await a.scene(homeId)).photos)).toEqual(['photo-1'])
    }
    await hidden.close()
    await shown.close()
  })
})

describe('바꾸는 도구마다 매 요청 권한을 본다(기준 3)', () => {
  it('읽기 토큰, 범위 밖 토큰, 회수한 토큰은 어느 바꾸는 도구로도 바꾸지 못한다', async () => {
    a = await startAgents()
    const owner = await mcpClient(a.mcpUrl, a.token().secret)
    const { homeId, batchId } = await homeWithRooms(a, a.token().secret)
    const memo = await owner.call('create_memo', { request_id: rid('memo'), home_id: homeId, text: '처음 글' })
    const bed = await owner.call('register_furniture', { request_id: rid('bed'), name: '침대', category: 'bed', unit: 'cm', size: { width: 160, depth: 210, height: 40 } })
    const furnitureId = bed.furniture?.id ?? bed.id
    expect(typeof furnitureId).toBe('string')
    const other = await a.h.store.createSpace({ name: '다른 집', ownerId: a.f.ids.owner, now: a.h.clock.now })
    const revokedToken = a.token()

    const tools: [string, (n: string) => Json, { library?: boolean }?][] = [
      ['edit_home', (n) => ({ request_id: rid(`e${n}`), home_id: homeId, label: 'x', edits: [{ action: 'update_room', room: '거실', name: 'x' }] })],
      ['rename_home', (n) => ({ request_id: rid(`n${n}`), home_id: homeId, name: '바뀐 이름' })],
      ['undo_edit', (n) => ({ request_id: rid(`u${n}`), home_id: homeId, batch_id: batchId })],
      ['create_memo', (n) => ({ request_id: rid(`c${n}`), home_id: homeId, text: '새 메모' })],
      ['update_memo', (n) => ({ request_id: rid(`m${n}`), home_id: homeId, memo_id: memo.memo.id, text: '고친 글' })],
      ['set_memo_done', (n) => ({ request_id: rid(`d${n}`), home_id: homeId, memo_id: memo.memo.id, done: true })],
      ['register_furniture', (n) => ({ request_id: rid(`r${n}`), name: '책상', category: 'desk', unit: 'cm', size: { width: 120, depth: 60, height: 72 } }), { library: true }],
      ['update_furniture', (n) => ({ request_id: rid(`f${n}`), furniture_id: furnitureId, name: '큰 침대' }), { library: true }],
    ]
    const snapshot = async () => ({
      scene: await a!.scene(homeId),
      name: (await a!.h.store.getSpace(homeId))!.name,
      memos: await a!.memos.storeFor({ kind: 'user', userId: a!.f.ids.owner, sessionId: 's' }).list({ homeId }),
      furniture: JSON.stringify(await owner.call('get_furniture', { furniture_id: furnitureId })),
      batches: a!.h.store.db.prepare('SELECT batch_id, undone_at FROM agent_batches').all(),
    })
    const before = await snapshot()

    const reader = await mcpClient(a.mcpUrl, a.token({ access: 'read' }).secret)
    const outside = await mcpClient(a.mcpUrl, a.token({ homes: [other.id] }).secret)
    const revoked = await mcpClient(a.mcpUrl, revokedToken.secret)
    expect((await a.f.owner.request('DELETE', `/api/agent-tokens/${revokedToken.id}`)).status).toBe(204)
    for (const [tool, input, options] of tools) {
      expect(await reader.call(tool, input('r')), `${tool} 읽기`).toMatchObject({ isError: true, code: 'FORBIDDEN' })
      if (!options?.library) expect(await outside.call(tool, input('o')), `${tool} 범위 밖`).toMatchObject({ isError: true, code: 'HOME_NOT_FOUND' })
      await expect(revoked.call(tool, input('x')), `${tool} 회수`).rejects.toThrow()
    }
    expect(await snapshot()).toEqual(before)
    for (const c of [owner, reader, outside]) await c.close()
    await revoked.close().catch(() => {})
  })

  it('다른 사람의 토큰이 만든 마지막 묶음은 undo_edit으로 되돌리지 못한다', async () => {
    a = await startAgents()
    const { homeId, batchId, agent } = await homeWithRooms(a, a.token().secret, '공유 집')
    await a.h.store.addMember({ spaceId: homeId, userId: a.f.ids.writer, role: 'writer', now: a.h.clock.now })
    const writer = await mcpClient(a.mcpUrl, a.token({}, a.f.ids.writer).secret)
    expect(await writer.call('undo_edit', { request_id: rid('wu'), home_id: homeId, batch_id: batchId })).toMatchObject({ isError: true, code: 'NOT_LAST_BATCH' })
    expect(Object.keys((await a.scene(homeId)).rooms)).toHaveLength(2)
    await writer.close()
    await agent.close()
  })
})

describe('편집은 실시간 방으로(기준 2)', () => {
  it('앱을 열지 않아도 저장되고, 열린 앱에는 바로 보이며, 기록에는 토큰 주인과 에이전트 이름이 남는다', async () => {
    a = await startAgents({ worker: true })
    const tab = await LiveClient.open(a.f.owner, `/api/spaces/${a.f.spaceId}/branches/main/live`)
    await tab.hello()
    const agent = await mcpClient(a.mcpUrl, a.token().secret, 'Claude Code')
    const from = tab.messages.length
    const built = await agent.call('edit_home', { request_id: rid('live'), home_id: a.f.spaceId, label: '방 두 개', edits: TWO_ROOMS })
    expect(built).toMatchObject({ isError: false, applied: true })
    const confirm = await tab.waitFor((m): m is Extract<typeof m, { type: 'confirm' }> => m.type === 'confirm', from)
    expect(confirm).toMatchObject({ actor: { type: 'agent', name: 'Claude Code' }, userId: a.f.ids.owner, batchId: built.batch_id })
    tab.socket.close()
    // 서버의 작업본에 저장됐다(앱이 없어도 남는다)
    const saved = a.h.store.db.prepare("SELECT COUNT(*) AS n FROM room_log WHERE space_id = ? AND json_extract(confirm, '$.actor.type') = 'agent'").get(a.f.spaceId) as { n: number }
    expect(saved.n).toBe(1)
    expect(Object.keys((await a.scene(a.f.spaceId)).rooms)).toHaveLength(2)
    const editors = a.h.store.db.prepare('SELECT user_id, agent FROM history_editors WHERE space_id = ?').all(a.f.spaceId)
    expect(editors).toContainEqual({ user_id: a.f.ids.owner, agent: 'Claude Code' })
    await agent.close()
  })

  it('답을 기록하기 전에 끊긴 요청을 다시 보내도 두 번 적용하지 않는다', async () => {
    a = await startAgents()
    const agent = await mcpClient(a.mcpUrl, a.token().secret)
    const input = { request_id: rid('lost'), home_id: a.f.spaceId, label: '방', edits: TWO_ROOMS }
    expect((await agent.call('edit_home', input)).applied).toBe(true)
    a.h.store.db.prepare('DELETE FROM agent_requests').run()
    const again = await agent.call('edit_home', input)
    expect(again).toMatchObject({ isError: false, applied: true })
    expect(Object.keys((await a.scene(a.f.spaceId)).rooms)).toHaveLength(2)
    await agent.close()
  })
})

describe('에이전트 묶음을 앱에서 보고 되돌린다(기준 6)', () => {
  it('에이전트 이름, 바뀐 요소, 이전·새 값을 보이고, 묶음째 되돌려도 그 뒤 사람이 고친 값은 남긴다', async () => {
    a = await startAgents()
    const { agent, homeId } = await homeWithRooms(a, a.token().secret)
    const renamed = await agent.call('edit_home', {
      request_id: rid('rename'), home_id: homeId, label: '이름과 크기',
      edits: [{ action: 'update_room', room: '거실', name: '큰 거실' }, { action: 'update_room', room: '침실', name: '안방' }],
    })
    expect(renamed.applied).toBe(true)
    const living = roomId(await a.scene(homeId), '큰 거실')
    // 사람이 나중에 거실 이름을 다시 고친다
    await a.editAsUser(homeId, () => [{ type: 'patch', kind: 'rooms', id: living, set: { name: '가족실' }, unset: [] }])

    const listed = await a.f.owner.get(`/api/spaces/${homeId}/branches/main/agent-batches`)
    expect(listed.status).toBe(200)
    const [latest, first] = listed.data.batches
    expect(first).toMatchObject({ agent: '시험 에이전트', label: '방 두 개', undoable: true })
    expect(latest).toMatchObject({ batchId: renamed.batch_id, agent: '시험 에이전트', label: '이름과 크기', userId: a.f.ids.owner })
    const item = latest.items.find((i: Json) => i.id === living)
    expect(item).toMatchObject({ kind: 'rooms', change: 'changed', name: '큰 거실' })
    expect(item.fields).toContainEqual({ field: 'name', before: '거실', after: '큰 거실' })

    const undone = await a.f.owner.request('POST', `/api/spaces/${homeId}/branches/main/agent-batches/${renamed.batch_id}/undo`)
    expect(undone.status).toBe(200)
    expect(undone.data.applied).toBe(true)
    expect(undone.data.notes).toContainEqual(expect.objectContaining({ code: 'CHANGED', id: living, fields: expect.arrayContaining(['name']) }))
    const after = await a.scene(homeId)
    expect(after.rooms[living]!.name).toBe('가족실')
    expect(Object.values(after.rooms).map((r) => r.name).sort()).toEqual(['가족실', '침실'])

    const again = await a.f.owner.request('POST', `/api/spaces/${homeId}/branches/main/agent-batches/${renamed.batch_id}/undo`)
    expect(again.status).toBe(409)
    const relisted = await a.f.owner.get(`/api/spaces/${homeId}/branches/main/agent-batches`)
    expect(relisted.data.batches[0]).toMatchObject({ batchId: renamed.batch_id, undoable: false })
    await agent.close()
  })

  it('오래된 묶음과 브랜치마다 한도를 넘은 묶음은 지운다', async () => {
    a = await startAgents()
    const { agent, homeId } = await homeWithRooms(a, a.token().secret)
    await agent.call('edit_home', { request_id: rid('more'), home_id: homeId, label: '이름', edits: [{ action: 'update_room', room: '거실', name: '큰 거실' }] })
    const count = () => (a!.h.store.db.prepare('SELECT COUNT(*) AS n FROM agent_batches').get() as { n: number }).n
    expect(count()).toBe(2)
    a.agents.batches.prune({ keepMs: 365 * 86_400_000, perBranch: 1 })
    const left = (await a.f.owner.get(`/api/spaces/${homeId}/branches/main/agent-batches`)).data.batches
    expect(left.map((b: Json) => b.label)).toEqual(['이름'])
    a.h.clock.now += 31 * 86_400_000
    a.agents.batches.prune()
    expect(count()).toBe(0)
    await agent.close()
  })

  it('같은 묶음을 동시에 두 번 되돌리면 하나만 되돌린다', async () => {
    a = await startAgents()
    const { agent, homeId, batchId } = await homeWithRooms(a, a.token().secret)
    const path = `/api/spaces/${homeId}/branches/main/agent-batches/${batchId}/undo`
    const results = await Promise.all([a.f.owner.request('POST', path), a.f.owner.request('POST', path)])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(Object.keys((await a.scene(homeId)).rooms)).toHaveLength(0)
    await agent.close()
  })

  it('토큰 주인이나 소유자만 되돌린다. 읽기 권한자는 목록도 볼 수 없다', async () => {
    a = await startAgents()
    const agent = await mcpClient(a.mcpUrl, a.token().secret)
    const built = await agent.call('edit_home', { request_id: rid('b'), home_id: a.f.spaceId, label: '방', edits: TWO_ROOMS })
    const path = `/api/spaces/${a.f.spaceId}/branches/main/agent-batches`
    expect((await a.f.reader.get(path)).status).toBe(403)
    expect((await a.f.outsider.get(path)).status).toBe(404)
    expect((await a.f.writer.get(path)).status).toBe(200)
    expect((await a.f.writer.request('POST', `${path}/${built.batch_id}/undo`)).status).toBe(403)
    expect((await a.f.owner.request('POST', `${path}/없는묶음/undo`)).status).toBe(404)
    expect((await a.f.owner.request('POST', `${path}/${built.batch_id}/undo`)).status).toBe(200)
    expect(Object.keys((await a.scene(a.f.spaceId)).rooms)).toHaveLength(0)
    await agent.close()
  })
})

describe('이미지', () => {
  it('평면도는 PNG로 주고 3D는 서버에서 만들지 않는다', async () => {
    a = await startAgents({ worker: true })
    const { agent, homeId } = await homeWithRooms(a, a.token().secret)
    const result = await agent.client.callTool({ name: 'get_image', arguments: { home_id: homeId, view: 'plan' } }) as Json
    const image = result.content.find((c: Json) => c.type === 'image')
    expect(image.mimeType).toBe('image/png')
    expect(Buffer.from(image.data, 'base64').subarray(1, 4).toString()).toBe('PNG')
    expect(await agent.call('get_image', { home_id: homeId, view: '3d' })).toMatchObject({ isError: true, code: 'IMAGE_UNAVAILABLE' })
    await agent.close()
  })
})
