import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // 모든 시험에서 바깥 요청을 막고, 생기면 그 시험을 실패시킨다(완료 기준 7).
    setupFiles: ['./test/no-network.ts'],
  },
})
