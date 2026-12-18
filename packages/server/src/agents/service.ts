import type { DatabaseSync } from 'node:sqlite'
import type { TrustProxy } from '../http/io.ts'
import type { MemoService } from '../memos/routes.ts'
import type { RoomManager } from '../rooms/manager.ts'
import type { ServerStore } from '../store.ts'
import { AgentBatches } from './batches.ts'
import { KeyedLock, type AgentDeps } from './host.ts'
import { AgentRequestLedger } from './ledger.ts'
import { createAgentEndpoint, type AgentEndpointOptions } from './mcp.ts'
import { AgentPool, type AgentPoolOptions, type AgentRunner } from './pool.ts'
import { agentRoutes } from './routes.ts'
import { createAgentTokenStore } from './tokens.ts'

export interface AgentServiceOptions {
  db: DatabaseSync
  accounts: ServerStore
  rooms: RoomManager
  memos: MemoService
  /** 에이전트에게 알려 줄 서버 주소(설정의 publicOrigin) */
  publicOrigin: string
  trustProxy: TrustProxy
  now?: () => number
  /** 기본은 작업자 스레드 묶음. 테스트는 inProcessRunner()를 넘겨도 된다. */
  runner?: AgentRunner
  pool?: AgentPoolOptions
  limits?: AgentEndpointOptions['limits']
  strangersPerMinute?: number
  log?: (event: string, detail?: Record<string, unknown>) => void
}

/**
 * 서버 MCP와 에이전트 토큰(M3-16)을 조립한다.
 * createServerApp에 routes()를 더하고 raw에 endpoint를 넘긴다. 끌 때는 close()로 작업자 스레드를 끝낸다.
 */
export function createAgentService(options: AgentServiceOptions) {
  const now = options.now ?? Date.now
  const tokens = createAgentTokenStore(options.db)
  const batches = new AgentBatches(options.db, now)
  const ledger = new AgentRequestLedger(options.db, now)
  const deps: AgentDeps = {
    db: options.db, accounts: options.accounts, rooms: options.rooms, memos: options.memos, ledger, batches, now, locks: new KeyedLock(),
  }
  const runner = options.runner ?? new AgentPool(options.pool)
  const endpoint = createAgentEndpoint({
    deps, tokens, runner, trustProxy: options.trustProxy,
    ...(options.limits && { limits: options.limits }),
    ...(options.strangersPerMinute !== undefined && { strangersPerMinute: options.strangersPerMinute }),
    ...(options.log && { log: options.log }),
  })
  // 처리한 요청의 기록은 7일, 에이전트 묶음은 30일(브랜치마다 500개)이 지나면 지운다.
  const prune = setInterval(() => {
    ledger.prune()
    batches.prune()
  }, 60 * 60 * 1000)
  prune.unref()
  return {
    tokens,
    batches,
    deps,
    routes: agentRoutes({ tokens, batches, deps, publicOrigin: options.publicOrigin }),
    endpoint: { path: endpoint.path, handle: endpoint.handle },
    async close() {
      clearInterval(prune)
      await endpoint.close()
      await runner.close()
    },
  }
}

export type AgentService = ReturnType<typeof createAgentService>
