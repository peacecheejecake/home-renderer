import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { licenses } from './build/licenses.ts'

const root = import.meta.dirname
const packages = resolve(root, '..')
const port = Number(process.env.PORT ?? 5304)

/**
 * 외부 주소로 요청하지 않는다는 약속을 브라우저가 지키게 한다.
 * 개발 서버는 HTML 안에 스크립트를 넣으므로 빌드 결과에만 적용한다.
 */
const policy = [
  "default-src 'self'", "img-src 'self' blob: data:", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
  "script-src 'self' 'wasm-unsafe-eval'", "connect-src 'self' blob: data:", "worker-src 'self' blob:", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'",
].join('; ')
const contentPolicy: Plugin = {
  name: 'home-renderer-content-policy',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
  ],
}

export default defineConfig({
  root,
  plugins: [react(), licenses(root), contentPolicy],
  cacheDir: `node_modules/.vite-${port}`,
  server: {
    // 기본값인 localhost로만 연다. 다른 기기에는 빌드 결과만 보여준다(dev:lan).
    port, strictPort: true,
    // 기본값은 저장소 전체라서 samples/의 개인 사진까지 주소로 열린다.
    fs: { allow: [packages, resolve(packages, '../node_modules')] },
  },
  preview: { port, strictPort: true },
})
