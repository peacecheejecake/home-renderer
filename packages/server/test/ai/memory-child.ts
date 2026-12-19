// 1GB 서버를 흉내 낸 메모리 한도(--max-old-space-size)에서 큰 이미지 작업 하나를 끝까지 돌린다(M4-3 기준 6).
// 부모 시험(restart.test.ts)이 자식 프로세스로 띄운다. 가짜 전송만 쓰고 바깥에 요청하지 않는다.
import { readFileSync } from 'node:fs'
import { AiFeatureRegistry } from '../../src/ai/features.ts'
import { loadAiConfig } from '../../src/ai/config.ts'
import { createMemoryAiInputFiles } from '../../src/ai/inputs.ts'
import { AiService } from '../../src/ai/service.ts'
import { answeringTransport, testPointsFeature } from '../../src/ai/testing.ts'
import { inspectImage, SPACE_IMAGE_LIMITS } from '../../src/images/format.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'

const bytes = readFileSync(process.argv[2]!)
const store = createSqliteStore(':memory:')
store.db.prepare(`INSERT INTO users (id, provider, subject, created_at) VALUES ('u1', 'fake', 'owner', 0)`).run()
const transport = answeringTransport({ points: [{ x: 10, y: 10, label: 'a' }] })
const ai = new AiService({
  db: store.db, accounts: store, images: { read: async () => null, records: null as never }, inputs: createMemoryAiInputFiles(),
  config: loadAiConfig({ HOME_RENDERER_AI_USERS: 'owner' }), loginProvider: 'fake',
  features: new AiFeatureRegistry([testPointsFeature]), transport,
})
const image = inspectImage(bytes, SPACE_IMAGE_LIMITS)
const input = await ai.saveInput('u1', bytes, image)
const principal = { kind: 'user' as const, userId: 'u1', sessionId: '' }
const { job } = await ai.create(principal, { feature: 'TEST_POINTS', source: { kind: 'upload', inputs: [input.id] } })
await ai.idle()
const done = ai.get('u1', job.id)!
console.log(JSON.stringify({ state: done.state, error: done.error ?? null, result: done.result, heapLimit: (await import('node:v8')).getHeapStatistics().heap_size_limit, rss: process.memoryUsage().rss }))
await ai.close()
await store.close()
