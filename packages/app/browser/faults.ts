import type { Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const outOf = (name: string) => resolve(root, 'node_modules/.cache', name)
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }

const files = { '/app/src/App.tsx': 'App', '/app/src/ui/toasts.tsx': 'Toasts', '/app/src/ui/Properties.tsx': 'Properties', '/app/src/state/homes.ts': 'listHomes' } as const
type Fault = (typeof files)[keyof typeof files]

/** 브라우저 기능을 망가뜨려서는 그 부분에서만 오류를 낼 수 없는 컴포넌트에, 켜고 끄는 오류를 넣어 따로 빌드한다. 배포하는 빌드에는 들어가지 않는다. */
const faults: Plugin = {
  name: 'faults',
  enforce: 'pre',
  transform(code, id) {
    const name = Object.entries(files).find(([file]) => id.endsWith(file))?.[1]
    if (!name) return null
    const next = code.replace(new RegExp(`function ${name}\\(.*\\).* \\{\\n`), (line) => `${line}${name === 'listHomes' ? '  await globalThis.listGate\n' : ''}  if (globalThis.fault === '${name}') throw new Error('일부러 낸 오류: ${name}')\n`)
    if (next === code) throw new Error(`${name}에 오류를 넣을 자리를 찾지 못했습니다`)
    return next
  },
}
export const buildVariant = (name: string, plugin: Plugin) =>
  build({ root, configFile: resolve(root, 'vite.config.ts'), logLevel: 'error', plugins: [plugin], build: { outDir: outOf(name), emptyOutDir: true } })
export const buildWithFaults = () => buildVariant('faults', faults)

/** 같은 주소에서 오류를 넣은 빌드를 대신 준다. */
export const serveFaults = (page: Page) => serveVariant(page, 'faults')
export async function serveVariant(page: Pick<Page, 'route'>, name: string) {
  const out = outOf(name)
  await page.route(/^http:\/\/localhost:/, async (route) => {
    const path = new URL(route.request().url()).pathname
    // 서버 요청(M3-13)은 바꾸지 않고 그대로 보낸다.
    if (/^\/(api|auth)\//.test(path)) return route.fallback()
    const file = resolve(out, path === '/' ? 'index.html' : `.${path}`)
    try {
      await route.fulfill({ body: await readFile(file), contentType: types[extname(file)] ?? 'application/octet-stream' })
    } catch {
      await route.fulfill({ status: 404 })
    }
  })
}
export const setFault = (page: Page, name: Fault | null) => page.evaluate((n) => { (globalThis as { fault?: unknown }).fault = n }, name)

/** 집 목록 읽기를 붙잡아 둔다. 다음에 여는 화면부터 듣는다. */
export const holdList = (page: Page) => page.addInitScript(() => {
  const state = globalThis as unknown as { listGate: Promise<void>; openList(): void }
  state.listGate = new Promise((resolve) => { state.openList = resolve })
})
export const releaseList = (page: Page) => page.evaluate(() => (globalThis as unknown as { openList(): void }).openList())
