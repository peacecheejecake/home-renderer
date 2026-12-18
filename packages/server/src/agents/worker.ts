import { runTool, type ToolCall } from '@home-renderer/mcp'
import { parentPort } from 'node:worker_threads'
import { AgentConnection, HOST_METHODS, type HostPort } from './connection.ts'
import { Endpoint } from './rpc.ts'

/**
 * 작업자 스레드(M3-16). 도구 하나를 실행한다. 장면을 읽고 runEdits로 계산하는 일이 여기서 일어나므로
 * 큰 요청이 서버의 주 스레드(실시간 방, HTTP)를 막지 않고, 시간 한도를 넘으면 주 스레드가 스레드째 끝낸다(pool.ts).
 * 집과 메모, 라이브러리 저장은 주 스레드의 AgentHost를 부른다.
 */

if (parentPort) {
  const port = parentPort
  let endpoint: Endpoint | null = null
  const host = Object.fromEntries(HOST_METHODS.map((name) => [name, (...args: unknown[]) => endpoint!.call(`host.${name}`, args)])) as unknown as HostPort
  endpoint = new Endpoint(port, {
    run: async (call: ToolCall, owner: string) => runTool(new AgentConnection(host, owner), call, (error) => {
      // 예상하지 못한 오류. 서버 기록에 남긴다. 입력이나 집의 내용은 적지 않는다.
      console.error('[agents] 도구 실행 중 오류', call.tool, error instanceof Error ? error.stack ?? error.message : error)
    }),
  })
  // 모듈을 다 읽은 뒤에 알린다. 주 스레드는 이것을 받은 뒤부터 도구의 시간을 잰다.
  port.postMessage({ t: 'ready' })
}
