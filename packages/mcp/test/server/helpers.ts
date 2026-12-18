import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket as NodeWebSocket } from 'ws'
import { MemoryConnection, runTool, type ToolCall, type ToolReply } from '../../src/index.ts'
import { openAgentLink, type LinkState } from '../../src/link/index.ts'
import { startProgram, type Program, type ProgramOptions } from '../../server/program.ts'
import { Store } from '../../server/store.ts'
import { freePort } from './port.ts'

export type Json = any
export const PORT = await freePort()
export const ORIGIN = 'http://localhost:5304'
export const URL_MCP = `http://127.0.0.1:${PORT}/mcp`
export const URL_APP = `ws://127.0.0.1:${PORT}/app`

const cleanups: (() => unknown)[] = []
export const defer = (cleanup: () => unknown) => { cleanups.push(cleanup) }
export async function cleanUp() {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  // fetch가 앞 시험의 끊긴 연결을 다시 쓰지 않게, 끊긴 것을 알아챌 틈을 준다.
  await new Promise((r) => setTimeout(r, 20))
}

/** 사용자의 실제 설정 폴더를 건드리지 않는다. */
export function temporaryStore() {
  const dir = mkdtempSync(join(tmpdir(), 'home-renderer-mcp-'))
  defer(() => rmSync(dir, { recursive: true, force: true }))
  const store = new Store(join(dir, 'config'))
  store.prepare()
  return store
}
export const headersOf = (store: Store): { Authorization: string } => JSON.parse(readFileSync(store.headersFile, 'utf8'))

export async function start(options: Partial<ProgramOptions> = {}) {
  const store = options.store ?? temporaryStore()
  const logs: string[] = []
  const program: Program = await startProgram({ port: PORT, store, log: (text) => logs.push(text), ...options })
  defer(() => program.close())
  const codes = () => logs.flatMap((text) => /코드: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(text)?.[1] ?? [])
  return { program, store, logs, codes, code: () => codes().at(-1)! }
}

// Node의 WebSocket은 Origin을 보내지 않으므로 브라우저처럼 보내는 것으로 바꾼다. 브라우저는 연결 오류를 예외로 던지지 않는다.
let origin = ORIGIN
export const setOrigin = (value: string) => { origin = value }
globalThis.WebSocket = class extends NodeWebSocket { 
  constructor(url: string) {
    super(url, { origin })
    this.on('error', () => {})
  }
} as unknown as typeof WebSocket

export async function until<T>(get: () => T | undefined | null | false, what = '기다리던 일', timeout = 5000): Promise<T> {
  for (const end = Date.now() + timeout; Date.now() < end;) {
    const value = get()
    if (value) return value
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error(`${what}이(가) 일어나지 않았습니다`)
}

/** 앱 대신 붙는 쪽. 집은 메모리에 있다. */
export function openApp({ credential = null, connection = new MemoryConnection(), handle, url = URL_APP, write }: {
  credential?: string | null; connection?: MemoryConnection; handle?: (call: ToolCall) => Promise<ToolReply>; url?: string; write?: boolean
} = {}) {
  const states: LinkState[] = []
  const credentials: (string | null)[] = []
  const calls: ToolCall[] = []
  const link = openAgentLink({
    url, credential, ...(write !== undefined && { write }),
    onCredential: (value) => credentials.push(value),
    onState: (state) => states.push(state),
    handle: (call) => {
      calls.push(call)
      return (handle ?? ((c) => runTool(connection, c)))(call)
    },
  })
  defer(() => link.close())
  return { link, states, credentials, calls, connection, reach: (type: LinkState['type']) => until(() => states.at(-1)?.type === type, type) }
}

export async function pairedApp(program: { store: Store }, options: Parameters<typeof openApp>[0] = {}) {
  const app = openApp({ credential: program.store.addApp(), ...options })
  await app.reach('connected')
  return app
}

/** 공식 SDK의 클라이언트로 붙는 에이전트 */
export async function connect(store: Store, { name = 'claude-code', mode = 'legacy' as 'legacy' | 'auto' } = {}) {
  const client = new Client({ name, version: '1.0.0' }, { versionNegotiation: { mode } })
  const transport = new StreamableHTTPClientTransport(new URL(URL_MCP), { requestInit: { headers: headersOf(store) } })
  await client.connect(transport)
  defer(() => client.close())
  const call = async (tool: string, input: object = {}): Promise<Json> => {
    const result = await client.callTool({ name: tool, arguments: input as Record<string, unknown> }) as Json
    return { ...JSON.parse(result.content[0].text), isError: result.isError }
  }
  return { client, transport, call }
}
