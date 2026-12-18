import { MemoryConnection } from '@home-renderer/mcp'
import { describe, expect, it } from 'vitest'
import { normalize, scriptedRun, toolContract } from '../../../mcp/test/contract.ts'
import { mcpClient, startAgents } from './helpers.ts'

// 앱(메모리 연결)과 같은 시험을 서버 연결로 다시 돌린다(M3-16 기준 1).
toolContract('서버 연결', async () => {
  const a = await startAgents()
  const write = a.token()
  const read = a.token({ access: 'read' })
  return {
    connection: a.connection(write.secret),
    readOnly: a.connection(read.secret),
    async addHome(name, scene) {
      const space = await a.h.store.createSpace({ name, ownerId: a.f.ids.owner, now: a.h.clock.now })
      await a.manager.createWorkingCopy(space.id, 'main', scene)
      return space.id
    },
    scene: (id) => a.scene(id),
    editAsUser: (id, make) => a.editAsUser(id, make),
    async addMemo(homeId, memo) {
      const store = a.memos.storeFor({ kind: 'user', userId: a.f.ids.owner, sessionId: 's' })
      await store.create({ ...memo, homeId, place: null })
    },
    close: () => a.close(),
  }
})

describe('대본: 앱과 서버의 결과가 같다', () => {
  it('같은 순서로 부르면 같은 형식의 결과가 나온다(작업자 스레드와 MCP 클라이언트로)', async () => {
    const memory = normalize(await scriptedRun(new MemoryConnection()))
    const a = await startAgents({ worker: true })
    try {
      const agent = await mcpClient(a.mcpUrl, a.token().secret, '대본 에이전트')
      const server = normalize(await scriptedRun(agent.call))
      await agent.close()
      expect(server).toEqual(memory)
    } finally {
      await a.close()
    }
  })
})
