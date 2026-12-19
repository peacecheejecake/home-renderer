import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, request as forward, type Server } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { rid } from '../test/helpers.ts'
import { MemoryConnection, runTool } from '../src/index.ts'
import { startProgram, type Program } from '../server/program.ts'
import { Store } from '../server/store.ts'
import { freePort } from '../test/server/port.ts'

// 프로그램은 같은 포트에 다시 켜므로 미리 받아 두고, 페이지 서버는 띄운 뒤 받은 포트를 쓴다.
const PORT = await freePort()
let APP: number
let EVIL: number
const source = resolve(import.meta.dirname, '../src/link')

/** 앱 쪽 연결 코드를 브라우저에서 그대로 쓰는 빈 페이지. 묶지 않고 형식만 지운다. */
function serve(): Promise<Server> {
  const server = createServer((request, response) => {
    const file = /^\/(index|protocol)\.ts$/.exec(request.url ?? '')?.[0]
    if (file) response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(stripTypeScriptTypes(readFileSync(join(source, file), 'utf8')))
    else response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>시험</title>')
  })
  // 프록시를 거친 WebSocket이 열리는지 보는 대조용 주소. 핸드셰이크만 받고 아무것도 보내지 않는다.
  server.on('upgrade', (req, socket: Socket) => {
    if (req.url !== '/echo') return socket.destroy()
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.on('error', () => {})
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)))
}

let pages: Server[]
let program: Program
let store: Store
let dir: string
let logs: string[]
let connection: MemoryConnection

const start = async () => { program = await startProgram({ port: PORT, store, origins: [`http://localhost:${APP}`, `http://127.0.0.1:${APP}`], log: (text) => logs.push(text) }) }
test.beforeAll(async () => {
  const [app, evil] = [await serve(), await serve()]
  pages = [app, evil]
  APP = (app.address() as AddressInfo).port
  EVIL = (evil.address() as AddressInfo).port
})
test.afterAll(() => { for (const server of pages) { server.close(); server.closeAllConnections() } })
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'home-renderer-e2e-'))
  store = new Store(dir)
  store.prepare()
  logs = []
  connection = new MemoryConnection()
  await start()
})
test.afterEach(async () => {
  await program.close()
  rmSync(dir, { recursive: true, force: true })
})

const code = () => logs.flatMap((text) => /코드: ([A-Z0-9-]{9})/.exec(text)?.[1] ?? []).at(-1)!
const headers = () => JSON.parse(readFileSync(store.headersFile, 'utf8')) as Record<string, string>

/** 페이지에서 연결을 열고 상태를 window에 모은다. 도구는 Node에 있는 메모리 집에서 실행한다. */
async function open(page: Page, url = `http://localhost:${APP}`) {
  await page.exposeFunction('runTool', (call: never) => runTool(connection, call))
  await page.goto(url)
  await link(page)
}
const link = (page: Page) => page.evaluate(async (port) => {
  const w = window as any
  const { openAgentLink } = await import('/index.ts' as string)
  w.states = []
  w.link = openAgentLink({
    url: `ws://127.0.0.1:${port}/app`, credential: localStorage.getItem('credential'),
    onCredential: (v: string | null) => (v === null ? localStorage.removeItem('credential') : localStorage.setItem('credential', v)),
    onState: (s: unknown) => w.states.push(s), handle: w.runTool,
  })
}, PORT)
const state = (page: Page) => page.evaluate(() => (window as any).states.at(-1))
const pair = (page: Page, value: string) => page.evaluate((v) => (window as any).link.pair(v), value)

async function agent() {
  const client = new Client({ name: 'codex-mcp-client', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), { requestInit: { headers: headers() } }))
  const call = async (name: string, input = {}) => JSON.parse(((await client.callTool({ name, arguments: input })) as any).content[0].text)
  return { call, close: () => client.close() }
}

test('브라우저의 앱이 짝짓고, 에이전트의 요청을 처리하고, 새로 고치거나 프로그램을 다시 켜도 이어진다', async ({ page }) => {
  await open(page)
  await expect.poll(() => state(page)).toEqual({ type: 'pairing', problem: null })
  await pair(page, 'WRONG')
  await expect.poll(() => state(page)).toEqual({ type: 'pairing', problem: 'wrong-code' })
  await pair(page, code())
  await expect.poll(() => state(page)).toEqual({ type: 'connected', agents: [] })

  const { call, close } = await agent()
  expect(await call('create_home', { request_id: rid('r'), name: '우리집' })).toMatchObject({ home: { name: '우리집' } })
  expect(await call('list_homes')).toMatchObject({ homes: [{ name: '우리집' }] })
  await expect.poll(() => state(page)).toEqual({ type: 'connected', agents: ['codex-mcp-client'] })

  await page.reload()
  await link(page)
  await expect.poll(() => state(page)).toMatchObject({ type: 'connected' })
  await program.close()
  await expect.poll(() => state(page)).toEqual({ type: 'unreachable' })
  await start()
  await expect.poll(() => state(page), { timeout: 10_000 }).toMatchObject({ type: 'connected' })
  expect(await call('list_homes')).toMatchObject({ homes: [{ name: '우리집' }] })

  await page.close()
  await expect.poll(async () => (await call('list_homes')).code).toBe('UNAVAILABLE')
  await close()
})

test('두 탭이 붙으면 나중 것만 남는다', async ({ page, context }) => {
  await open(page)
  await expect.poll(() => state(page)).toMatchObject({ type: 'pairing' })
  await pair(page, code())
  await expect.poll(() => state(page)).toMatchObject({ type: 'connected' })
  const second = await context.newPage()
  await open(second)
  await expect.poll(() => state(second)).toMatchObject({ type: 'connected' })
  await expect.poll(() => state(page)).toEqual({ type: 'replaced' })
})

test('다른 웹페이지는 WebSocket을 열 수 없고 에이전트 주소에서도 아무것도 얻지 못한다', async ({ page }) => {
  const received: string[] = []
  page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => received.push(String(payload))))
  await open(page, `http://localhost:${EVIL}`)
  await expect.poll(() => state(page)).toEqual({ type: 'unreachable' })
  expect(received).toEqual([])
  expect(logs).toEqual([])

  // 토큰을 알아도 웹페이지에서는 쓸 수 없다.
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } })
  const results = await page.evaluate(async ({ port, sent, auth }) => {
    const url = `http://127.0.0.1:${port}/mcp`
    const attempt = (init: RequestInit) => fetch(url, init).then((r) => `${r.type} ${r.status}`, () => '막힘')
    return [
      await attempt({}), await attempt({ method: 'POST', body: sent }),
      await attempt({ method: 'POST', body: sent, headers: { ...auth, 'Content-Type': 'application/json' } }),
      await attempt({ method: 'POST', body: sent, mode: 'no-cors' }),
    ]
  }, { port: PORT, sent: body, auth: headers() })
  expect(results).toEqual(['막힘', '막힘', '막힘', 'opaque 0'])
})

/**
 * evil.test를 이 컴퓨터로 돌리는 시험용 프록시. 실제 DNS rebinding처럼 브라우저는 evil.test를 출처로 알고
 * Host·Origin에 evil.test를 붙이지만, 연결은 127.0.0.1로 간다. 이름 풀이를 바꾸는 실행 옵션
 * (Chromium --host-resolver-rules)이 WebKit에는 없어, 두 브라우저 모두 문맥(context) 프록시로 같은 상황을 만든다.
 * evil.test가 아닌 곳으로는 보내지 않는다.
 */
function rebind(): Promise<Server> {
  const target = (host: string | undefined) => {
    const match = /^evil\.test:(\d+)$/.exec(host ?? '')
    return match ? Number(match[1]) : undefined
  }
  const tunnel = (socket: Socket, port: number | undefined, head: Buffer, prefix?: string) => {
    if (port === undefined) return socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    const upstream = connect(port, '127.0.0.1', () => {
      if (prefix === undefined) socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      else upstream.write(prefix)
      upstream.write(head)
      upstream.pipe(socket).pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '')
    const port = url.hostname === 'evil.test' ? Number(url.port || 80) : undefined
    if (port === undefined) return void res.writeHead(502).end()
    const out = forward({ host: '127.0.0.1', port, method: req.method, path: url.pathname + url.search, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(res)
    })
    out.on('error', () => res.destroy())
    req.pipe(out)
  })
  // WebSocket은 프록시에 CONNECT로 터널을 열거나, 절대 주소로 Upgrade 요청을 보낸다.
  server.on('connect', (req, socket: Socket, head: Buffer) => tunnel(socket, target(req.url), head))
  server.on('upgrade', (req, socket: Socket, head: Buffer) => {
    const url = new URL(req.url ?? '')
    const port = url.hostname === 'evil.test' ? Number(url.port || 80) : undefined
    const lines = [`${req.method} ${url.pathname + url.search} HTTP/1.1`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
    tunnel(socket, port, head, lines.join('\r\n') + '\r\n\r\n')
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)))
}

test('이 컴퓨터로 돌린 다른 도메인(DNS rebinding)은 앱과 포트가 같아도 거절한다', async ({ browser }) => {
  const proxy = await rebind()
  const context = await browser.newContext({ proxy: { server: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, bypass: '127.0.0.1,localhost' } })
  try {
    const page = await context.newPage()
    // 페이지가 실제로 evil.test 출처로 열렸는지부터 본다. 그래야 아래 거절이 출처 검사 때문임을 안다.
    await page.goto(`http://evil.test:${APP}`)
    expect(await page.evaluate(() => location.origin)).toBe(`http://evil.test:${APP}`)
    const results = await page.evaluate(async ({ port, app, auth }) => {
      const socket = (url: string) => new Promise<string>((done) => {
        const s = new WebSocket(url)
        s.onopen = () => done('열림')
        s.onerror = () => done('막힘')
      })
      return [
        await socket(`ws://evil.test:${port}/app`), await socket(`ws://127.0.0.1:${port}/app`),
        await fetch(`http://evil.test:${port}/mcp`, { headers: auth }).then((r) => r.status, () => '막힘'),
        // 프록시를 거친 WebSocket이 열릴 수 있음을 함께 본다. 이게 열리지 않으면 위 '막힘'은 거절의 근거가 되지 못한다.
        await socket(`ws://evil.test:${app}/echo`),
      ]
    }, { port: PORT, app: APP, auth: headers() })
    expect(results).toEqual(['막힘', '막힘', '막힘', '열림'])

    // 주소창으로 열면 같은 출처라 Origin이 붙지 않는다. Host만으로 거절해야 한다.
    const response = await page.goto(`http://evil.test:${PORT}/mcp`)
    expect(response!.status()).toBe(403)
    const own = await page.evaluate((auth) => fetch('/mcp', { headers: auth }).then((r) => r.status), headers())
    expect(own).toBe(403)
  } finally {
    await context.close()
    proxy.close()
    proxy.closeAllConnections()
  }
})

test('코드를 추측하면 곧 막히고, 탭을 여럿 열어도 늘지 않는다', async ({ page, context }) => {
  await open(page)
  const second = await context.newPage()
  await open(second)
  for (const p of [page, second]) await expect.poll(() => state(p)).toMatchObject({ type: 'pairing' })
  const real = code()
  for (let i = 0; i < 5; i++) await pair(i % 2 ? page : second, `GUESS-${i}`)
  await expect.poll(async () => [await state(page), await state(second)].map((s) => s.problem)).toContain('too-many-tries')
  for (const p of [page, second]) {
    await pair(p, real)
    await expect.poll(() => state(p)).toEqual({ type: 'pairing', problem: 'too-many-tries' })
  }
  expect(store.hasApps).toBe(false)
})
