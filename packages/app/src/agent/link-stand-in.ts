import type { ToolCall, ToolReply } from '@home-renderer/mcp'

/** `@home-renderer/mcp/link`와 같은 모양(docs/tasks.md의 'A3와 A4 사이의 약속')의 대역. 네트워크를 쓰지 않는다. */

export type LinkState =
  | { type: 'connecting' }
  | { type: 'unreachable' }
  | { type: 'pairing'; problem: null | 'wrong-code' | 'too-many-tries' | 'revoked' }
  | { type: 'connected'; agents: string[] }
  | { type: 'replaced' }

export interface AgentLink {
  pair(code: string): void
  /** 사용자가 쓰기 허용을 바꿨다. 대역은 없을 수 있다. */
  setWrite?(write: boolean): void
  close(): void
}

export interface LinkOptions {
  url?: string
  credential: string | null
  write?: boolean
  onCredential(credential: string | null): void
  onState(state: LinkState): void
  handle(call: ToolCall): Promise<ToolReply>
}

/** 시험이 이 이름의 전역 함수를 넣어 두면 그것이 연결을 흉내 낸다. 없으면 연결 프로그램이 꺼져 있는 것처럼 행동한다. */
type Driver = (options: LinkOptions) => AgentLink

export function openAgentLink(options: LinkOptions): AgentLink {
  const driver = (globalThis as { agentLinkDriver?: Driver }).agentLinkDriver
  if (driver) return driver(options)
  let closed = false
  options.onState({ type: 'connecting' })
  queueMicrotask(() => { if (!closed) options.onState({ type: 'unreachable' }) })
  return { pair() {}, close() { closed = true } }
}
