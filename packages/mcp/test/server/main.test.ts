import { execFile, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { claudeCommand, codexConfig } from '../../server/guide.ts'
import { configDir } from '../../server/store.ts'
import { freePort } from './port.ts'

const PORT = await freePort()
/** 자식 프로세스를 띄우는 시험. 기기가 바쁘면 Node를 켜는 데만 몇 초가 걸려 기본 5초를 넘는다. */
const SPAWNS = { timeout: 60_000 }
const main = resolve(import.meta.dirname, '../../server/main.ts')
const exec = promisify(execFile)
let root = ''
let env: NodeJS.ProcessEnv
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'home-renderer-cli-'))
  env = { ...process.env, HOME: join(root, 'home'), HOME_RENDERER_CONFIG_DIR: join(root, '설정 폴더'), HOME_RENDERER_MCP_PORT: String(PORT) }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const run = (...args: string[]) => exec(process.execPath, [main, ...args], { env })
const token = () => JSON.parse(readFileSync(join(env.HOME_RENDERER_CONFIG_DIR!, 'agent-headers.json'), 'utf8')).Authorization as string

async function serve() {
  const child = spawn(process.execPath, [main], { env })
  let output = ''
  child.stdout.on('data', (d) => { output += d })
  child.stderr.on('data', (d) => { output += d })
  const ended = new Promise<number | null>((r) => child.once('exit', r))
  await Promise.race([ended, (async () => { while (!output.includes('짝짓기 코드')) await new Promise((r) => setTimeout(r, 20)) })()])
  return { child, ended, output: () => output, stop: () => { child.kill('SIGINT'); return ended } }
}

it('켜면 주소와 코드, 등록 방법이 나오고 토큰은 나오지 않는다. Ctrl+C로 깨끗이 끝난다', SPAWNS, async () => {
  const program = await serve()
  try {
    const url = `http://127.0.0.1:${PORT}/mcp`
    expect(program.output()).toContain(url)
    expect(program.output()).toMatch(/짝짓기 코드: [A-Z0-9]{4}-[A-Z0-9]{4}/)
    expect(program.output()).not.toContain(token().slice('Bearer '.length))
    // 안내한 명령을 셸이 어떻게 읽는지 본다. claude 대신 받은 인자를 그대로 찍는다.
    const command = program.output().split('\n').find((l) => l.startsWith('claude '))!
    const args = (await exec('sh', ['-c', command.replace(/^claude /, `printf '%s\\n' `)])).stdout.split('\n')
    expect(args.slice(0, 5)).toEqual(['mcp', 'add-json', '--scope', 'user', 'home-renderer'])
    const config = JSON.parse(args[5]!)
    expect(config).toMatchObject({ type: 'http', url })
    const helper = JSON.parse(/http_headers_helper = (".*")/.exec(program.output())![1]!)
    for (const line of [config.headersHelper, helper]) {
      const headers = JSON.parse((await exec('sh', ['-c', line])).stdout)
      expect(headers).toEqual({ Authorization: token() })
      expect((await fetch(url, { headers })).status).toBe(405)
    }
    // 켜 둔 채로 다른 터미널에서 토큰을 새로 만든다.
    const old = token()
    expect((await run('new-token')).stdout).not.toContain(token().slice(7))
    expect(token()).not.toBe(old)
    expect((await fetch(url, { headers: { Authorization: old } })).status).toBe(401)
    expect((await fetch(url, { headers: { Authorization: token() } })).status).toBe(405)
    await expect(run()).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/이미 켜져 있거나/) })
  } finally {
    expect(await program.stop()).toBe(0)
  }
})

it('다시 켜도 토큰이 그대로고, 남이 읽을 수 있던 파일은 막으며, 망가진 토큰은 새로 만든다', SPAWNS, async () => {
  const dir = env.HOME_RENDERER_CONFIG_DIR!
  const file = join(dir, 'agent-headers.json')
  await run('new-token')
  const first = token()
  chmodSync(file, 0o644)
  chmodSync(dir, 0o755)
  await (await serve()).stop()
  expect(token()).toBe(first)
  expect([statSync(file).mode & 0o777, statSync(dir).mode & 0o777]).toEqual([0o600, 0o700])
  for (const broken of ['', '{"Authorization":"Bearer x"}']) {
    writeFileSync(file, broken)
    await (await serve()).stop()
    expect(token()).toMatch(/^Bearer [\w-]{43}$/)
  }
})

it('짝지은 앱을 지우고, 모르는 명령에는 쓰는 법을 알린다', SPAWNS, async () => {
  const apps = join(env.HOME_RENDERER_CONFIG_DIR!, 'apps.json')
  mkdirSync(env.HOME_RENDERER_CONFIG_DIR!)
  writeFileSync(apps, '[]')
  expect((await run('forget-apps')).stdout).toContain('모두 지웠습니다')
  expect(() => statSync(apps)).toThrow()
  await run('forget-apps')
  await expect(run('new-tokn')).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('pnpm mcp new-token') })
})

it('따옴표가 든 폴더도 명령에 바르게 적는다', SPAWNS, async () => {
  const file = join(root, `it's "a" $HOME \\ b.json`)
  writeFileSync(file, '{"a":"b"}')
  const line = claudeCommand(1, file).replace(/^claude /, `printf '%s\\n' `)
  const config = JSON.parse((await exec('sh', ['-c', line])).stdout.split('\n')[5]!)
  const helper = JSON.parse(/helper = (".*")/.exec(codexConfig(1, file))![1]!)
  for (const command of [config.headersHelper, helper]) expect((await exec('sh', ['-c', command])).stdout).toBe('{"a":"b"}')
})

it('정하지 않으면 사용자의 설정 폴더를 쓴다', () => {
  expect(configDir({})).toMatch(/\/\.config\/home-renderer$/)
  expect(configDir({ HOME_RENDERER_CONFIG_DIR: '' })).toBe(configDir({}))
})
