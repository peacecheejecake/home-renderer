/**
 * 실제 Claude Code·Codex를 서버 MCP에 붙여 보는 시험(M3-16 기준 2)의 준비. 개발 DB에만 쓴다.
 * 토큰을 DB에 바로 만들고, 에이전트가 읽을 머리글 파일을 내 계정만 읽게 쓴다. 토큰은 화면에 찍지 않는다.
 * 평소에는 앱의 ‘에이전트 토큰’ 화면에서 만든다(docs/agent-setup.md 8장).
 *
 * 쓰는 법(서버가 켜져 있고, 그 사람이 한 번 로그인한 뒤):
 *   HOME_RENDERER_DB=<개발 DB 경로> node packages/server/scripts/agent-trial.ts <이메일>
 *     [--home=<집 id>]... [--read] [--days 1] [--out <파일>] [--url http://localhost:5320]
 * --home을 주면 그 집들만 쓰는 토큰을 만든다(여러 번 줄 수 있다). 없으면 모든 집이다.
 * 집 id는 base64url이라 '-'로 시작할 수 있다. `--home=<id>`로 붙여 쓰는 것을 권하고, 띄어 쓴 `--home <id>`도 받는다.
 * 등록 명령은 전역 설정에 넣는 것과, 전역 설정을 바꾸지 않고 그 실행에만 쓰는 것을 함께 보인다.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { createAgentTokenStore } from '../src/agents/tokens.ts'
import { createSqliteStore } from '../src/sqlite-store.ts'

const optionNames = ['home', 'read', 'days', 'out', 'url'] as const

/**
 * parseArgs는 `--home -abc`처럼 값이 '-'로 시작하면 값을 잊은 것으로 보고 거부한다. 집 id는 '-'로 시작할 수 있으므로
 * 띄어 쓴 --home 값을 `--home=값`으로 붙인다. 다음 인자가 이 스크립트의 옵션 이름이면 값을 잊은 것이니 그대로 둔다.
 */
function joinHomeValues(args: readonly string[]): string[] {
  const isOption = (arg: string) => optionNames.some((name) => arg === `--${name}` || arg.startsWith(`--${name}=`))
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    const next = args[i + 1]
    if (arg === '--') { out.push(...args.slice(i)); break }
    if (arg === '--home' && next !== undefined && next.startsWith('-') && !isOption(next)) {
      out.push(`--home=${next}`)
      i++
    } else out.push(arg)
  }
  return out
}

const { values, positionals } = parseArgs({
  args: joinHomeValues(process.argv.slice(2)),
  allowPositionals: true,
  options: {
    home: { type: 'string', multiple: true, default: [] },
    read: { type: 'boolean', default: false },
    days: { type: 'string', default: '1' },
    out: { type: 'string', default: join(homedir(), '.config', 'home-renderer', 'server-agent-headers.json') },
    url: { type: 'string', default: 'http://localhost:5320' },
  },
})
const email = positionals[0]
const dbPath = process.env.HOME_RENDERER_DB
if (!email || !dbPath) {
  console.error('HOME_RENDERER_DB=<개발 DB> node packages/server/scripts/agent-trial.ts <이메일> [--home=<집 id>]... [--read] [--days 1] [--out 파일] [--url 서버 주소]')
  process.exit(1)
}
if (dbPath.includes('prod') || process.env.HOME_RENDERER_ENV === 'production') {
  console.error('운영 DB에는 쓰지 않는다. 운영에서는 앱의 화면에서 토큰을 만든다.')
  process.exit(1)
}

/** 셸의 작은따옴표 안에 넣을 수 있게 한다. */
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

const store = createSqliteStore(dbPath)
try {
  const user = store.db.prepare('SELECT id FROM users WHERE email = ? AND deleted_at IS NULL').get(email) as { id: string } | undefined
  if (!user) throw new Error('그 이메일로 로그인한 사람이 없다. 서버에 한 번 로그인한 뒤 다시 실행한다.')
  const homes = [...new Set(values.home)]
  for (const id of homes) {
    // 토큰 범위는 구성원 권한보다 넓어지지 않지만, 잘못 적은 id로 아무 집도 못 쓰는 토큰을 만들지 않게 미리 본다.
    if (!(await store.memberRole(id, user.id))) throw new Error(`집 ${id}가 없거나 그 사람이 구성원이 아니다.`)
  }
  const now = Date.now()
  const made = createAgentTokenStore(store.db).create(user.id, {
    name: '실제 에이전트 시험', homes: homes.length > 0 ? homes : 'all', access: values.read ? 'read' : 'write', photos: false, library: 'write',
    expiresAt: now + Number(values.days) * 24 * 60 * 60 * 1000,
  }, now)
  if (!made) throw new Error('토큰 한도를 넘었다')
  mkdirSync(dirname(values.out), { recursive: true, mode: 0o700 })
  writeFileSync(values.out, `${JSON.stringify({ Authorization: `Bearer ${made.secret}` })}\n`, { mode: 0o600 })
  chmodSync(values.out, 0o600)
  const url = `${values.url}/mcp`
  const helper = `cat ${values.out}`
  const server = { type: 'http', url, headersHelper: helper }
  const scope = homes.length > 0 ? `집 ${homes.join(', ')}` : '모든 집'
  console.log(`토큰을 만들었습니다(id ${made.token.id}, ${scope}, ${values.read ? '읽기' : '쓰기'}, ${values.days}일). 머리글 파일: ${values.out}`)

  console.log('\n전역 설정을 바꾸지 않고 이번 실행에만 붙이기(시험에 권함):')
  console.log('  Claude Code: 작업 폴더에 설정 파일을 두고 그 파일만 읽게 한다.')
  console.log(`    printf '%s\\n' ${quote(JSON.stringify({ mcpServers: { 'home-renderer-server': server } }))} > home-renderer-mcp.json`)
  console.log('    claude --strict-mcp-config --mcp-config home-renderer-mcp.json')
  console.log('  Codex: -c로 그 실행에만 설정을 더한다.')
  console.log(`    codex -c ${quote(`mcp_servers.home-renderer-server.url="${url}"`)} -c ${quote(`mcp_servers.home-renderer-server.http_headers_helper="${helper}"`)}`)

  console.log('\n전역 설정에 넣기(계속 쓸 때):')
  console.log('  Claude Code:')
  console.log(`    claude mcp add-json --scope user home-renderer-server ${quote(JSON.stringify(server))}`)
  console.log('  Codex(~/.codex/config.toml):')
  console.log(`    [mcp_servers.home-renderer-server]\n    url = "${url}"\n    http_headers_helper = "${helper}"`)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  await store.close()
}
