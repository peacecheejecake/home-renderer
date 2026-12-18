import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { Change, Scene } from '@home-renderer/scene-core'
import { AgentConnection } from '../../src/agents/connection.ts'
import { AgentHost } from '../../src/agents/host.ts'
import { inProcessRunner, type AgentPoolOptions } from '../../src/agents/pool.ts'
import { createAgentService, type AgentService } from '../../src/agents/service.ts'
import { principalOfToken, type NewAgentToken } from '../../src/agents/tokens.ts'
import { historyRoutes } from '../../src/history/routes.ts'
import { HistoryService, historyFirstScene } from '../../src/history/service.ts'
import { createHistoryStores } from '../../src/history/store.ts'
import { SpaceTrash } from '../../src/history/trash.ts'
import { createMemoService, type MemoService } from '../../src/memos/routes.ts'
import { RoomManager } from '../../src/rooms/manager.ts'
import { fixture, startServer, type Harness } from '../helpers.ts'

export type Json = any

export interface AgentHarness {
  h: Harness
  manager: RoomManager
  history: HistoryService
  memos: MemoService
  agents: AgentService
  f: Awaited<ReturnType<typeof fixture>>
  mcpUrl: string
  /** 저장소로 바로 토큰을 만든다. 기본은 owner의 모든 집 쓰기 토큰 */
  token(input?: Partial<NewAgentToken>, userId?: string): { secret: string; id: string }
  /** 그 토큰으로 같은 스레드에서 도구를 부르는 연결(공통 시험용) */
  connection(secret: string): AgentConnection
  scene(spaceId: string): Promise<Scene>
  editAsUser(spaceId: string, make: (scene: Scene) => Change[], userId?: string): Promise<void>
  close(): Promise<void>
}

/** 이력, 실시간 방, 메모, 서버 MCP를 붙인 시험 서버 */
export async function startAgents(options: { worker?: boolean; pool?: AgentPoolOptions; strangersPerMinute?: number; limits?: { burst?: number; perSecond?: number } } = {}): Promise<AgentHarness> {
  let manager!: RoomManager
  let history!: HistoryService
  let memos!: MemoService
  let agents!: AgentService
  const h = await startServer({
    live: (socket, ctx) => manager.handler(socket, ctx),
    extra: { raw: [{ path: '/mcp', handle: (req, res) => agents.endpoint.handle(req, res) }] },
    withRoutes: (store, now) => {
      const stores = createHistoryStores(store.db, { now })
      manager = new RoomManager({ db: store.db, now, firstScene: historyFirstScene(stores) })
      history = new HistoryService({ db: store.db, rooms: manager, stores, now, noticeMs: 0 })
      const trash = new SpaceTrash({ db: store.db, now })
      memos = createMemoService({ db: store.db, accounts: store, now })
      agents = createAgentService({
        db: store.db, accounts: store, rooms: manager, memos, publicOrigin: 'http://localhost:5331', trustProxy: false, now,
        ...(options.worker ? { pool: { size: 2, ...options.pool } } : { runner: inProcessRunner() }),
        ...(options.strangersPerMinute !== undefined && { strangersPerMinute: options.strangersPerMinute }),
        ...(options.limits && { limits: options.limits }),
      })
      return (deps) => [...historyRoutes({ history, trash, rooms: manager })(deps), ...agents.routes(deps)]
    },
  })
  const f = await fixture(h)
  const self: AgentHarness = {
    h, manager, history, memos, agents, f,
    mcpUrl: `${h.base}/mcp`,
    token(input = {}, userId = f.ids.owner) {
      const made = agents.tokens.create(userId, {
        name: '시험 토큰', homes: 'all', access: 'write', photos: false, library: 'write', expiresAt: h.clock.now + 86_400_000, ...input,
      }, h.clock.now)
      if (!made) throw new Error('토큰 한도')
      return { secret: made.secret, id: made.token.id }
    },
    connection(secret) {
      const token = agents.tokens.verify(secret, h.clock.now)
      if (!token) throw new Error('토큰이 맞지 않는다')
      return new AgentConnection(new AgentHost(agents.deps, principalOfToken(token)), token.userId)
    },
    async scene(spaceId) {
      const room = await manager.open(spaceId, 'main')
      if (!room) throw new Error('방이 없다')
      return room.view.scene
    },
    async editAsUser(spaceId, make, userId = f.ids.owner) {
      const room = await manager.open(spaceId, 'main')
      if (!room) throw new Error('방이 없다')
      const result = await room.serverSubmit({ userId, clientId: `tab-${userId}`, actor: { type: 'user' }, label: '사용자', build: (scene) => make(scene) })
      if (!result.ok) throw new Error(`사용자 편집 거절: ${result.rejection.reason}`)
    },
    async close() {
      await agents.close()
      await manager.close()
      await h.close()
    },
  }
  return self
}

/** MCP SDK 클라이언트. 토큰은 Authorization 머리글로만 보낸다. */
export async function mcpClient(url: string, secret: string, name = '시험 에이전트') {
  const client = new Client({ name, version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${secret}` } } })
  await client.connect(transport)
  const call = async (tool: string, input: Json): Promise<Json> => {
    const result = await client.callTool({ name: tool, arguments: input }) as { content: { type: string; text?: string }[]; isError?: boolean }
    const text = result.content.find((c) => c.type === 'text')?.text ?? '{}'
    return { ...JSON.parse(text), isError: result.isError ?? false, images: result.content.filter((c) => c.type === 'image').length }
  }
  return { client, call, close: () => client.close() }
}

/** MCP 주소에 JSON-RPC 하나를 직접 보낸다(머리글을 시험할 때) */
export async function rawMcp(url: string, headers: Record<string, string>, body: Json = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: '시험', version: '1' } },
}) {
  const res = await fetch(url, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
  })
  return { status: res.status, headers: res.headers, text: await res.text() }
}

export const rid = (name: string) => `${name}-7k2m9qxd`

export const TWO_ROOMS = [
  { action: 'add_room', name: '거실', type: 'living', width: 5000, depth: 4000 },
  { action: 'add_room', name: '침실', type: 'bedroom', width: 3000, attach: { room: '거실', side: 'right' } },
]
