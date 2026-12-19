import { defineConfig } from 'vite'

// 5310은 에이전트 연결 프로그램이 쓴다(계획 README의 M4·M5 맞춘 결과)
const server = { host: '127.0.0.1', port: Number(process.env.PORT ?? 5311), strictPort: true }

export default defineConfig({ root: import.meta.dirname, server, preview: server, cacheDir: `../node_modules/.vite-${server.port}` })
