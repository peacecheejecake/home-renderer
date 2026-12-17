import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** 데모 전용 설정. 포트는 PORT로 바꿀 수 있다. */
export default defineConfig({
  plugins: [react()],
  cacheDir: '../node_modules/.vite',
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5302), strictPort: true },
})
