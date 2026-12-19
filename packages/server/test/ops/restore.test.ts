import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { png } from '../image-fixtures.ts'
import { LiveClient, putWall } from '../rooms/helpers.ts'
import { freePort, RemoteBrowser, runOps, startMain, writeEnvFile, type RunningServer } from './remote.ts'

/** 서버를 띄울 포트. 다른 작업 폴더에서 같은 시험이 동시에 돌 수 있어 고정하지 않는다. */
const PORT = await freePort()
const BASE = `http://127.0.0.1:${PORT}`

let dir = ''
let server: RunningServer | null = null
afterEach(async () => {
  await server?.stop()
  server = null
  if (dir) rmSync(dir, { recursive: true, force: true })
})

function envFor(name: string, shared: { backups: string; key: string; imageKey: string }) {
  return {
    HOME_RENDERER_ENV: 'development',
    HOME_RENDERER_LOGIN: 'fake',
    HOME_RENDERER_HOST: '127.0.0.1',
    HOME_RENDERER_PORT: String(PORT),
    HOME_RENDERER_PUBLIC_ORIGIN: BASE,
    HOME_RENDERER_APP_ORIGIN: BASE,
    HOME_RENDERER_DB: join(dir, name, 'db.sqlite'),
    HOME_RENDERER_IMAGE_DIR: join(dir, name, 'images'),
    HOME_RENDERER_IMAGE_KEY: shared.imageKey,
    HOME_RENDERER_BACKUP_TARGET: shared.backups,
    HOME_RENDERER_BACKUP_KEY: shared.key,
    HOME_RENDERER_BACKUP_STATE_DIR: join(dir, name, 'backup-state'),
  }
}

const mcp = (secret: string) => fetch(`${BASE}/mcp`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${secret}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: '시험', version: '1' } } }),
}).then(async (res) => { await res.text(); return res.status })

describe('빈 서버로 복구(M3-17 기준 3)', () => {
  it('백업을 빈 폴더에 복구하면 집, 커밋, 이미지, 로그인이 되고 세션·링크·토큰은 모두 끊긴다', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-restore-'))
    const shared = { backups: join(dir, 'backups'), key: randomBytes(32).toString('base64url'), imageKey: randomBytes(32).toString('base64url') }
    const envA = join(dir, 'a.env')
    const envB = join(dir, 'b.env')
    writeEnvFile(envA, envFor('old', shared))
    writeEnvFile(envB, envFor('new', shared))

    // 1. 원래 서버에 집, 이미지, 편집, 커밋, 링크, 토큰, 탈퇴 요청을 만든다.
    server = await startMain(envA)
    const owner = new RemoteBrowser(BASE, BASE)
    await owner.login('owner')
    const ownerId = (await owner.me())!.id
    const spaceId = (await owner.request('POST', '/api/spaces', { json: { name: '복구할 집' } })).data.id as string
    const image = await owner.request('POST', `/api/spaces/${spaceId}/images`, { body: png({ seed: 7 }), contentType: 'image/png' })
    expect(image.status).toBe(201)
    const imageId = image.data.id as string
    const live = await LiveClient.open(owner, `/api/spaces/${spaceId}/branches/main/live`)
    const welcome = await live.hello()
    const levelId = Object.keys(welcome.snapshot!.scene.levels)[0]!
    live.submit([{ ...putWall('w-committed'), entity: { ...(putWall('w-committed') as { entity: object }).entity, levelId } } as never])
    expect((await live.result(1)).type).toBe('confirm')
    const commit = await owner.request('POST', `/api/spaces/${spaceId}/branches/main/commits`, { json: { message: '복구 전 커밋', requestId: 'restore-commit-1' } })
    expect(commit.status).toBe(201)
    const commitId = commit.data.commit.id as string
    // 커밋 뒤 작업본에만 있는 편집
    live.submit([{ ...putWall('w-working', 5000), entity: { ...(putWall('w-working', 5000) as { entity: object }).entity, levelId } } as never])
    expect((await live.result(2)).type).toBe('confirm')
    live.socket.close()

    const link = await owner.request('POST', `/api/spaces/${spaceId}/links`, { json: { kind: 'read' } })
    expect(link.status).toBe(201)
    const viewer = new RemoteBrowser(BASE, BASE)
    expect((await viewer.request('POST', '/api/share/open', { json: { token: link.data.token } })).status).toBe(200)
    expect((await viewer.get('/api/share')).data.links).toHaveLength(1)
    const token = await owner.request('POST', '/api/agent-tokens', { json: { name: '시험', homes: 'all', access: 'write', photos: false, library: 'none', expiresInDays: 30 } })
    expect(token.status).toBe(201)
    const secret = token.data.secret as string
    expect(await mcp(secret)).toBe(200)

    const leaver = new RemoteBrowser(BASE, BASE)
    await leaver.login('leaver')
    const leaverId = (await leaver.me())!.id
    const leaverSpace = (await leaver.request('POST', '/api/spaces', { json: { name: '떠날 사람의 집' } })).data.id as string
    expect((await leaver.request('DELETE', '/api/me')).status).toBe(200)

    // 2. 서버가 도는 중에 백업한다(운영의 매시간 timer와 같은 명령).
    const backup = await runOps(['backup', '--env-file', envA])
    expect(backup.code, backup.stderr).toBe(0)
    expect(JSON.parse(backup.stdout)).toMatchObject({ event: 'backup.done', uploadedImages: 1, missingImages: 0 })
    // 백업 뒤 소유자가 링크를 회수했다. 사본에는 살아 있는 링크다.
    expect((await owner.request('POST', `/api/spaces/${spaceId}/links/${link.data.link.id}/revoke`, { json: {} })).status).toBe(200)
    expect(await server.stop()).toBe(0)
    server = null

    // 3. 빈 폴더로 복구한다.
    const restored = await runOps(['restore', '--env-file', envB])
    expect(restored.code, restored.stderr).toBe(0)
    const report = JSON.parse(restored.stdout.split('\n')[0]!)
    expect(report).toMatchObject({
      event: 'restore.done', images: 1, missingImages: 0, linksRevoked: 1, tokensRevoked: 1, pendingWithdrawals: 1, expiredWithdrawals: 0,
    })
    // 소유자의 세션(탈퇴를 요청한 사람의 세션은 요청 때 이미 지워졌다)
    expect(report.sessionsRemoved).toBe(1)
    // 다시 복구하려 해도 이미 있는 곳에는 덮어쓰지 않는다.
    expect((await runOps(['restore', '--env-file', envB])).code).toBe(1)

    server = await startMain(envB)
    // 4. 예전 세션, 링크 쿠키, 에이전트 토큰은 모두 통하지 않는다.
    expect(await owner.me()).toBeNull()
    expect((await viewer.get('/api/share')).data.links).toEqual([])
    expect((await viewer.get(`/api/spaces/${spaceId}`)).status).toBe(404)
    expect(await mcp(secret)).toBe(401)

    // 5. 다시 로그인하면 같은 사람이고 집, 커밋, 작업본, 이미지가 그대로다.
    const again = new RemoteBrowser(BASE, BASE)
    await again.login('owner')
    expect((await again.me())!.id).toBe(ownerId)
    const spaces = (await again.get('/api/spaces')).data.spaces as { id: string; name: string }[]
    expect(spaces.map((s) => s.name)).toEqual(['복구할 집'])
    const branches = (await again.get(`/api/spaces/${spaceId}/branches`)).data.branches as { id: string; head: string | null }[]
    expect(branches.find((b) => b.id === 'main')?.head).toBe(commitId)
    const commits = (await again.get(`/api/spaces/${spaceId}/commits?from=${commitId}&limit=10`)).data.commits as { message: string }[]
    expect(commits.map((c) => c.message)).toContain('복구 전 커밋')
    expect(JSON.stringify((await again.get(`/api/spaces/${spaceId}/commits/${commitId}`)).data)).toContain('w-committed')
    const tab = await LiveClient.open(again, `/api/spaces/${spaceId}/branches/main/live`)
    const after = await tab.hello()
    expect(after.snapshot!.scene.walls['w-working']).toBeDefined()
    tab.socket.close()
    const urls = await again.request('POST', `/api/spaces/${spaceId}/images/urls`, { json: { ids: [imageId] } })
    const url = urls.data.images[imageId].url as string
    const bytes = await again.get(url.startsWith('http') ? new URL(url).pathname + new URL(url).search : url)
    expect(bytes.status).toBe(200)
    expect(bytes.bytes.equals(png({ seed: 7 }))).toBe(true)
    // 복구 뒤에 소유자가 링크를 새로 만들 수 있다.
    expect((await again.request('POST', `/api/spaces/${spaceId}/links`, { json: { kind: 'read' } })).status).toBe(201)
    expect(await server.stop()).toBe(0)
    server = null

    // 6. 탈퇴 유예는 사본 그대로 이어진다. 유예가 지난 상태가 되면 서버가 시작할 때 정리를 끝낸다.
    const db = new DatabaseSync(join(dir, 'new', 'db.sqlite'))
    expect(db.prepare('SELECT state FROM user_withdrawals WHERE user_id = ?').get(leaverId)).toEqual({ state: 'pending' })
    db.prepare('UPDATE user_withdrawals SET purge_after = ? WHERE user_id = ?').run(Date.now() - 1000, leaverId)
    db.close()
    server = await startMain(envB)
    const purged = async () => {
      const check = new DatabaseSync(join(dir, 'new', 'db.sqlite'), { readOnly: true })
      try {
        return {
          user: check.prepare('SELECT email, name, deleted_at IS NOT NULL AS gone FROM users WHERE id = ?').get(leaverId),
          space: check.prepare('SELECT count(*) AS n FROM spaces WHERE id = ?').get(leaverSpace),
        }
      } finally {
        check.close()
      }
    }
    for (let i = 0; i < 50 && (await purged()).space?.n !== 0; i++) await new Promise((r) => setTimeout(r, 100))
    expect(await purged()).toEqual({ user: { email: null, name: null, gone: 1 }, space: { n: 0 } })
    const back = new RemoteBrowser(BASE, BASE)
    await back.login('leaver')
    expect((await back.me())!.id).not.toBe(leaverId)
    expect((await back.get('/api/spaces')).data.spaces).toEqual([])
  }, 60_000)
})
