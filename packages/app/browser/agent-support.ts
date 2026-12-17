import type { ToolReply } from '@home-renderer/mcp'
import type { BrowserContext, Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { buildVariant, serveVariant } from './faults.ts'

/** 앱이 실제 연결을 쓰게 된 뒤에도 시험은 연결 프로그램 없이 대역으로 한다. */
const standIn: Plugin = {
  name: 'link-stand-in',
  enforce: 'pre',
  resolveId: (source) => (source.endsWith('/link-module.ts') ? fileURLToPath(new URL('../src/agent/link-stand-in.ts', import.meta.url)) : null),
}
export const buildWithStandIn = () => buildVariant('stand-in', standIn)

interface Fake {
  opened: number
  live: boolean
  credential: string | null
  state(state: object): void
  call(call: object): Promise<ToolReply | 'closed'>
}

/** 이 브라우저의 모든 탭이 대역을 쓰게 한다. 코드는 1234다. */
export async function useStandIn(context: BrowserContext) {
  await serveVariant(context, 'stand-in')
  await context.addInitScript(() => {
    const global = globalThis as unknown as { fakeLink?: Fake; agentLinkDriver: unknown }
    let opened = 0
    global.agentLinkDriver = (options: {
      credential: string | null; onCredential(c: string | null): void; onState(s: object): void; handle(call: object): Promise<ToolReply>
    }) => {
      const link: Fake = {
        opened: ++opened, live: true, credential: options.credential, state: options.onState,
        call: async (call) => {
          if (!link.live) return 'closed'
          const reply = await options.handle(JSON.parse(JSON.stringify(call)) as object)
          return link.live ? reply : 'closed'
        },
      }
      global.fakeLink = link
      options.onState({ type: 'connecting' })
      queueMicrotask(() => { if (link.live) options.onState(options.credential ? { type: 'connected', agents: ['Claude Code'] } : { type: 'pairing', problem: null }) })
      return {
        pair(code: string) {
          if (code !== '1234') return options.onState({ type: 'pairing', problem: 'wrong-code' })
          options.onCredential('credential')
          options.onState({ type: 'connected', agents: [] })
        },
        close() { link.live = false },
      }
    }
  })
}
/** 이미 짝지어 켜 둔 상태로 시작한다. */
export const startConnected = (context: BrowserContext, write = true) => context.addInitScript((value) => {
  if (!localStorage.getItem('home-renderer:agent')) localStorage.setItem('home-renderer:agent', JSON.stringify({ enabled: true, write: value, credential: 'credential' }))
}, write)

export const linkOf = (page: Page) => page.evaluate(() => {
  const { fakeLink } = globalThis as unknown as { fakeLink?: Fake }
  return fakeLink ? { opened: fakeLink.opened, live: fakeLink.live, credential: fakeLink.credential } : null
})
export const setState = (page: Page, state: object) => page.evaluate((s) => (globalThis as unknown as { fakeLink: Fake }).fakeLink.state(s), state)
/** 연결 프로그램은 짧거나 번호 같은 요청 id를 받지 않는다. 시험에서 부르는 이름마다 무작위 id 하나를 쓴다. */
const requestIds = new Map<string, string>()
const requestId = (name: string) => requestIds.get(name) ?? requestIds.set(name, `${name}-${crypto.randomUUID()}`).get(name)!
export async function call(page: Page, tool: string, given: Record<string, unknown>, agent = 'Claude Code'): Promise<ToolReply> {
  const input = { ...given, ...(typeof given.request_id === 'string' && { request_id: requestId(given.request_id) }) }
  await page.waitForFunction(() => (globalThis as unknown as { fakeLink?: Fake }).fakeLink?.live)
  const reply = await page.evaluate((c) => (globalThis as unknown as { fakeLink: Fake }).fakeLink.call(c), { tool, input, agent })
  if (reply === 'closed') throw new Error('연결이 끊겼습니다')
  return reply
}
let number = 0
export const edit = (page: Page, home_id: string, label: string, edits: object[], more: object = {}, agent?: string) =>
  call(page, 'edit_home', { request_id: `request-${number++}`, home_id, label, edits, ...more }, agent)
export const homeId = (page: Page) => new URL(page.url()).hash.replace('#/home/', '')
