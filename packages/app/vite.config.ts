import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { licenses } from './build/licenses.ts'

const root = import.meta.dirname
const packages = resolve(root, '..')
const port = Number(process.env.PORT ?? 5304)

/**
 * 서버(packages/server). 앱과 같은 출처로 묶어 로그인 쿠키가 그대로 붙게 한다(M3-5에서 정함).
 * 서버의 HOME_RENDERER_PUBLIC_ORIGIN과 HOME_RENDERER_APP_ORIGIN은 이 앱의 주소로 둔다(로그인 콜백도 이 주소로 온다).
 */
const serverTarget = process.env.HOME_RENDERER_SERVER ?? 'http://127.0.0.1:5331'
// changeOrigin을 켜지 않는다. 서버가 Origin 머리글로 다른 사이트의 쓰기 요청을 막으므로 브라우저가 보낸 값을 그대로 넘긴다.
const proxy = {
  '/api': { target: serverTarget, ws: true },
  '/auth': { target: serverTarget },
}

/** 이 컴퓨터의 에이전트 연결 프로그램(pnpm mcp). 주소까지 같은 이 연결 하나만 허용한다. 사용자가 켜야 연결한다. */
const agentLink = 'ws://127.0.0.1:5310/app'

/**
 * 외부 주소로 요청하지 않는다는 약속을 브라우저가 지키게 한다.
 * 개발 서버는 HTML 안에 스크립트를 넣으므로 빌드 결과에만 적용한다.
 */
const policy = [
  "default-src 'self'", "img-src 'self' blob: data:", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
  "script-src 'self' 'wasm-unsafe-eval'", `connect-src 'self' blob: data: ${agentLink}`, "worker-src 'self' blob:", "object-src 'none'",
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
  build: {
    rolldownOptions: {
      treeshake: {
        // 불러오는 것만으로 하는 일이 없는 파일들이다. 알려 주지 않으면 에이전트 연결만 쓰는 코드까지 첫 화면에 실린다.
        moduleSideEffects: [{ test: /\/(scene-core|mcp)\/src\//, sideEffects: false }],
      },
    },
  },
  cacheDir: `node_modules/.vite-${port}`,
  server: {
    // 기본값인 localhost로만 연다. 다른 기기에는 빌드 결과만 보여준다(dev:lan).
    port, strictPort: true,
    // 기본값은 저장소 전체라서 samples/의 개인 사진까지 주소로 열린다.
    fs: { allow: [packages, resolve(packages, '../node_modules')] },
    proxy,
  },
  preview: { port, strictPort: true, proxy },
})
