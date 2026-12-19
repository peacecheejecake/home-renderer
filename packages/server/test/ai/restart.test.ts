import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AiFeatureRegistry } from '../../src/ai/features.ts'
import { loadAiConfig } from '../../src/ai/config.ts'
import { createDiskAiInputFiles } from '../../src/ai/inputs.ts'
import { AiService, type AiJobInput } from '../../src/ai/service.ts'
import { testPointsFeature } from '../../src/ai/testing.ts'
import { inspectImage, SPACE_IMAGE_LIMITS } from '../../src/images/format.ts'
import { createSqliteStore, type SqliteStore } from '../../src/sqlite-store.ts'
import { png } from '../image-fixtures.ts'
import { bigPng, hangingTransport } from './helpers.ts'

let dir = ''
const opened: { store: SqliteStore; ai: AiService }[] = []
afterEach(async () => {
  for (const { ai, store } of opened.splice(0)) {
    await ai.close()
    await store.close()
  }
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

const principal = { kind: 'user' as const, userId: 'u1', sessionId: '' }

function open(transport: ReturnType<typeof hangingTransport>) {
  const store = createSqliteStore(join(dir, 'db.sqlite'))
  store.db.prepare(`INSERT OR IGNORE INTO users (id, provider, subject, created_at) VALUES ('u1', 'fake', 'owner', 0)`).run()
  const ai = new AiService({
    db: store.db, accounts: store, images: { read: async () => null, records: null as never },
    inputs: createDiskAiInputFiles(join(dir, 'images', 'ai-inputs')),
    config: loadAiConfig({ HOME_RENDERER_AI_USERS: 'owner' }), loginProvider: 'fake',
    features: new AiFeatureRegistry([testPointsFeature]), transport,
  })
  opened.push({ store, ai })
  return { store, ai }
}

async function input(ai: AiService, seed: number) {
  const bytes = png({ seed })
  return (await ai.saveInput('u1', bytes, inspectImage(bytes, SPACE_IMAGE_LIMITS))).id
}
const job = (inputs: string[]): AiJobInput => ({ feature: 'TEST_POINTS', source: { kind: 'upload', inputs } })

describe('서버 재시작(M4-3 기준 4, 8)', () => {
  it('작업 중에 멈추면 다시 시작할 때 실패(다시 시도 가능)가 되고, 부르기 전이면 예약을 돌려주고 부른 뒤면 최대 비용을 장부에 넣는다', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-ai-'))
    const transport = hangingTransport()
    const before = open(transport)
    const a = await input(before.ai, 1)
    const b = await input(before.ai, 2)
    const first = (await before.ai.create(principal, job([a]))).job
    const second = (await before.ai.create(principal, job([b]))).job
    // 같은 입력은 두 작업에 쓸 수 없다.
    await expect(before.ai.create(principal, job([b]))).rejects.toMatchObject({ code: 'INPUT_USED' })
    await transport.started
    expect(before.ai.usage('u1').user!.reservedUsd).toBeCloseTo(first.maxUsd + second.maxUsd, 6)

    // 프로세스가 죽은 것처럼 정리 없이 새 서버를 연다.
    const after = open(hangingTransport())
    expect(after.ai.get('u1', first.id)).toMatchObject({
      state: 'failed', error: { code: 'INTERRUPTED', retryable: true }, uncertainCost: true, costUsd: first.maxUsd,
    })
    expect(after.ai.get('u1', second.id)).toMatchObject({ state: 'failed', error: { code: 'INTERRUPTED', retryable: true }, costUsd: 0 })
    const usage = after.ai.usage('u1')
    expect(usage.user).toMatchObject({ reservedUsd: 0, usedUsd: first.maxUsd })
    expect(usage.server).toMatchObject({ reservedUsd: 0, usedUsd: first.maxUsd })
    await after.ai.sweep()
    expect((after.store.db.prepare('SELECT COUNT(*) AS n FROM ai_inputs').get() as { n: number }).n).toBe(0)
    // 이전 프로세스가 나중에 끝나도 정산을 두 번 하지 않는다.
    await before.ai.close()
    expect(after.ai.usage('u1').user!.usedUsd).toBe(first.maxUsd)
    // 다시 시작한 서버에서 같은 요청을 다시 보낼 수 있다(입력은 다시 올린다).
    const again = await input(after.ai, 1)
    expect((await after.ai.create(principal, job([again]))).job.state).toMatch(/queued|running/)
  })
})

describe('메모리 한도(M4-3 기준 6)', () => {
  it('힙을 256MB로 묶은 프로세스에서 4096×4096 이미지 작업이 끝난다', () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-ai-mem-'))
    const file = join(dir, 'big.png')
    writeFileSync(file, bigPng(4096, 4096))
    const child = spawnSync(process.execPath, ['--max-old-space-size=256', join(import.meta.dirname, 'memory-child.ts'), file], {
      encoding: 'utf8', timeout: 60_000,
    })
    expect(child.status, child.stderr).toBe(0)
    const out = JSON.parse(child.stdout.trim().split('\n').at(-1)!) as { state: string; result: { sent: { width: number; height: number }[] }; heapLimit: number; rss: number }
    expect(out.state).toBe('done')
    // 한도에는 새 세대 공간이 더해진다.
    expect(out.heapLimit).toBeLessThan(512 * 1024 * 1024)
    expect(out.result.sent[0]!.width).toBeLessThanOrEqual(2576)
    expect(out.rss).toBeLessThan(1024 * 1024 * 1024)
  }, 60_000)
})
