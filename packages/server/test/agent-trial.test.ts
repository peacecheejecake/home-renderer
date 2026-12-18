import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAgentTokenStore } from '../src/agents/tokens.ts'
import { createSqliteStore } from '../src/sqlite-store.ts'

const script = join(import.meta.dirname, '../scripts/agent-trial.ts')
let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

/** 개발 DB 흉내: 로그인한 사람 하나와 그 사람의 집 둘, 남의 집 하나 */
async function prepare() {
  dir = mkdtempSync(join(tmpdir(), 'agent-trial-'))
  const db = join(dir, 'dev.sqlite')
  const store = createSqliteStore(db)
  const me = await store.upsertUser({ provider: 'fake', subject: 'me', email: 'me@example.com', name: '나' }, 0)
  const other = await store.upsertUser({ provider: 'fake', subject: 'other', email: 'other@example.com', name: '남' }, 0)
  const [a, b] = [await store.createSpace({ name: '가', ownerId: me.id, now: 0 }), await store.createSpace({ name: '나', ownerId: me.id, now: 0 })]
  const theirs = await store.createSpace({ name: '남의 집', ownerId: other.id, now: 0 })
  await store.close()
  return { db, me: me.id, a: a.id, b: b.id, theirs: theirs.id }
}

const run = (db: string, args: string[]) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [script, ...args], { env: { ...process.env, HOME_RENDERER_DB: db }, encoding: 'utf8', stdio: 'pipe' }) }
  } catch (error) {
    const e = error as { status: number; stdout: string; stderr: string }
    return { code: e.status, out: `${e.stdout}${e.stderr}` }
  }
}

describe('agent-trial 스크립트(M3-18)', () => {
  it('--home으로 고른 집만 쓰는 토큰을 만들고, 전역 설정을 바꾸지 않는 등록 예시를 함께 보인다', async () => {
    const f = await prepare()
    const out = join(dir, 'headers.json')
    const result = run(f.db, ['me@example.com', '--home', f.a, '--home', f.b, '--out', out, '--url', 'http://localhost:5999'])
    expect(result.code).toBe(0)
    const secret = (JSON.parse(readFileSync(out, 'utf8')) as { Authorization: string }).Authorization.replace('Bearer ', '')
    expect(statSync(out).mode & 0o777).toBe(0o600)
    // 비밀값은 화면에 찍지 않는다.
    expect(result.out).not.toContain(secret)
    const store = createSqliteStore(f.db)
    const token = createAgentTokenStore(store.db).verify(secret, Date.now())
    await store.close()
    expect(token).toMatchObject({ userId: f.me, access: 'write' })
    expect([...(token!.homes as string[])].sort()).toEqual([f.a, f.b].sort())
    // 작업 폴더 설정 파일(Claude Code)과 -c(Codex)로 그 실행에만 붙이는 예시
    expect(result.out).toContain('claude --strict-mcp-config --mcp-config home-renderer-mcp.json')
    const config = /printf '%s\\n' '(.+)' > home-renderer-mcp\.json/.exec(result.out)![1]!
    expect(JSON.parse(config)).toEqual({ mcpServers: { 'home-renderer-server': { type: 'http', url: 'http://localhost:5999/mcp', headersHelper: `cat ${out}` } } })
    expect(result.out).toContain(`codex -c 'mcp_servers.home-renderer-server.url="http://localhost:5999/mcp"' -c 'mcp_servers.home-renderer-server.http_headers_helper="cat ${out}"'`)
    expect(result.out).toContain('claude mcp add-json --scope user home-renderer-server')
  })

  it('--home이 없으면 모든 집, 구성원이 아닌 집이나 없는 집을 고르면 토큰을 만들지 않는다', async () => {
    const f = await prepare()
    const out = join(dir, 'headers.json')
    expect(run(f.db, ['me@example.com', '--out', out]).out).toContain('모든 집')
    for (const home of [f.theirs, 'no-such-home']) {
      const result = run(f.db, ['me@example.com', '--home', f.a, '--home', home, '--out', join(dir, 'x.json')])
      expect(result.code).toBe(1)
      expect(result.out).toContain('구성원이 아니다')
    }
    const store = createSqliteStore(f.db)
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM agent_tokens').get() as { n: number }).n).toBe(1)
    await store.close()
  })
})
