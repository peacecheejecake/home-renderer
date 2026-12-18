import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { activateRelease, currentRelease, DeployError, layoutOf, switchCurrent, type DeployContext, type ServiceControl } from '../../src/ops/deploy.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'
import { hashToken, newToken } from '../../src/tokens.ts'

/**
 * 배포의 판단(건강 확인의 release id, 안정 확인, 실패한 배포의 DB 되돌리기와 끊기)을 가짜 서비스로 확인한다.
 * 실제 서버를 띄우는 전체 과정은 deploy.test.ts가 본다.
 */

let dir = ''
let health: Server | undefined
afterEach(async () => {
  await new Promise((resolve) => health ? health.close(resolve) : resolve(undefined))
  health = undefined
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** 버전마다 어떻게 뜨는지 */
interface Behavior {
  /** 건강 확인에 답할 release id. null이면 답하지 않는다 */
  answers: string | null
  /** 뜬 뒤 이만큼 지나면 죽는다 */
  diesAfterMs?: number
  /** 뜰 때 DB에 하는 일 */
  onStart?: (dbPath: string) => void
}

async function setup(behaviors: Record<string, Behavior>) {
  dir = mkdtempSync(join(tmpdir(), 'hr-activate-'))
  const layout = layoutOf(dir)
  for (const id of Object.keys(behaviors)) {
    mkdirSync(join(layout.releases, id), { recursive: true })
    writeFileSync(join(layout.releases, id, 'release.json'), JSON.stringify({ id, source: 'test', createdAt: 0, migrations: [] }))
  }
  mkdirSync(layout.deployDir, { recursive: true })
  await switchCurrent(layout, 'v1')

  const dbPath = join(dir, 'shared', 'data', 'db.sqlite')
  mkdirSync(join(dir, 'shared', 'data'), { recursive: true })
  const store = createSqliteStore(dbPath)
  const owner = await store.upsertUser({ provider: 'fake', subject: 'o', email: 'o@example.com', name: '주인' }, 1)
  await store.createSession({ tokenHash: hashToken(newToken()), userId: owner.id, createdAt: 1, expiresAt: Date.now() + 86_400_000 })
  await store.close()

  let answering: string | null = null
  let up = false
  let timer: NodeJS.Timeout | undefined
  health = createServer((req, res) => {
    if (!up || answering === null) return res.destroy()
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ ok: true, release: answering }))
  })
  await new Promise<void>((resolve) => health!.listen(0, '127.0.0.1', resolve))
  const port = (health.address() as AddressInfo).port

  const started: string[] = []
  const service: ServiceControl = {
    description: '가짜 서비스',
    async start() {
      const id = currentRelease(layout)!
      started.push(id)
      const behavior = behaviors[id]!
      behavior.onStart?.(dbPath)
      up = true
      answering = behavior.answers
      if (behavior.diesAfterMs !== undefined) timer = setTimeout(() => { up = false }, behavior.diesAfterMs)
    },
    async stop() {
      clearTimeout(timer)
      up = false
    },
    alive: () => up,
  }
  const ctx: DeployContext = { layout, service, dbPath, health: { host: '127.0.0.1', port }, healthTimeoutMs: 1500, stableMs: 600 }
  return { ctx, dbPath, started }
}

const count = (dbPath: string, sql: string) => {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return (db.prepare(sql).get() as { n: number }).n
  } finally {
    db.close()
  }
}

describe('배포의 건강 확인(M3-17 기준 1)', () => {
  it('새 버전이 오래 떠 있고 자기 release id로 답하면 성공이다', async () => {
    const { ctx, started } = await setup({ v1: { answers: 'v1' }, v2: { answers: 'v2' } })
    const result = await activateRelease(ctx, 'v2')
    expect(result).toMatchObject({ release: 'v2', previous: 'v1', rolledBack: false })
    expect(started).toEqual(['v2'])
  })

  it('다른 release id로 답하면(앞 버전이 아직 떠 있는 등) 성공으로 치지 않고 되돌린다', async () => {
    const { ctx, started } = await setup({ v1: { answers: 'v1' }, v2: { answers: 'v1' } })
    await expect(activateRelease(ctx, 'v2')).rejects.toBeInstanceOf(DeployError)
    expect(started).toEqual(['v2', 'v1'])
    expect(currentRelease(ctx.layout)).toBe('v1')
  })

  it('첫 건강 확인 뒤 곧 죽는 버전은 실패로 보고, 그사이 받은 것이 있으면 DB를 되돌린 뒤 세션을 끊는다', async () => {
    const { ctx, dbPath, started } = await setup({
      v1: { answers: 'v1' },
      v2: {
        answers: 'v2',
        diesAfterMs: 200,
        // DB 변경을 하나 적용하고 로그인을 하나 받은 뒤 죽는다.
        onStart(path) {
          const db = new DatabaseSync(path)
          db.prepare("INSERT INTO schema_migrations (id, checksum, applied_at) VALUES ('9999_test', 'x', 1)").run()
          db.prepare("INSERT INTO sessions (id, token_hash, user_id, created_at, expires_at) SELECT 's2', 'h2', id, 2, 9999999999999 FROM users").run()
          db.close()
        },
      },
    })
    expect(count(dbPath, 'SELECT count(*) AS n FROM sessions')).toBe(1)
    const error = await activateRelease(ctx, 'v2').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DeployError)
    expect((error as { result: { restoredDb: boolean } }).result.restoredDb).toBe(true)
    expect(started).toEqual(['v2', 'v1'])
    // DB 변경은 배포 직전으로 돌아갔고, 떠 둔 DB보다 앞선 상태를 본 사람이 있을 수 있어 세션은 모두 끊었다.
    expect(count(dbPath, "SELECT count(*) AS n FROM schema_migrations WHERE id = '9999_test'")).toBe(0)
    expect(count(dbPath, 'SELECT count(*) AS n FROM sessions')).toBe(0)
  })
})
