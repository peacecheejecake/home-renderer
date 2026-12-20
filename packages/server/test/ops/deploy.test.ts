import { createWebSocketTransport, MemoryPendingStore, MemoryTabHub, openCollabClient, type CollabClient } from '@home-renderer/collab'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { copySourceTree, dbMigrations, layoutOf, readState } from '../../src/ops/deploy.ts'
import { LiveClient, putWall, sleep } from '../rooms/helpers.ts'
import { freePort, RemoteBrowser, runOps, writeEnvFile } from './remote.ts'
import { guardDir, stopProcessesUnder } from './sweep.ts'

/** 서버를 띄울 포트. 다른 작업 폴더에서 같은 시험이 동시에 돌 수 있어 고정하지 않는다. */
const PORT = await freePort()
const BASE = `http://127.0.0.1:${PORT}`
const REPO = join(import.meta.dirname, '..', '..', '..', '..')

let dir = ''
let guard: ReturnType<typeof guardDir> | null = null
const clients: CollabClient[] = []
// 서버는 SIGTERM 뒤 20초까지 기다린 다음 SIGKILL로 끈다. 기본 10초로 끊으면 부하 때 정리가 끝나기 전에 시험이 실패한다.
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close()
  if (dir) {
    // 이 시험이 띄운 것만 끈다. 시간 초과로 끝났으면 운영 명령(deploy)이 아직 돌며 서버를 새로 띄울 수 있어,
    // pid 파일의 서버만이 아니라 이 임시 폴더를 명령줄에 담은 프로세스(운영 명령과 서버)를 모두 끈다.
    await stopProcessesUnder(dir, { except: guard ? [guard.pid] : [] })
    rmSync(dir, { recursive: true, force: true })
  }
  guard?.release()
  guard = null
  dir = ''
}, 40_000)

async function until(check: () => boolean, timeoutMs: number, what: string) {
  const end = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > end) throw new Error(`기다린 상태가 되지 않았다: ${what}`)
    await sleep(25)
  }
}

/** source 폴더의 서버에 DB 변경 하나를 더한다(새 버전 흉내). */
function addMigration(source: string, id: string, name: string) {
  const dirPath = join(source, 'packages', 'server', 'src', 'db', 'migrations')
  writeFileSync(join(dirPath, `${id}.ts`), `import type { Migration } from '../migrate.ts'\n\nexport const ${name}: Migration = { id: '${id}', sql: 'CREATE TABLE ${name} (id INTEGER PRIMARY KEY) STRICT;' }\n`)
  const index = join(dirPath, 'index.ts')
  const text = readFileSync(index, 'utf8')
  writeFileSync(index, text.replace(/\]\s*$/, `, ${name}]\n`).replace("import type { Migration } from '../migrate.ts'", `import type { Migration } from '../migrate.ts'\nimport { ${name} } from './${id}.ts'`))
}

const health = async () => (await (await fetch(`${BASE}/api/health`)).json()) as { ok: boolean; release: string | null }

describe('배포와 되돌리기(M3-17 기준 1)', () => {
  it('명령 하나로 새 버전을 올리고, 실패하면 자동으로, 명령으로도 앞 버전으로 돌아가며, 편집자는 끊겨도 이어 간다', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-deploy-'))
    // 실행기를 끊어 afterEach가 돌지 못해도 서버가 남지 않게 한다.
    guard = guardDir(dir)
    const root = join(dir, 'root')
    const source = join(dir, 'source')
    mkdirSync(join(root, 'shared'), { recursive: true })
    await copySourceTree(REPO, source)
    expect(existsSync(join(source, 'samples'))).toBe(false)
    const envFile = join(root, 'shared', 'home-renderer.env')
    writeEnvFile(envFile, {
      HOME_RENDERER_ENV: 'development', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_HOST: '127.0.0.1', HOME_RENDERER_PORT: String(PORT),
      HOME_RENDERER_PUBLIC_ORIGIN: BASE, HOME_RENDERER_APP_ORIGIN: BASE,
      HOME_RENDERER_DB: join(root, 'data', 'db.sqlite'), HOME_RENDERER_IMAGE_DIR: join(root, 'data', 'images'),
    })
    const deploy = () => runOps(['deploy', '--root', root, '--source', source, '--app', 'skip', '--offline', '--stable-seconds', '1'])

    // 환경 파일을 남이 읽을 수 있으면 배포하지 않는다.
    writeFileSync(envFile, readFileSync(envFile), { mode: 0o644 })
    const { chmodSync } = await import('node:fs')
    chmodSync(envFile, 0o644)
    const refused = await deploy()
    expect(refused.code).toBe(1)
    expect(refused.stderr).toMatch(/chmod 600/)
    chmodSync(envFile, 0o600)

    // 1. 첫 배포
    const first = await deploy()
    expect(first.code, first.stderr).toBe(0)
    const v1 = readState(layoutOf(root)).current!
    expect((await health()).release).toBe(v1)
    expect(statSync(join(root, 'shared', 'logs', 'server.log')).mode & 0o077).toBe(0)

    const owner = new RemoteBrowser(BASE, BASE)
    await owner.login('owner')
    const spaceId = (await owner.request('POST', '/api/spaces', { json: { name: '배포 시험 집' } })).data.id as string
    const room = `/api/spaces/${spaceId}/branches/main/live`
    const transport = createWebSocketTransport(`ws://127.0.0.1:${PORT}${room}`, {
      createSocket: (url) => new WebSocket(url, { headers: { cookie: owner.cookieHeader, origin: BASE } }) as never,
    })
    // 다시 연결 간격의 상한만 줄인다(기본 30초). 끊김과 대기 묶음을 다루는 방식은 앱과 같다.
    const client = await openCollabClient({ room, transport, store: new MemoryPendingStore(), tabs: new MemoryTabHub().tab(), timing: { retryMaxMs: 3000 } })
    clients.push(client)
    await until(() => client.state.status === 'online' && client.state.ready, 10_000, '처음 연결')
    const levelId = Object.keys(client.view()!.levels)[0]!
    const wall = (id: string, x: number) => {
      const change = putWall(id, x) as { entity: object }
      return { ...change, entity: { ...change.entity, levelId } } as never
    }
    client.submit({ label: '벽', changes: [wall('w-v1', 0)] })
    await until(() => client.state.pending === 0, 10_000, 'v1 확정')

    /** 배포가 도는 동안 계속 편집하고, 상태 변화를 적는다. */
    async function editDuring(run: Promise<{ code: number | null; stdout: string; stderr: string }>, prefix: string) {
      const statuses = new Set<string>()
      const ids: string[] = []
      let finished = false
      void run.then(() => { finished = true })
      for (let i = 0; !finished; i++) {
        statuses.add(client.state.status)
        if (i % 4 === 0) {
          const id = `${prefix}-${ids.length}`
          ids.push(id)
          client.submit({ label: '벽', changes: [wall(id, ids.length * 1000)] })
        }
        await sleep(25)
      }
      return { result: await run, statuses, ids }
    }

    // 2. DB 변경이 있는 새 버전. 서버가 멈춘 사이에도 편집하고, 끝나면 모두 확정된다.
    addMigration(source, '0100-ops-trial', 'opsTrial')
    const second = await editDuring(deploy(), 'w-v2')
    expect(second.result.code, second.result.stderr).toBe(0)
    const v2 = readState(layoutOf(root)).current!
    expect(v2).not.toBe(v1)
    expect((await health()).release).toBe(v2)
    expect(second.statuses.has('offline') || second.statuses.has('connecting')).toBe(true)
    await until(() => client.state.status === 'online' && client.state.pending === 0, 30_000, 'v2 뒤 대기 묶음 확정')
    expect(dbMigrations(join(root, 'data', 'db.sqlite'))).toContain('0100-ops-trial')
    const seen = await LiveClient.open(owner, room)
    const afterV2 = await seen.hello()
    seen.socket.close()
    for (const id of ['w-v1', ...second.ids]) expect(afterV2.snapshot!.scene.walls[id], id).toBeDefined()
    // v2가 받은 편집. 아래에서 v2 배포 직전 DB로 되돌리면 사라진다.
    client.submit({ label: '벽', changes: [wall('w-only-v2', 80_000)] })
    await until(() => client.state.pending === 0, 10_000, 'v2 편집 확정')
    const epochBefore = client.state.epoch

    // 3. 시작하지 못하는 버전(DB 변경을 적용한 뒤 죽는다). 건강 확인이 실패해 DB와 버전이 자동으로 돌아온다.
    addMigration(source, '0101-ops-broken', 'opsBroken')
    const main = join(source, 'packages', 'server', 'src', 'main.ts')
    writeFileSync(main, readFileSync(main, 'utf8').replace(/^(const store = createSqliteStore.*)$/m, "$1\nthrow new Error('시험용 시작 실패')"))
    const third = await editDuring(deploy(), 'w-v3')
    expect(third.result.code).toBe(1)
    expect(third.result.stderr).toMatch(/되돌렸다/)
    expect(readState(layoutOf(root)).current).toBe(v2)
    expect((await health()).release).toBe(v2)
    expect(dbMigrations(join(root, 'data', 'db.sqlite'))).not.toContain('0101-ops-broken')
    expect(readFileSync(join(root, 'shared', 'logs', 'server.log'), 'utf8')).toContain('시험용 시작 실패')
    // 실패한 버전은 아무것도 받지 못했으므로 세션과 방이 그대로다. 그사이 편집도 확정된다.
    await until(() => client.state.status === 'online' && client.state.pending === 0, 30_000, '자동 되돌리기 뒤 대기 묶음 확정')
    expect(await owner.me()).not.toBeNull()

    // 4. 명령으로 v1으로 돌아간다. v1은 0100을 모르므로 --restore-db 없이는 거절하고, 주면 v2 배포 직전 DB로 돌아간다.
    const needsDb = await runOps(['rollback', '--root', root, '--to', v1])
    expect(needsDb.code).toBe(3)
    expect(needsDb.stderr).toMatch(/--restore-db/)
    const back = await runOps(['rollback', '--root', root, '--to', v1, '--restore-db'])
    expect(back.code, back.stderr).toBe(0)
    expect((await health()).release).toBe(v1)
    expect(dbMigrations(join(root, 'data', 'db.sqlite'))).not.toContain('0100-ops-trial')
    expect(readdirSync(join(root, 'shared', 'deploy')).some((n) => n.startsWith('db-at-rollback-'))).toBe(true)
    // 과거 DB라 세션을 끊었다. 다시 로그인하면 클라이언트가 새 세대로 이어 붙고 다음 편집이 확정된다.
    expect(await owner.me()).toBeNull()
    await owner.login('owner')
    await until(() => client.state.status === 'online' && client.state.epoch !== epochBefore, 30_000, '되돌린 뒤 새 세대로 다시 연결')
    expect(client.view()?.walls['w-only-v2']).toBeUndefined()
    expect(client.view()?.walls['w-v1']).toBeDefined()
    client.submit({ label: '벽', changes: [wall('w-after-rollback', 90_000)] })
    await until(() => client.state.pending === 0 && client.state.status === 'online', 30_000, '되돌린 뒤 편집 확정')
    const check = await LiveClient.open(owner, room)
    const final = await check.hello()
    check.socket.close()
    expect(final.snapshot!.scene.walls['w-after-rollback']).toBeDefined()
    expect(final.snapshot!.scene.walls['w-only-v2']).toBeUndefined()
  }, 180_000)
})
