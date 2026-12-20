import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { licenses } from './build/licenses.ts'
import { contentPolicy, loginRedirectOf, serverOriginOf, type BuildTarget } from './build/policy.ts'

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
  // 서버 MCP(M3-16). 운영에서는 Caddy가 넘기는 경로다. 로컬 실사용(pnpm local)에서 에이전트가 앱 주소의 /mcp로 붙는다.
  '/mcp': { target: serverTarget },
}

/**
 * 외부 주소로 요청하지 않는다는 약속(build/policy.ts)을 HTML에 넣는다.
 * 개발 서버는 HTML 안에 스크립트를 넣으므로 빌드 결과에만 적용한다.
 */
const contentPolicyPlugin = (policy: () => string): Plugin => ({
  name: 'home-renderer-content-policy',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy() }, injectTo: 'head-prepend' },
  ],
})

/**
 * 빌드는 둘이다.
 * - 웹(기본, `vite build`): dist/. 서버와 같은 출처에서 연다.
 * - 웹뷰 앱(`vite build --mode app`): dist-app/. 앱 껍데기(M5-14)가 싣는다. HOME_RENDERER_SERVER_ORIGIN에 서버의 https 주소를 준다.
 *   HOME_RENDERER_LOGIN_REDIRECT는 로그인 뒤 서버가 돌려보낼 앱 주소다(없으면 서버 도메인의 /app/callback, M5-13).
 */
export default defineConfig(({ mode, command }) => {
  const target: BuildTarget = mode === 'app' ? 'app' : 'web'
  // 앱 빌드에서만 서버 주소를 확인한다. 빌드를 시작하기 전에 잘못 적은 주소를 알린다.
  const server = target === 'app' && command === 'build' ? serverOriginOf(process.env.HOME_RENDERER_SERVER_ORIGIN) : undefined
  const loginRedirect = server ? loginRedirectOf(process.env.HOME_RENDERER_LOGIN_REDIRECT, server) : ''
  return {
    root,
    plugins: [react(), licenses(root), contentPolicyPlugin(() => contentPolicy(target, server))],
    // 앱 코드가 서버 주소를 읽는 곳(src/target.ts). CSP와 같은 값을 쓰도록 여기 한 곳에서 넣는다. 웹은 같은 출처라 비운다.
    define: {
      'import.meta.env.VITE_HOME_RENDERER_SERVER_ORIGIN': JSON.stringify(server?.origin ?? ''),
      'import.meta.env.VITE_HOME_RENDERER_LOGIN_REDIRECT': JSON.stringify(loginRedirect),
    },
    build: {
      outDir: target === 'app' ? 'dist-app' : 'dist',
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
  }
})
