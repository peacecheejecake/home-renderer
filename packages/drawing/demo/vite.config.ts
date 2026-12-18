import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const port = Number(process.env.PORT ?? 5307)

/** 빌드 결과에 앱과 같은 CSP를 넣어, PDF 처리기와 글꼴을 같은 출처에서만 불러오는지 브라우저가 지키게 한다. */
const policy = [
  "default-src 'self'", "img-src 'self' blob: data:", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
  "script-src 'self' 'wasm-unsafe-eval'", "connect-src 'self' blob: data:", "worker-src 'self' blob:", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'",
].join('; ')
const contentPolicy: Plugin = {
  name: 'drawing-demo-content-policy',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
  ],
}

export default defineConfig({
  plugins: [react(), contentPolicy],
  server: { host: '127.0.0.1', port, strictPort: true },
  preview: { host: '127.0.0.1', port, strictPort: true },
  build: { outDir: '../node_modules/.demo-dist', emptyOutDir: true },
  cacheDir: `../node_modules/.vite-${port}`,
})
