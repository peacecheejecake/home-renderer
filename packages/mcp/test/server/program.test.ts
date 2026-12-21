import { request } from 'node:http'
import { createConnection, type Socket } from 'node:net'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { rid } from '../helpers.ts'
import { MemoryConnection, runTool, type ToolReply } from '../../src/index.ts'
import { MAX_MESSAGE } from '../../src/link/protocol.ts'
import { ORIGIN, PORT, URL_APP, URL_MCP, cleanUp, connect, defer, headersOf, openApp, pairedApp, setOrigin, start, until, type Json } from './helpers.ts'

afterEach(async () => {
  setOrigin(ORIGIN)
  await cleanUp()
})

const initialize = (name: unknown = 'x') => ({
  jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } },
})
/** 헤더를 마음대로 정해 보낸다. fetch는 Host를 바꿀 수 없다. */
const post = (headers: Record<string, string>, body: unknown = initialize(), { method = 'POST', path = '/mcp' } = {}) =>
  new Promise<{ status: number; headers: Json; text: string }>((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: PORT, method, path, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } }, (response) => {
      let text = ''
      response.on('data', (chunk) => { text += chunk }).on('end', () => resolve({ status: response.statusCode!, headers: response.headers, text }))
    })
    sent.on('error', reject)
    sent.end(method !== 'POST' ? undefined : typeof body === 'string' ? body : JSON.stringify(body))
  })
/** 앱의 연결 코드를 거치지 않고 직접 붙는다. */
function raw({ origin = ORIGIN, url = URL_APP, host = undefined as string | undefined } = {}) {
  const socket = new WebSocket(url, { origin, ...(host && { headers: { Host: host } }) })
  const messages: Json[] = []
  let ended: number | null = null
  socket.on('message', (data) => messages.push(JSON.parse(String(data))))
  socket.on('unexpected-response', (_, response) => { ended = response.statusCode!; socket.terminate() })
  socket.on('error', () => { ended ??= 0 })
  socket.on('close', (code) => { ended ??= code })
  defer(() => socket.terminate())
  const send = (message: unknown) => socket.send(typeof message === 'string' ? message : JSON.stringify(message))
  return { socket, messages, send, opened: () => until(() => socket.readyState === WebSocket.OPEN), ended: () => until(() => ended !== null && { code: ended }) }
}
const never = () => new Promise<ToolReply>(() => {})
/**
 * TCP 연결이 맺어지는지만 본다. 맺어지면 'connected', 거절되면 'refused', 제한 시간 안에 답이 없으면 'silent'.
 * 가상 머신 브리지(예: 192.168.64.1)처럼 어느 포트로 오는 연결이든 거절하지 않고 답 없이 버리는 주소가 있어,
 * fetch로 거절을 기다리면 시험 시간을 넘긴다. 연결이 맺어졌는지만 보므로 HTTP 응답이 늦는 경우는 'connected'로 잡힌다.
 */
const tcpReach = (host: string, port: number, timeout = 1000) =>
  new Promise<'connected' | 'refused' | 'silent'>((resolve) => {
    const socket = createConnection({ host, port })
    const done = (result: 'connected' | 'refused' | 'silent') => { clearTimeout(timer); socket.destroy(); resolve(result) }
    const timer = setTimeout(() => done('silent'), timeout)
    socket.once('connect', () => done('connected')).once('error', () => done('refused'))
  })

describe.each(['legacy', 'auto'] as const)('공식 SDK의 클라이언트로 거치는 전체 과정 (%s)', (mode) => {
  it('짝짓고, 방 두 개짜리 집을 만들고, 고치고, 되돌린다', async () => {
    const program = await start()
    program.program.showCode()
    const app = openApp()
    await app.reach('pairing')
    const agent = await connect(program.store, { mode })
    expect(agent.client.getNegotiatedProtocolVersion()).toBe(mode === 'auto' ? '2026-07-28' : '2025-11-25')
    expect(agent.client.getInstructions()).toContain('list_homes')
    expect(await agent.call('list_homes')).toMatchObject({ isError: true, code: 'NOT_PAIRED', message: expect.stringMatching(/짝짓기 코드/) })

    app.link.pair(program.code())
    await app.reach('connected')
    expect(app.credentials).toEqual([expect.stringMatching(/^[\w-]{43}$/)])

    const { tools } = await agent.client.listTools()
    expect(tools.map((t) => t.name)).toEqual(['list_homes', 'get_home', 'get_home_details', 'create_home', 'rename_home', 'edit_home', 'preview_edits', 'undo_edit',
      'search_furniture', 'get_furniture', 'register_furniture', 'update_furniture', 'add_furniture_photo', 'get_image', 'list_memos', 'create_memo', 'update_memo', 'set_memo_done'])
    const { home } = await agent.call('create_home', { request_id: rid('r1'), name: '우리집' })
    const built = await agent.call('edit_home', { request_id: rid('r2'), home_id: home.id, label: '방 만들기', edits: [
      { action: 'add_room', name: '거실', width: 5000, depth: 4000 },
      { action: 'add_room', name: '침실', width: 3000, attach: { room: '거실', side: 'right' } },
    ] })
    expect(built).toMatchObject({ isError: false, applied: true })
    expect(app.connection.state(home.id).lastBatch).toMatchObject({ label: '방 만들기', actor: { type: 'agent', name: 'claude-code' } })
    expect((await agent.call('get_home', { home_id: home.id })).rooms.map((r: Json) => r.name)).toEqual(['거실', '침실'])
    expect(await agent.call('undo_edit', { request_id: rid('r3'), home_id: home.id, batch_id: built.batch_id })).toMatchObject({ undone: true })
    expect((await agent.call('get_home', { home_id: home.id })).rooms).toEqual([])
    await until(() => JSON.stringify(app.states.at(-1)) === JSON.stringify({ type: 'connected', agents: ['claude-code'] }))
  })
})

describe('에이전트의 접속', () => {
  it('토큰이 없거나 틀리면 401이고, 맞으면 된다', async () => {
    const { store } = await start()
    const { Authorization } = headersOf(store)
    for (const bad of [undefined, '', 'Bearer', 'Bearer ', 'Bearer x', Authorization.slice(0, -1), `${Authorization}x`, Authorization.replace('Bearer ', 'Basic '), Authorization.replace('Bearer ', '')]) {
      expect((await post(bad === undefined ? {} : { Authorization: bad })).status, bad).toBe(401)
    }
    expect((await post({ Authorization })).status).toBe(200)
  })

  it('다른 이름의 Host나 Origin이 있는 요청은 토큰이 맞아도 모든 경로에서 거절한다', async () => {
    const { store } = await start()
    const auth = headersOf(store)
    for (const path of ['/mcp', '/', '/app', '/.well-known/oauth-protected-resource']) {
      for (const Host of ['evil.example', `evil.example:${PORT}`, '127.0.0.1', '127.0.0.1:80', `127.0.0.1.evil.example:${PORT}`, `[::1]:${PORT}`]) {
        expect((await post({ ...auth, Host }, undefined, { path })).status, `${path} ${Host}`).toBe(403)
      }
      for (const Origin of ['http://evil.example', 'null', ORIGIN, `http://127.0.0.1:${PORT}`]) {
        expect((await post({ ...auth, Origin }, undefined, { path })).status, `${path} ${Origin}`).toBe(403)
      }
    }
    expect((await post({ ...auth, Host: `LOCALHOST:${PORT}` })).status).toBe(200)
    expect((await post(auth, undefined, { path: '/' })).status).toBe(404)
  })

  it('이 컴퓨터의 127.0.0.1에서만 연다', async () => {
    const { store } = await start()
    const outside = Object.values((await import('node:os')).networkInterfaces()).flat().filter((n) => n && !n.internal && n.family === 'IPv4')
    const reached = await Promise.all([...outside.map((n) => n!.address), '::1'].map(async (host) => [host, await tcpReach(host, PORT)]))
    for (const [host, result] of reached) expect(result, host).not.toBe('connected')
    // 서버가 켜져 있고 위 확인 방법이 연결을 알아본다는 것을 같은 방법으로 보여 둔다.
    expect(await tcpReach('127.0.0.1', PORT)).toBe('connected')
    expect((await post(headersOf(store))).status).toBe(200)
  })

  it('토큰을 새로 만들면 켜 둔 채로 앞의 토큰을 쓸 수 없고, 헤더를 다시 읽으면 된다', async () => {
    const { store } = await start()
    const old = headersOf(store)
    store.newToken()
    expect((await post(old)).status).toBe(401)
    expect((await post(headersOf(store))).status).toBe(200)
  })

  it('잘못된 요청에도 죽지 않고, 큰 본문은 받지 않는다', async () => {
    const { store } = await start()
    const auth = headersOf(store)
    for (const body of ['', '{', 'null', '1', '"x"', '[]', JSON.stringify([initialize()])]) expect((await post(auth, body)).status, body).toBe(400)
    // 다 받기 전에 끊으므로, 보내는 쪽은 413을 읽기 전에 끊긴 것을 먼저 알 수도 있다.
    const big = await post(auth, 'x'.repeat(1024 * 1024 + 1)).then((r) => r.status, (e: NodeJS.ErrnoException) => e.code)
    expect([413, 'EPIPE', 'ECONNRESET']).toContain(big)
    expect((await post(auth, undefined, { method: 'GET' })).status).toBe(405)
    expect((await post(auth, undefined, { method: 'DELETE' })).status).toBe(405)
    const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    expect((await post(auth, list)).status).toBe(400)
    expect((await post({ ...auth, 'Mcp-Session-Id': 'nope' }, list)).status).toBe(404)
    expect((await post(auth)).status).toBe(200)
  })

  it('프로그램을 다시 켜도 에이전트가 이어서 쓴다', async () => {
    const first = await start()
    const agent = await connect(first.store)
    await first.program.close()
    const second = await start({ store: first.store })
    await pairedApp(second)
    expect(await agent.call('list_homes')).toMatchObject({ isError: false, homes: [] })
  })
})

describe('에이전트의 이름', () => {
  it('보이지 않는 글자와 긴 이름을 줄이고, 서로 다른 이름은 다르게 남긴다', async () => {
    const program = await start()
    const app = await pairedApp(program)
    const names = ['claude-code', 'claude\ncode', 'claudecode', 'claude\u202ecode', 'x'.repeat(300), `${'x'.repeat(299)}y`, '한글 이름', '', '   ', '😀'.repeat(40)]
    for (const name of names) await (await connect(program.store, { name })).call('list_homes')
    const shown = app.calls.map((c) => c.agent)
    expect(new Set(shown).size).toBe(names.length)
    for (const name of shown) {
      expect(name).not.toMatch(/[\p{C}\p{Zl}\p{Zp}]/u)
      expect(name.length).toBeLessThanOrEqual(60)
      expect(name.trim()).toBe(name)
    }
    expect(shown[0]).toBe('claude-code')
    expect(shown[6]).toBe('한글 이름')
  })

  it('이름이 글자가 아니어도, 목록을 끝없이 늘리려 해도 괜찮다', async () => {
    const program = await start()
    const app = await pairedApp(program)
    for (const name of [1, null, {}, []]) expect((await post(headersOf(program.store), initialize(name))).status).toBeLessThan(500)
    for (let i = 0; i < 30; i++) await post(headersOf(program.store), initialize(`a${i}`))
    await until(() => { const s = app.states.at(-1); return s?.type === 'connected' && s.agents.at(-1) === 'a29' && s.agents.length === 20 })
  })

  it('오래 쓰지 않은 에이전트는 목록에서 빠진다', async () => {
    const program = await start({ limits: { agentIdle: 60 } })
    const app = await pairedApp(program)
    await connect(program.store)
    await until(() => app.states.some((s) => s.type === 'connected' && s.agents.length === 1))
    await until(() => { const s = app.states.at(-1); return s?.type === 'connected' && s.agents.length === 0 })
  })
})

describe('여러 에이전트', () => {
  it('함께 부르고 같은 요청 id를 써도 답이 섞이지 않는다', async () => {
    const program = await start({ limits: { calls: 100, burst: 200 } })
    const connection = new MemoryConnection()
    const app = await pairedApp(program, {
      connection,
      // 답이 보낸 순서와 다르게 돌아가게 한다.
      handle: async (call) => {
        const reply = await runTool(connection, call)
        await new Promise((r) => setTimeout(r, Math.random() * 30))
        return reply
      },
    })
    const agents = await Promise.all(['claude-code', 'codex-mcp-client', 'third'].map((name, i) => connect(program.store, { name, mode: i === 1 ? 'auto' : 'legacy' })))
    const replies = await Promise.all(agents.flatMap((agent, a) => Array.from({ length: 10 }, async (_, i) =>
      [`집 ${a}-${i}`, (await agent.call('create_home', { request_id: rid(`r${i}`), name: `집 ${a}-${i}` })).home.name])))
    for (const [asked, got] of replies) expect(got).toBe(asked)
    expect(await connection.listHomes()).toHaveLength(30)
    expect(app.calls).toHaveLength(30)
  })

  it('너무 자주 보내면 보내지 않았다고 알리고, 시간이 지나면 다시 받는다', async () => {
    const program = await start({ limits: { calls: 100, burst: 5, perSecond: 2 } })
    const app = await pairedApp(program)
    const agent = await connect(program.store)
    const replies = await Promise.all(Array.from({ length: 20 }, () => agent.call('list_homes')))
    const passed = replies.filter((r) => r.code !== 'BUSY').length
    // 보내는 동안에도 조금 차므로 하나쯤 더 통할 수 있다.
    expect(passed).toBeGreaterThanOrEqual(5)
    expect(passed).toBeLessThanOrEqual(7)
    expect(app.calls).toHaveLength(passed)
    await new Promise((r) => setTimeout(r, 700))
    expect(await agent.call('list_homes')).toMatchObject({ isError: false })
  })

  it('답을 기다리는 요청이 많으면 보내지 않았다고 알린다', async () => {
    // 시간 한도가 짧으면 다른 시험과 함께 돌 때 앞의 두 호출이 먼저 시간을 넘겨 자리가 빈다.
    const program = await start({ limits: { calls: 2, callTimeout: 1000 } })
    const app = await pairedApp(program, { handle: never })
    const agent = await connect(program.store)
    const replies = await Promise.all(Array.from({ length: 8 }, () => agent.call('list_homes')))
    expect(replies.filter((r) => r.code === 'BUSY')).toHaveLength(6)
    expect(app.calls).toHaveLength(2)
  })
})

describe('앱이 답하지 못할 때', () => {
  it('앱이 없거나 짝짓지 않았거나 읽기 전용이면 무엇을 할지 바로 알린다', async () => {
    const program = await start()
    const agent = await connect(program.store)
    const create = () => agent.call('create_home', { request_id: rid('r'), name: '집' })
    expect(await create()).toMatchObject({ isError: true, code: 'NOT_PAIRED', message: expect.stringMatching(/짝지어지지 않았습니다.*pnpm mcp/) })
    program.store.addApp()
    expect(await create()).toMatchObject({ isError: true, code: 'UNAVAILABLE', message: expect.stringMatching(/앱을 열고 에이전트 연결을 켜/) })
    const connection = new MemoryConnection()
    connection.readOnly = true
    await pairedApp(program, { connection })
    expect(await create()).toMatchObject({ isError: true, code: 'READ_ONLY', message: expect.stringMatching(/"보고 고치기"를 골라야/) })
  })

  it('잘못된 입력은 앱이 없어도 무엇이 잘못됐는지 알린다', async () => {
    const program = await start()
    const agent = await connect(program.store)
    expect(await agent.call('create_home', { name: 1 })).toMatchObject({ isError: true, problems: [{ path: 'request_id' }, { path: 'name' }] })
    expect(await agent.call('delete_home')).toMatchObject({ isError: true, message: expect.stringMatching(/그런 도구가 없습니다/) })
  })

  it('적용한 뒤 답하기 전에 닫히면 기다리지 않고 알 수 없다고 알리며, 같은 요청을 다시 보내도 한 번만 적용된다', async () => {
    const program = await start()
    const connection = new MemoryConnection()
    const credential = program.store.addApp()
    const app = openApp({ credential, connection, handle: async (call) => { await runTool(connection, call); return never() } })
    await app.reach('connected')
    const agent = await connect(program.store)
    const create = () => agent.call('create_home', { request_id: rid('r'), name: '집' })
    const [edit, read] = [create(), agent.call('list_homes')]
    await until(() => app.calls.length === 2)
    const began = Date.now()
    app.link.close()
    expect(await edit).toMatchObject({ isError: true, code: 'UNKNOWN_OUTCOME', message: expect.stringMatching(/같은 request_id/) })
    expect(await read).toMatchObject({ isError: true, code: 'UNAVAILABLE' })
    expect(Date.now() - began).toBeLessThan(1000)

    await openApp({ credential, connection }).reach('connected')
    expect(await create()).toMatchObject({ isError: false, replayed: true })
    expect(await connection.listHomes()).toHaveLength(1)
  })

  it('앱이 멈춰 답하지 않으면 정한 시간 뒤에 알리고, 늦게 온 답은 버린다', async () => {
    // 두 번째 호출이 시간 안에 답하는지 보므로, 다른 시험과 함께 돌아 늦어지는 만큼 여유를 둔다.
    const program = await start({ limits: { callTimeout: 500 } })
    let finish = (_: ToolReply) => {}
    const app = await pairedApp(program, { handle: () => new Promise((resolve) => { finish = resolve }) })
    const agent = await connect(program.store)
    expect(await agent.call('rename_home', { request_id: rid('r'), home_id: 'h', name: '집' })).toMatchObject({ code: 'UNKNOWN_OUTCOME' })
    finish({ isError: false, body: { message: '늦은 답' } })
    const next = agent.call('list_homes')
    await until(() => app.calls.length === 2)
    finish({ isError: false, body: { message: '제때 온 답' } })
    expect(await next).toMatchObject({ message: '제때 온 답' })
  })

  it('앱의 실행이 실패하거나 답이 너무 커도 연결이 유지된다', async () => {
    const program = await start()
    let count = 0
    await pairedApp(program, { handle: async () => {
      if (++count === 1) throw new Error('비밀')
      return { isError: false, body: { message: count === 2 ? '가'.repeat(MAX_MESSAGE / 2) : '됨' } }
    } })
    const agent = await connect(program.store)
    const failed = await agent.call('list_homes')
    expect(failed).toMatchObject({ isError: true, code: 'INTERNAL' })
    expect(JSON.stringify(failed)).not.toContain('비밀')
    expect(await agent.call('list_homes')).toMatchObject({ isError: true, message: expect.stringMatching(/너무 커서/) })
    expect(await agent.call('list_homes')).toMatchObject({ isError: false, message: '됨' })
  })

  it('에이전트가 기다리기를 그만두면 자리를 비운다', async () => {
    const program = await start({ limits: { calls: 1 } })
    const app = await pairedApp(program, { handle: never })
    const agent = await connect(program.store, { mode: 'auto' })
    for (let i = 1; i <= 3; i++) {
      const stop = new AbortController()
      const call = agent.client.callTool({ name: 'list_homes', arguments: {} }, { signal: stop.signal }).catch(() => null)
      await until(() => app.calls.length === i, `${i}번째 호출`)
      stop.abort()
      await call
      await new Promise((r) => setTimeout(r, 50))
    }
  })
})

describe.each(['legacy', 'auto'] as const)('프로그램을 끌 때 (%s)', (mode) => {
  it('기다리던 에이전트에게 적용됐는지 알 수 없다고 알린다', async () => {
    const program = await start()
    const app = await pairedApp(program, { handle: never })
    const agent = await connect(program.store, { mode })
    const reply = agent.call('create_home', { request_id: rid('r'), name: '집' })
    await until(() => app.calls.length === 1)
    await program.program.close()
    expect(await reply).toMatchObject({ isError: true, code: 'UNKNOWN_OUTCOME' })
  })
})

describe('확인되지 않은 연결', () => {
  const upgrade = (origin: string) => `GET /app HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`
  /** 서버가 끊어도 제 쪽은 닫지 않는 상대. 종류마다 보내는 것이 다르다. */
  const kinds: Record<string, string> = {
    '아무것도 보내지 않음': '', '헤더를 보내다 맒': 'POST /mcp HTTP/1.1\r\nHost: ',
    '토큰 없이 본문을 보내다 맒': `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Length: 1000\r\n\r\nx`,
    '다른 출처의 WebSocket': upgrade('http://evil.example'), '없는 경로의 WebSocket': upgrade(ORIGIN).replace('/app', '/x'),
    '인사하지 않는 WebSocket': upgrade(ORIGIN), '형식이 틀린 WebSocket': upgrade(ORIGIN).replace('dGhlIHNhbXBsZSBub25jZQ==', 'x'),
  }
  async function crowd(count: number, text: string) {
    const sockets: Socket[] = []
    for (let i = 0; i < count; i++) {
      const socket = createConnection({ host: '127.0.0.1', port: PORT, allowHalfOpen: true })
      defer(() => socket.destroy())
      socket.on('error', () => {}).resume()
      if (text) socket.write(text)
      sockets.push(socket)
    }
    await new Promise((r) => setTimeout(r, 100))
    return sockets
  }
  /** 서버가 완전히 닫았으면 쓰는 쪽이 오류로 닫힌다. */
  const isGone = async (socket: Socket) => {
    for (let i = 0; i < 20 && !socket.destroyed; i++) { socket.write('x'); await new Promise((r) => setTimeout(r, 10)) }
    return socket.destroyed
  }

  it('수를 넘으면 확인되지 않은 것끼리만 밀어낸다', async () => {
    const program = await start({ limits: { strangers: 5, strangerTime: 60_000 } })
    const app = await pairedApp(program)
    const agent = await connect(program.store)
    const sockets = await crowd(20, '')
    const gone = await Promise.all(sockets.map((socket) => socket.readyState !== 'open' || socket.readableEnded))
    expect(gone.filter(Boolean)).toHaveLength(15)
    expect(await agent.call('list_homes')).toMatchObject({ isError: false })
    expect(app.states.filter((s) => s.type === 'connecting')).toHaveLength(1)
  })

  it.each(Object.entries(kinds))('%s: 많이 열어 두어도 에이전트와 짝지은 앱이 붙고, 곧 정리되고, 바로 끌 수 있다', async (_, text) => {
    const program = await start({ limits: { strangers: 20, waiting: 5, strangerTime: 400, hello: 400 } })
    const sockets = await crowd(60, text)
    await pairedApp(program)
    const agent = await connect(program.store)
    expect(await agent.call('list_homes')).toMatchObject({ isError: false })
    await new Promise((r) => setTimeout(r, 500))
    expect(await Promise.all(sockets.map(isGone))).toEqual(sockets.map(() => true))
    // 확인된 쪽은 시한이 지나도 그대로다.
    expect(await agent.call('list_homes')).toMatchObject({ isError: false })
    await crowd(10, text)
    const began = Date.now()
    await program.program.close()
    expect(Date.now() - began).toBeLessThan(1500)
  })
})

describe('탭이 여러 개일 때', () => {
  it('나중에 붙은 쪽만 처리하고, 앞의 것은 저절로 다시 붙지 않는다', async () => {
    const program = await start()
    const credential = program.store.addApp()
    const connection = new MemoryConnection()
    const first = openApp({ credential, handle: never })
    await first.reach('connected')
    const agent = await connect(program.store)
    const waiting = agent.call('create_home', { request_id: rid('a'), name: '집' })
    await until(() => first.calls.length === 1)
    const second = openApp({ credential, connection })
    await second.reach('connected')
    await first.reach('replaced')
    expect(await waiting).toMatchObject({ code: 'UNKNOWN_OUTCOME' })
    expect(await agent.call('create_home', { request_id: rid('a'), name: '집' })).toMatchObject({ isError: false })
    await new Promise((r) => setTimeout(r, 700))
    expect(first.states.at(-1)).toEqual({ type: 'replaced' })
    expect(second.states.at(-1)?.type).toBe('connected')
    expect([first.calls.length, second.calls.length, (await connection.listHomes()).length]).toEqual([1, 1, 1])
  })

  it('이어받은 뒤에 온 앞 앱의 답은 쓰지 않는다', async () => {
    const program = await start()
    const credential = program.store.addApp()
    const first = raw()
    await first.opened()
    first.send({ type: 'hello', credential })
    await until(() => first.messages.some((m) => m.type === 'welcome'))
    // 끊으라는 말을 아직 읽지 못한 앱이다. 보내는 것은 그대로 도착한다.
    first.socket.pause()
    const second = raw()
    await second.opened()
    second.send({ type: 'hello', credential })
    await until(() => second.messages.some((m) => m.type === 'welcome'))
    const agent = await connect(program.store)
    const reply = agent.call('list_homes')
    const { id } = await until(() => second.messages.find((m) => m.type === 'call'))
    expect(first.socket.readyState).toBe(WebSocket.OPEN)
    first.send({ type: 'reply', id, reply: { isError: false, body: { message: '앞 앱' } } })
    // 앞 앱의 답이 먼저 도착할 틈을 준다.
    await new Promise((r) => setTimeout(r, 100))
    second.send({ type: 'reply', id: id + 1, reply: { isError: false, body: { message: '다른 호출' } } })
    second.send({ type: 'reply', id, reply: { isError: false, body: { message: '지금 앱' } } })
    expect(await reply).toMatchObject({ message: '지금 앱' })
  })
})

describe('앱의 접속과 짝짓기', () => {
  it('다른 웹페이지와 바뀐 Host는 WebSocket을 열 수 없다', async () => {
    const program = await start()
    for (const origin of ['http://evil.example', 'null', 'http://localhost:5305', 'https://localhost:5304', `http://127.0.0.1:${PORT}`, `${ORIGIN}.evil.example`]) {
      expect((await raw({ origin }).ended()).code, origin).toBe(403)
    }
    expect((await raw({ origin: '' }).ended()).code).toBe(403)
    expect((await raw({ host: `evil.example:${PORT}` }).ended()).code).toBe(403)
    expect((await raw({ url: `ws://127.0.0.1:${PORT}/mcp` }).ended()).code).toBe(404)
    expect(program.codes()).toEqual([])
    const ok = raw({ origin: 'http://127.0.0.1:5304' })
    await ok.opened()
  })

  it('코드는 터미널에만 나오고, 틀리면 알리고, 한 번 쓰면 버린다', async () => {
    const program = await start()
    const app = openApp()
    await app.reach('pairing')
    const code = program.code()
    app.link.pair('AAAA-AAAA')
    await until(() => app.states.some((s) => s.type === 'pairing' && s.problem === 'wrong-code'))
    // 작은 글자와 빈칸으로 적어도 된다.
    app.link.pair(` ${code.toLowerCase().replace('-', ' ')} `)
    await app.reach('connected')
    const other = raw()
    await other.opened()
    other.send({ type: 'hello', credential: null })
    other.send({ type: 'pair', code })
    await until(() => other.messages.some((m) => m.problem === 'wrong-code'))
    expect(JSON.stringify(other.messages)).not.toContain(program.code())
    expect(app.states.at(-1)?.type).toBe('connected')
  })

  it('연결을 여럿 열어 함께 추측해도 틀린 횟수를 함께 세고, 풀리면 새 코드를 쓴다', async () => {
    const program = await start({ limits: { codeLock: 300 } })
    const sockets = Array.from({ length: 8 }, () => raw())
    for (const s of sockets) { await s.opened(); s.send({ type: 'hello', credential: null }) }
    await until(() => sockets.every((s) => s.messages.length === 1))
    const code = program.code()
    for (const s of sockets) for (let i = 0; i < 20; i++) s.send({ type: 'pair', code: `WRONG-${i}` })
    await until(() => sockets.every((s) => s.messages.filter((m) => m.problem === 'wrong-code' || m.problem === 'too-many-tries').length === 20))
    const problems = sockets.flatMap((s) => s.messages).map((m) => m.problem)
    expect(problems.filter((p) => p === 'wrong-code')).toHaveLength(4)
    expect(problems.filter((p) => p === 'too-many-tries')).toHaveLength(156)
    // 막힌 동안에는 맞는 코드도, 새로 연 연결도 안 된다.
    sockets[0]!.send({ type: 'pair', code })
    const late = openApp()
    await until(() => late.states.some((s) => s.type === 'pairing' && s.problem === 'too-many-tries'))
    expect(program.codes()).toHaveLength(1)
    expect(program.logs.filter((l) => l.includes('잠시 막았습니다'))).toHaveLength(1)
    await until(() => late.states.at(-1)?.type === 'pairing' && (late.states.at(-1) as Json).problem === null)
    expect(program.store.hasApps).toBe(false)
    expect(program.codes()).toHaveLength(2)
    expect(program.code()).not.toBe(code)
    // 틀린 횟수는 새 코드에서 처음부터 센다.
    late.link.pair('WRONG')
    await until(() => (late.states.at(-1) as Json).problem === 'wrong-code')
    late.link.pair(program.code())
    await late.reach('connected')
  })

  it('시간이 지난 코드는 쓸 수 없고 새 코드가 나온다', async () => {
    const program = await start({ limits: { codeLifetime: 50 } })
    const app = openApp()
    await app.reach('pairing')
    const old = program.code()
    await new Promise((r) => setTimeout(r, 80))
    app.link.pair(old)
    await until(() => app.states.some((s) => s.type === 'pairing' && s.problem === 'wrong-code'))
    expect(program.codes()).toHaveLength(2)
    expect(program.store.hasApps).toBe(false)
  })

  it('모르는 자격은 지우게 하고 다시 짝짓게 한다', async () => {
    const program = await start()
    const app = openApp({ credential: 'x'.repeat(43) })
    await app.reach('pairing')
    expect(app.states.at(-1)).toEqual({ type: 'pairing', problem: 'revoked' })
    expect(app.credentials).toEqual([null])
    app.link.pair(program.code())
    await app.reach('connected')
  })

  it('연결된 동안 짝지은 앱을 지우면 다음 호출부터 쓰지 않는다', async () => {
    const program = await start()
    const app = await pairedApp(program)
    const agent = await connect(program.store)
    program.store.forgetApps()
    expect(await agent.call('list_homes')).toMatchObject({ code: 'NOT_PAIRED' })
    expect(app.calls).toEqual([])
    await until(() => app.credentials.at(-1) === null)
    expect(app.states.at(-1)).toEqual({ type: 'pairing', problem: 'revoked' })
  })

  it('부르지 않아도 지운 앱을 곧 끊는다', async () => {
    const program = await start({ limits: { heartbeat: 40 } })
    const app = await pairedApp(program)
    program.store.forgetApps()
    await app.reach('pairing')
  })

  it('짝짓지 않은 연결이 보낸 답이나 잘못된 메시지는 받지 않고 끊는다', async () => {
    const program = await start({ limits: { hello: 100 } })
    const bad: unknown[] = ['{', 'null', '[]', { type: 'x' }, { type: 'pair', code: 'A' }, { type: 'hello' }, { type: 'hello', credential: 1 },
      { type: 'reply', id: 1, reply: { isError: false, body: { message: '' } } }, { type: '__proto__' }]
    for (const message of bad) {
      const socket = raw()
      await socket.opened()
      socket.send(message)
      expect((await socket.ended()).code, JSON.stringify(message)).toBe(1008)
    }
    const silent = raw()
    await silent.opened()
    expect((await silent.ended()).code).toBe(1006)
    expect(program.store.hasApps).toBe(false)
  })

  it('짝짓지 않은 연결이 가득 차도 짝지은 앱은 붙는다. 코드를 기다리는 오래된 연결부터 끊는다', async () => {
    const program = await start({ limits: { waiting: 3 } })
    const silent = raw()
    await silent.opened()
    const asking = [raw(), raw()]
    for (const s of asking) { await s.opened(); s.send({ type: 'hello', credential: null }) }
    await until(() => asking.every((s) => s.messages.length > 0))
    const app = await pairedApp(program)
    expect((await asking[0]!.ended()).code).toBe(1006)
    expect([silent, asking[1]!].map((s) => s.socket.readyState)).toEqual([WebSocket.OPEN, WebSocket.OPEN])
    const agent = await connect(program.store)
    expect(await agent.call('list_homes')).toMatchObject({ isError: false })
    app.link.close()
    await until(() => program.logs.some((l) => l.includes('끊겼습니다')))
    // 짝지은 적이 있으면 앱을 여는 것부터 안내한다.
    expect(await agent.call('list_homes')).toMatchObject({ code: 'UNAVAILABLE', message: expect.stringMatching(/앱을 열고.*코드를 물으면/) })
  })

  it('짝짓기 전에는 조금만 받고, 짝지은 뒤에도 메시지의 크기를 제한한다', async () => {
    const program = await start()
    const stranger = raw()
    await stranger.opened()
    stranger.send('x'.repeat(200_000))
    expect((await stranger.ended()).code).toBe(1006)
    const app = raw()
    await app.opened()
    app.send({ type: 'hello', credential: program.store.addApp() })
    await until(() => app.messages.length > 0)
    app.send({ type: 'reply', id: 0, reply: { isError: false, body: { message: 'x'.repeat(200_000) } } })
    await new Promise((r) => setTimeout(r, 50))
    expect(app.socket.readyState).toBe(WebSocket.OPEN)
    app.send('x'.repeat(MAX_MESSAGE + 1))
    expect((await app.ended()).code).toBe(1009)
  })

  it('살아 있다는 답이 없는 연결은 끊는다', async () => {
    // 간격이 너무 짧으면 다른 시험과 함께 돌 때 살아 있는 연결의 답(pong)도 늦어 끊긴다.
    const program = await start({ limits: { heartbeat: 250 } })
    const dead = raw()
    await dead.opened()
    dead.send({ type: 'hello', credential: program.store.addApp() })
    await until(() => dead.messages.length > 0)
    await new Promise((r) => setTimeout(r, 1000))
    expect(dead.socket.readyState).toBe(WebSocket.OPEN)
    dead.socket.pause()
    const agent = await connect(program.store)
    expect(await agent.call('rename_home', { request_id: rid('r'), home_id: 'h', name: '집' })).toMatchObject({ code: 'UNKNOWN_OUTCOME' })
  })
})

describe('앱 쪽 연결', () => {
  it('프로그램이 꺼져 있으면 알리고, 켜지면 저절로 붙는다. 꺼졌다 켜져도 다시 짝짓지 않는다', async () => {
    const app = openApp()
    expect(app.states).toEqual([])
    await app.reach('unreachable')
    expect(app.states.map((s) => s.type)).toEqual(['connecting', 'unreachable'])
    const first = await start()
    await app.reach('pairing')
    app.link.pair(first.code())
    await app.reach('connected')
    await first.program.close()
    await app.reach('unreachable')
    expect(app.states.slice(-2).map((s) => s.type)).toEqual(['connecting', 'unreachable'])
    const second = await start({ store: first.store })
    await app.reach('connected')
    expect(second.codes()).toEqual([])
    expect(app.credentials).toHaveLength(1)
  })

  it('닫으면 아무것도 부르지 않고 진행 중인 답도 보내지 않으며 다시 붙지 않는다', async () => {
    const program = await start()
    let finish = (_: ToolReply) => {}
    const app = await pairedApp(program, { handle: () => new Promise((resolve) => { finish = resolve }) })
    const agent = await connect(program.store)
    const reply = agent.call('rename_home', { request_id: rid('r'), home_id: 'h', name: '집' })
    await until(() => app.calls.length === 1)
    const count = app.states.length
    app.link.close()
    app.link.close()
    app.link.pair('AAAA-AAAA')
    finish({ isError: false, body: { message: '닫은 뒤의 답' } })
    expect(await reply).toMatchObject({ code: 'UNKNOWN_OUTCOME' })
    await new Promise((r) => setTimeout(r, 700))
    expect(app.states).toHaveLength(count)
    const never = openApp()
    never.link.close()
    await new Promise((r) => setTimeout(r, 50))
    expect(never.states).toEqual([])
  })
})

describe('비밀', () => {
  it('이 사용자만 읽는 파일에 두고, 터미널과 오류에 내보내지 않는다', async () => {
    const program = await start()
    const app = openApp()
    await app.reach('pairing')
    app.link.pair(program.code())
    await app.reach('connected')
    const credential = app.credentials[0]!
    const token = headersOf(program.store).Authorization.slice('Bearer '.length)
    expect(token).toMatch(/^[\w-]{43}$/)
    const dir = dirname(program.store.headersFile)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    const files = readdirSync(dir)
    expect(files.toSorted()).toEqual(['agent-headers.json', 'apps.json'])
    for (const file of files) expect(statSync(`${dir}/${file}`).mode & 0o777).toBe(0o600)
    expect(readFileSync(`${dir}/apps.json`, 'utf8')).not.toContain(credential)
    const agent = await connect(program.store)
    const answers = JSON.stringify([await agent.call('list_homes'), await agent.call('x'), (await post({ Authorization: `Bearer ${token}x` })).text, await post(headersOf(program.store), '{')])
    for (const secret of [token, credential]) expect(`${program.logs.join('\n')}${answers}`).not.toContain(secret)
    expect(URL_MCP).not.toContain(token)
  })
})
