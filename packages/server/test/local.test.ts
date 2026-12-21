import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadAiConfig } from '../src/ai/config.ts'
import { loadConfig } from '../src/config.ts'
import { loadImageConfig } from '../src/images/config.ts'
import {
  describeAi, LOCAL_DEFAULT_PORT, localPaths, LocalUsageError, parseLocalArgs, planLocal, type LocalOptions, type LocalPaths,
} from '../scripts/local-plan.ts'
import { freePorts, RemoteBrowser, SERVER_ROOT, writeEnvFile } from './ops/remote.ts'

const KEY = `sk-ant-api03-${'Q'.repeat(30)}local-test-key`
const HOME = '/Users/someone'
const options = (over: Partial<LocalOptions> = {}): LocalOptions => ({ command: 'start', fakeAi: false, lan: false, port: LOCAL_DEFAULT_PORT, ...over })
const paths: LocalPaths = localPaths({}, HOME, { fakeAi: false })
const plan = (over: Partial<Parameters<typeof planLocal>[0]> = {}) => planLocal({
  options: options(), paths, env: {}, envFile: null, imageKey: 'k'.repeat(43), ...over,
})

describe('로컬 실사용 실행: 인자', () => {
  it('기본은 시작, 포트 5370이다', () => {
    expect(parseLocalArgs([])).toEqual(options())
  })

  it('pnpm이 넘기는 --와 옵션을 읽는다', () => {
    expect(parseLocalArgs(['--', '--fake-ai', '--port', '5400'])).toEqual(options({ fakeAi: true, port: 5400 }))
    expect(parseLocalArgs(['reset', '--fake-ai']).command).toBe('reset')
    expect(parseLocalArgs(['--port=6000']).port).toBe(6000)
  })

  it('모르는 인자와 잘못된 포트, 시작이 아닌 --lan을 거절한다', () => {
    expect(() => parseLocalArgs(['--host=0.0.0.0'])).toThrow(LocalUsageError)
    expect(() => parseLocalArgs(['--port', '80'])).toThrow(LocalUsageError)
    expect(() => parseLocalArgs(['--port', '65535'])).toThrow(LocalUsageError)
    expect(() => parseLocalArgs(['backup', '--lan'])).toThrow(LocalUsageError)
  })
})

describe('로컬 실사용 실행: 데이터 폴더와 환경 파일 자리', () => {
  it('저장소 밖 고정 폴더(~/Library/Application Support)와 ~/.secrets를 쓴다', () => {
    expect(paths).toEqual({
      dataDir: '/Users/someone/Library/Application Support/home-renderer-local',
      backupsDir: '/Users/someone/Library/Application Support/home-renderer-local-backups',
      envFile: '/Users/someone/.secrets/home-renderer/local.env',
    })
  })

  it('가짜 AI는 실제 데이터와 다른 폴더를 쓴다', () => {
    expect(localPaths({}, HOME, { fakeAi: true }).dataDir).toBe('/Users/someone/Library/Application Support/home-renderer-local-fake-ai')
  })

  it('바꾸는 경로는 절대 경로만 받는다', () => {
    expect(localPaths({ HOME_RENDERER_LOCAL_DIR: '/x/data', HOME_RENDERER_LOCAL_ENV: '/x/a.env' }, HOME, { fakeAi: false }))
      .toEqual({ dataDir: '/x/data', backupsDir: '/x/data-backups', envFile: '/x/a.env' })
    expect(() => localPaths({ HOME_RENDERER_LOCAL_DIR: 'data' }, HOME, { fakeAi: false })).toThrow(LocalUsageError)
    expect(() => localPaths({ HOME_RENDERER_LOCAL_ENV: 'a.env' }, HOME, { fakeAi: false })).toThrow(LocalUsageError)
  })
})

describe('로컬 실사용 실행: 서버와 앱 설정', () => {
  it('서버는 개발 설정의 가짜 로그인으로 루프백에서만 듣고, 데이터는 데이터 폴더에 둔다', () => {
    const p = plan()
    expect(p.serverEnv).toMatchObject({
      HOME_RENDERER_ENV: 'development', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_HOST: '127.0.0.1', HOME_RENDERER_PORT: '5371',
      HOME_RENDERER_PUBLIC_ORIGIN: 'http://localhost:5370', HOME_RENDERER_APP_ORIGIN: 'http://localhost:5370',
      HOME_RENDERER_DB: `${paths.dataDir}/db.sqlite`, HOME_RENDERER_IMAGE_DIR: `${paths.dataDir}/images`,
    })
    expect(p.appEnv).toMatchObject({ PORT: '5370', HOME_RENDERER_SERVER: 'http://127.0.0.1:5371' })
    expect(p.appOrigin).toBe('http://localhost:5370')
    // 서버가 실제로 받아들이는 설정인지
    const config = loadConfig(p.serverEnv)
    expect(config.login.provider).toBe('fake')
    expect(config.host).toBe('127.0.0.1')
    expect(config.dbPath).toBe(`${paths.dataDir}/db.sqlite`)
    expect(loadImageConfig(p.serverEnv, config.env).dir).toBe(`${paths.dataDir}/images`)
  })

  it('환경 파일이 없으면 AI는 꺼진 채 나머지 설정은 같다', () => {
    const p = plan()
    expect(p.ai.mode).toBe('off')
    expect(p.serverEnv.ANTHROPIC_API_KEY).toBeUndefined()
    expect(loadAiConfig(p.serverEnv).apiKey).toBeNull()
    expect(describeAi(p, { path: paths.envFile, found: false })).toContain('환경 파일 없음')
  })

  it('환경 파일의 키와 AI 설정은 서버에만 넘기고, 사용자 목록이 없으면 가짜 로그인의 기본 sub를 쓴다', () => {
    const p = plan({ envFile: { ANTHROPIC_API_KEY: KEY, HOME_RENDERER_AI_MONTHLY_USD: '3', HOME_RENDERER_AI_MODEL_PHOTO: 'claude-sonnet-5-5' } })
    expect(p.ai).toEqual({ mode: 'on', users: ['dev-user'] })
    expect(p.serverEnv.ANTHROPIC_API_KEY).toBe(KEY)
    expect(JSON.stringify(p.appEnv)).not.toContain(KEY)
    const ai = loadAiConfig(p.serverEnv)
    expect(ai.apiKey).toBe(KEY)
    expect(ai.users).toEqual(['dev-user'])
    expect(ai.monthlyMicroUsd).toBe(3_000_000)
    expect(describeAi(p, { path: paths.envFile, found: true })).not.toContain(KEY)
    expect(plan({ envFile: { ANTHROPIC_API_KEY: KEY, HOME_RENDERER_AI_USERS: 'me, friend' } }).ai.users).toEqual(['me', 'friend'])
  })

  it('환경 파일의 다른 이름은 받지 않고 이름만 알린다(듣는 주소, 로그인 방식, 데이터 자리를 바꾸지 못한다)', () => {
    const p = plan({ envFile: { HOME_RENDERER_HOST: '0.0.0.0', HOME_RENDERER_LOGIN: 'google', HOME_RENDERER_DB: '/tmp/x', ANTHROPIC_BASE_URL: 'http://evil', HOME_RENDERER_FAKE_LOGIN_REMOTE: '1' } })
    expect(p.ignoredKeys).toEqual(['ANTHROPIC_BASE_URL', 'HOME_RENDERER_DB', 'HOME_RENDERER_FAKE_LOGIN_REMOTE', 'HOME_RENDERER_HOST', 'HOME_RENDERER_LOGIN'])
    expect(p.serverEnv).toMatchObject({ HOME_RENDERER_HOST: '127.0.0.1', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_DB: `${paths.dataDir}/db.sqlite` })
    expect(p.serverEnv.ANTHROPIC_BASE_URL).toBeUndefined()
    expect(p.serverEnv.HOME_RENDERER_FAKE_LOGIN_REMOTE).toBeUndefined()
  })

  it('셸의 ANTHROPIC_*, HOME_RENDERER_*, GOOGLE_CLIENT_* 값은 물려주지 않는다', () => {
    const env = { PATH: '/bin', ANTHROPIC_API_KEY: 'shell-key', ANTHROPIC_BASE_URL: 'http://x', HOME_RENDERER_HOST: '0.0.0.0', HOME_RENDERER_AI_FAKE: '1', GOOGLE_CLIENT_SECRET: 's' }
    const p = plan({ env })
    expect(p.ai.mode).toBe('off')
    for (const e of [p.serverEnv, p.appEnv]) {
      expect(e.PATH).toBe('/bin')
      expect(e.ANTHROPIC_API_KEY).toBeUndefined()
      expect(e.ANTHROPIC_BASE_URL).toBeUndefined()
      expect(e.GOOGLE_CLIENT_SECRET).toBeUndefined()
      expect(e.HOME_RENDERER_AI_FAKE).toBeUndefined()
    }
    expect(p.serverEnv.HOME_RENDERER_HOST).toBe('127.0.0.1')
  })

  it('가짜 AI는 키를 넘기지 않고 가짜 전송을 켠다', () => {
    const p = plan({ options: options({ fakeAi: true }), envFile: { ANTHROPIC_API_KEY: KEY } })
    expect(p.ai.mode).toBe('fake')
    expect(p.serverEnv.HOME_RENDERER_AI_FAKE).toBe('1')
    expect(JSON.stringify(p.serverEnv)).not.toContain(KEY)
  })

  it('환경 파일의 HOME_RENDERER_AI_AUTH=sign-in은 로그인 자격으로 켜고, 셸의 ANTHROPIC_* 값은 여전히 넘기지 않는다', () => {
    const p = plan({ env: { PATH: '/bin', ANTHROPIC_BASE_URL: 'http://x', ANTHROPIC_API_KEY: 'shell-key' }, envFile: { HOME_RENDERER_AI_AUTH: 'sign-in' } })
    expect(p.ai.mode).toBe('sign-in')
    expect(p.serverEnv.HOME_RENDERER_AI_AUTH).toBe('sign-in')
    expect(p.serverEnv.ANTHROPIC_API_KEY).toBeUndefined()
    expect(p.serverEnv.ANTHROPIC_BASE_URL).toBeUndefined()
    expect(describeAi(p, { path: paths.envFile, found: true })).toContain('ant auth login')
    // 서버가 같은 값을 로그인 자격으로 읽는다(로컬 실행은 macOS 전용).
    expect(loadAiConfig(p.serverEnv, undefined, 'darwin')).toMatchObject({ auth: 'sign-in', apiKey: null, users: ['dev-user'] })
    // 가짜 AI에는 로그인 자격 설정도 넘기지 않는다.
    const fake = plan({ options: options({ fakeAi: true }), envFile: { HOME_RENDERER_AI_AUTH: 'sign-in' } })
    expect(fake.serverEnv.HOME_RENDERER_AI_AUTH).toBeUndefined()
  })

  it('--lan은 앱 주소만 이 컴퓨터의 주소로 바꾸고 서버는 루프백 그대로다', () => {
    const p = plan({ options: options({ lan: true }), lanAddress: '192.168.0.10' })
    expect(p.appOrigin).toBe('http://192.168.0.10:5370')
    expect(p.serverEnv).toMatchObject({ HOME_RENDERER_HOST: '127.0.0.1', HOME_RENDERER_PUBLIC_ORIGIN: 'http://192.168.0.10:5370' })
    expect(loadConfig(p.serverEnv).login.provider).toBe('fake')
    expect(() => plan({ options: options({ lan: true }), lanAddress: null })).toThrow(LocalUsageError)
  })
})

describe('로컬 실사용 실행: 실제로 띄우기', () => {
  let dir = ''
  const running: ChildProcess[] = []
  afterEach(async () => {
    // 실패한 시험이 띄운 것을 남기지 않는다. 실행기가 SIGINT를 받으면 서버와 앱을 끝낸다.
    for (const child of running.splice(0)) {
      if (child.exitCode !== null || child.signalCode !== null) continue
      child.kill('SIGINT')
      await new Promise((r) => child.once('exit', r))
    }
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  const LOCAL = join(SERVER_ROOT, 'scripts', 'local.ts')
  const launch = (args: string[], env: Record<string, string>) => {
    const child = spawn(process.execPath, [LOCAL, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    })
    running.push(child)
    let out = ''
    child.stdout.on('data', (c: Buffer) => { out += c.toString() })
    child.stderr.on('data', (c: Buffer) => { out += c.toString() })
    // 'exit'는 파이프를 다 읽기 전에 올 수 있다. 부하 때 출력이 빈 채로 단언했다. 'close'는 출력까지 다 받은 뒤다.
    const exited = new Promise<number | null>((r) => child.once('close', (code) => r(code)))
    return { child, exited, output: () => out }
  }

  it('서버 포트(앱 포트+1)를 다른 프로그램이 쓰면 띄우지 않고 알린다', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-local-'))
    const port = await freePorts(2)
    // 건강 확인에 200으로 답하는 남의 서버. 이것을 내 서버로 알면 안 된다.
    const other = createServer((_req, res) => res.end('{"ok":true}'))
    await new Promise<void>((r) => other.listen(port + 1, '127.0.0.1', r))
    try {
      const run = launch(['--port', String(port)], { HOME_RENDERER_LOCAL_DIR: join(dir, 'data'), HOME_RENDERER_LOCAL_ENV: join(dir, 'none.env') })
      expect(await run.exited).toBe(1)
      expect(run.output()).toContain(`포트 ${port + 1}`)
      expect(run.output()).not.toContain('브라우저로 여세요')
      expect(existsSync(join(dir, 'data', 'local.lock'))).toBe(false)
    } finally {
      await new Promise((r) => other.close(r))
    }
  })

  it('다른 사용자가 읽을 수 있는 환경 파일은 거절한다', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-local-'))
    const envFile = join(dir, 'local.env')
    writeEnvFile(envFile, { ANTHROPIC_API_KEY: KEY })
    chmodSync(envFile, 0o644)
    const run = launch([], { HOME_RENDERER_LOCAL_DIR: join(dir, 'data'), HOME_RENDERER_LOCAL_ENV: envFile })
    expect(await run.exited).toBe(1)
    expect(run.output()).toContain('chmod 600')
    expect(run.output()).not.toContain(KEY)
    expect(existsSync(join(dir, 'data', 'local.lock'))).toBe(false)
  })

  it('서버와 앱을 띄우고, 키는 출력과 기록에 없고, 서버는 루프백에만 묶이고, 끝내면 둘 다 멈춘다', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-local-'))
    const envFile = join(dir, 'local.env')
    writeEnvFile(envFile, { ANTHROPIC_API_KEY: KEY })
    const port = await freePorts(2)
    const data = join(dir, 'data')
    const run = launch(['--port', String(port)], { HOME_RENDERER_LOCAL_DIR: data, HOME_RENDERER_LOCAL_ENV: envFile, ANTHROPIC_API_KEY: 'shell-key-ignored' })
    const until = Date.now() + 90_000
    while (!run.output().includes('브라우저로 여세요') && run.child.exitCode === null && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
    expect(run.output()).toContain(`브라우저로 여세요: http://localhost:${port}`)
    expect(run.output()).toContain('AI: 켜짐')

    // 앱 주소의 /api, /auth를 서버로 넘기고, 가짜 로그인한 기본 사람은 AI를 쓸 수 있다(실제 호출은 하지 않는다).
    const app = `http://localhost:${port}`
    const browser = new RemoteBrowser(app, app)
    await browser.login('dev-user')
    const usage = await browser.get('/api/ai/usage')
    expect(usage.status).toBe(200)
    expect(usage.data.status).toBe('ok')
    // 서버는 루프백에만 묶인다(server.listening 기록의 host).
    const serverLog = readFileSync(join(data, 'logs', 'server.log'), 'utf8')
    expect(serverLog).toContain('"host":"127.0.0.1"')
    expect(serverLog).toContain('"login":"fake"')

    expect(statSync(data).mode & 0o777).toBe(0o700)
    expect(statSync(join(data, 'image.key')).mode & 0o777).toBe(0o600)
    expect(existsSync(join(data, 'local.lock'))).toBe(true)
    expect((await fetch(`${app}/`)).status).toBe(200)

    run.child.kill('SIGINT')
    expect(await run.exited).toBe(0)
    expect(existsSync(join(data, 'local.lock'))).toBe(false)
    await expect(fetch(`http://127.0.0.1:${port + 1}/api/health`)).rejects.toThrow()
    await expect(fetch(`${app}/`)).rejects.toThrow()
    expect(existsSync(join(data, 'db.sqlite'))).toBe(true)
    expect(existsSync(join(SERVER_ROOT, '..', 'app', 'node_modules', '.cache', `local-dist-${port}`))).toBe(false)
    expect(existsSync(join(SERVER_ROOT, '..', 'app', 'node_modules', `.vite-${port}`))).toBe(false)

    for (const file of readdirSync(join(data, 'logs'))) {
      const text = readFileSync(join(data, 'logs', file), 'utf8')
      expect(text).not.toContain(KEY)
      expect(text).not.toContain('shell-key-ignored')
    }
    expect(run.output()).not.toContain(KEY)
    expect(run.output()).not.toContain(readFileSync(join(data, 'image.key'), 'utf8').trim())

    // 멈춘 뒤 백업과 초기화
    const backup = launch(['backup'], { HOME_RENDERER_LOCAL_DIR: data })
    expect(await backup.exited).toBe(0)
    const reset = launch(['reset'], { HOME_RENDERER_LOCAL_DIR: data })
    expect(await reset.exited).toBe(0)
    expect(existsSync(data)).toBe(false)
    const kept = readdirSync(`${data}-backups`).sort()
    expect(kept).toHaveLength(2)
    expect(kept[0]).toMatch(/^backup-/)
    for (const name of kept) expect(existsSync(join(`${data}-backups`, name, 'db.sqlite'))).toBe(true)
  }, 120_000)
})
