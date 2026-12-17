import type { Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = resolve(root, 'node_modules/.cache/faults')
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }

/** 브라우저 기능을 망가뜨려서는 오류를 낼 수 없는 컴포넌트에, 켜고 끄는 오류를 넣어 따로 빌드한다. 배포하는 빌드에는 들어가지 않는다. */
const faults: Plugin = {
  name: 'faults',
  enforce: 'pre',
  transform(code, id) {
    const name = id.endsWith('/src/App.tsx') ? 'App' : id.endsWith('/src/ui/toasts.tsx') ? 'Toasts' : null
    if (!name) return null
    const next = code.replace(new RegExp(`function ${name}\\(.*\\) \\{\\n`), (line) => `${line}  if (globalThis.fault === '${name}') throw new Error('일부러 낸 오류: ${name}')\n`)
    if (next === code) throw new Error(`${name}에 오류를 넣을 자리를 찾지 못했습니다`)
    return next
  },
}
export const buildWithFaults = () => build({ root, configFile: resolve(root, 'vite.config.ts'), logLevel: 'error', plugins: [faults], build: { outDir: out, emptyOutDir: true } })

/** 같은 주소에서 오류를 넣은 빌드를 대신 준다. */
export async function serveFaults(page: Page) {
  await page.route(/^http:\/\/localhost:/, async (route) => {
    const path = new URL(route.request().url()).pathname
    const file = resolve(out, path === '/' ? 'index.html' : `.${path}`)
    try {
      await route.fulfill({ body: await readFile(file), contentType: types[extname(file)] ?? 'application/octet-stream' })
    } catch {
      await route.fulfill({ status: 404 })
    }
  })
}
export const setFault = (page: Page, name: 'App' | 'Toasts' | null) => page.evaluate((n) => { (globalThis as { fault?: unknown }).fault = n }, name)
