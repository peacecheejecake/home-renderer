import { defineConfig } from 'vitest/config'

// 브라우저가 필요한 시험은 browser/에 두고 test:browser로 따로 실행한다.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } })
