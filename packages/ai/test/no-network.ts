// 시험 중 바깥 요청 차단. 전역 fetch와 소켓 연결을 막고, 시도가 있으면 그 시험을 실패시킨다.
// 실제 SDK 전송을 시험할 때는 fetch를 주입하므로 여기를 지나지 않는다.
import net from 'node:net'
import { afterEach, beforeEach, expect } from 'vitest'

export const networkAttempts: string[] = []

const blockedFetch = (async (input: unknown) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as { url?: string }).url)
  networkAttempts.push(`fetch ${url}`)
  throw new Error(`시험 중 바깥 요청이 막혔다: ${url}`)
}) as typeof globalThis.fetch

globalThis.fetch = blockedFetch

const originalConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function blockedConnect(this: net.Socket, ...args: unknown[]) {
  const first = args[0] as { host?: string; port?: number; path?: string } | number | string
  const target = typeof first === 'object' && first !== null ? `${first.host ?? first.path ?? ''}:${first.port ?? ''}` : String(first)
  networkAttempts.push(`socket ${target}`)
  throw new Error(`시험 중 바깥 연결이 막혔다: ${target}`)
} as typeof originalConnect

beforeEach(() => {
  networkAttempts.length = 0
  globalThis.fetch = blockedFetch
})

afterEach(() => {
  expect(networkAttempts, '시험 중 바깥 요청이 있었다').toEqual([])
})
