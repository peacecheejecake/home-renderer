/**
 * 실제 Claude Code·Codex를 서버 MCP에 붙여 보는 시험(M3-16 기준 2)의 준비. 개발 DB에만 쓴다.
 * 앱 화면(M3-15)이 생기기 전이라 토큰을 DB에 바로 만들고, 에이전트가 읽을 머리글 파일을 내 계정만 읽게 쓴다.
 * 토큰은 화면에 찍지 않는다.
 *
 * 쓰는 법(서버가 켜져 있고, 그 사람이 한 번 로그인한 뒤):
 *   HOME_RENDERER_DB=<개발 DB 경로> node packages/server/scripts/agent-trial.ts <이메일> [--read] [--days 1] [--out <파일>] [--url http://localhost:5320]
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { createAgentTokenStore } from '../src/agents/tokens.ts'
import { createSqliteStore } from '../src/sqlite-store.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    read: { type: 'boolean', default: false },
    days: { type: 'string', default: '1' },
    out: { type: 'string', default: join(homedir(), '.config', 'home-renderer', 'server-agent-headers.json') },
    url: { type: 'string', default: 'http://localhost:5320' },
  },
})
const email = positionals[0]
const dbPath = process.env.HOME_RENDERER_DB
if (!email || !dbPath) {
  console.error('HOME_RENDERER_DB=<개발 DB> node packages/server/scripts/agent-trial.ts <이메일> [--read] [--days 1] [--out 파일] [--url 서버 주소]')
  process.exit(1)
}
if (dbPath.includes('prod') || process.env.HOME_RENDERER_ENV === 'production') {
  console.error('운영 DB에는 쓰지 않는다. 운영에서는 앱의 화면에서 토큰을 만든다.')
  process.exit(1)
}

const store = createSqliteStore(dbPath)
try {
  const user = store.db.prepare('SELECT id FROM users WHERE email = ? AND deleted_at IS NULL').get(email) as { id: string } | undefined
  if (!user) throw new Error('그 이메일로 로그인한 사람이 없다. 서버에 한 번 로그인한 뒤 다시 실행한다.')
  const now = Date.now()
  const made = createAgentTokenStore(store.db).create(user.id, {
    name: '실제 에이전트 시험', homes: 'all', access: values.read ? 'read' : 'write', photos: false, library: 'write',
    expiresAt: now + Number(values.days) * 24 * 60 * 60 * 1000,
  }, now)
  if (!made) throw new Error('토큰 한도를 넘었다')
  mkdirSync(dirname(values.out), { recursive: true, mode: 0o700 })
  writeFileSync(values.out, `${JSON.stringify({ Authorization: `Bearer ${made.secret}` })}\n`, { mode: 0o600 })
  chmodSync(values.out, 0o600)
  const url = `${values.url}/mcp`
  console.log(`토큰을 만들었습니다(id ${made.token.id}, ${values.days}일). 머리글 파일: ${values.out}`)
  console.log('\nClaude Code:')
  console.log(`  claude mcp add-json --scope user home-renderer-server '{"type":"http","url":"${url}","headersHelper":"cat ${values.out}"}'`)
  console.log('\nCodex(~/.codex/config.toml):')
  console.log(`  [mcp_servers.home-renderer-server]\n  url = "${url}"\n  http_headers_helper = "cat ${values.out}"`)
} finally {
  await store.close()
}
