import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readEnvFile } from '../../src/ops/env-file.ts'
import { HAS_OPENSSL, startFakeMonitor, type FakeMonitor } from './fake-monitor.ts'
import { runOps, startMain, writeEnvFile, type RunningServer } from './remote.ts'

const REPO = join(import.meta.dirname, '..', '..', '..', '..')

let dir = ''
let server: RunningServer | null = null
let monitor: FakeMonitor | null = null
afterEach(async () => {
  await server?.stop()
  server = null
  await monitor?.close()
  monitor = null
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** 저장소에 있으면 안 되는 모양. 문서의 예시는 <...> 자리 표시를 쓴다. */
const SECRET_PATTERNS: [string, RegExp][] = [
  ['개인 열쇠', /-----BEGIN (RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
  ['AWS 열쇠', /\bAKIA[0-9A-Z]{16}\b/],
  ['Google 비밀', /GOOGLE_CLIENT_SECRET\s*=\s*['"]?(?!<)[A-Za-z0-9_-]{10,}/],
  ['백업·이미지 열쇠', /HOME_RENDERER_(BACKUP|IMAGE)_KEY\s*=\s*['"]?(?!<)[A-Za-z0-9_-]{40,}/],
  ['Cloudflare 터널 토큰', /TUNNEL_TOKEN\s*=\s*['"]?(?!<)[A-Za-z0-9_-]{40,}/],
  // 바깥 감시 주소는 아는 사람 누구나 신호를 보낼 수 있다(M3-17h).
  ['바깥 감시 주소', /HOME_RENDERER_HEARTBEAT_URL\s*=\s*['"]?https?:\/\/(?!<)/],
  ['Healthchecks 주소', /hc-ping\.com\/(?!<)[A-Za-z0-9_-]{8,}/],
  // Claude API 키(M4-3). 서버 환경 파일에만 둔다. 실제 키는 접두어 뒤가 90자 남짓이라 시험의 짧은 가짜 키와 가른다.
  ['Anthropic 키', /sk-ant-(?!<)[A-Za-z0-9_-]{80,}/],
  ['Anthropic 키 설정', /ANTHROPIC_API_KEY\s*=\s*['"]?(?!<)[A-Za-z0-9_-]{20,}/],
]

describe('비밀값(M3-17 기준 5)', () => {
  it('저장소(올릴 파일)에 비밀값과 환경 파일이 없다', () => {
    const listed = spawnSync('git', ['-C', REPO, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
    if (listed.status !== 0) return // 저장소 밖(release 폴더)에서 돌면 볼 것이 없다.
    const files = listed.stdout.split('\0').filter(Boolean)
    expect(files.length).toBeGreaterThan(100)
    expect(files.filter((f) => /(^|\/)\.env(\.|$)|\.env$/.test(f))).toEqual([])
    expect(files.some((f) => f.startsWith('samples/'))).toBe(false)
    const found: string[] = []
    for (const file of files) {
      if (!/\.(ts|tsx|js|json|md|yaml|yml|txt|env|conf|service|timer|sh)$/.test(file)) continue
      let text: string
      try {
        text = readFileSync(join(REPO, file), 'utf8')
      } catch {
        continue
      }
      for (const [name, pattern] of SECRET_PATTERNS) if (pattern.test(text) && !file.endsWith('secrets.test.ts')) found.push(`${file}: ${name}`)
    }
    expect(found).toEqual([])
  })

  it('환경 파일은 소유자만 읽을 수 있어야 한다', () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-secrets-'))
    const path = join(dir, 'x.env')
    writeEnvFile(path, { A: '1' })
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readEnvFile(path)).toEqual({ A: '1' })
    chmodSync(path, 0o640)
    expect(() => readEnvFile(path)).toThrow(/chmod 600/)
    chmodSync(path, 0o604)
    expect(() => readEnvFile(path)).toThrow(/다른 사용자/)
  })

  it('운영 설정으로 띄운 서버와 운영 명령의 출력(실행 기록)에 비밀값이 나오지 않는다', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-secrets-'))
    const secrets = {
      GOOGLE_CLIENT_SECRET: `gcs-${randomBytes(12).toString('hex')}`,
      HOME_RENDERER_IMAGE_KEY: randomBytes(32).toString('base64url'),
      HOME_RENDERER_BACKUP_KEY: randomBytes(32).toString('base64url'),
      ANTHROPIC_API_KEY: `sk-ant-api03-${randomBytes(70).toString('base64url')}`,
    }
    const extra = { HEARTBEAT_TOKEN: randomBytes(16).toString('hex'), HEARTBEAT_ANSWER: `answer-${randomBytes(12).toString('hex')}` }
    const envFile = join(dir, 'prod.env')
    writeEnvFile(envFile, {
      HOME_RENDERER_ENV: 'production', HOME_RENDERER_HOST: '127.0.0.1', HOME_RENDERER_PORT: '0',
      HOME_RENDERER_PUBLIC_ORIGIN: 'https://home.example', HOME_RENDERER_TRUST_PROXY: '1',
      HOME_RENDERER_DB: join(dir, 'data', 'db.sqlite'), HOME_RENDERER_IMAGE_DIR: join(dir, 'data', 'images'),
      HOME_RENDERER_BACKUP_TARGET: join(dir, 'backups'),
      GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
      HOME_RENDERER_AI_USERS: '1234567890',
      ...secrets,
    })
    server = await startMain(envFile)
    const listening = JSON.parse(server.output.find((l) => l.includes('"server.listening"'))!) as { port: number }
    const base = `http://127.0.0.1:${listening.port}`
    expect((await fetch(`${base}/api/health`)).status).toBe(200)
    // 앞단을 거친 HTTPS 요청처럼 로그인을 시작하고(Google로 보내는 주소만 만든다), 틀린 요청도 보낸다.
    const login = await fetch(`${base}/auth/login`, { redirect: 'manual', headers: { 'x-forwarded-proto': 'https' } })
    expect(login.status).toBe(303)
    expect(login.headers.get('location')).not.toContain(secrets.GOOGLE_CLIENT_SECRET)
    await fetch(`${base}/auth/callback?code=x&state=y`, { redirect: 'manual', headers: { 'x-forwarded-proto': 'https' } })
    await fetch(`${base}/api/spaces`, { method: 'POST', headers: { 'x-forwarded-proto': 'https', origin: 'https://evil.example' } })
    // AI 경로(M4-3): 키가 있어도 시작할 때 바깥에 요청하지 않고, 로그인하지 않은 요청은 키 없이 거절한다.
    expect((await fetch(`${base}/api/ai/usage`, { headers: { 'x-forwarded-proto': 'https' } })).status).toBe(401)
    expect(server.output.find((l) => l.includes('"server.listening"'))).toContain('"ai":"on"')
    const backup = await runOps(['backup', '--env-file', envFile])
    expect(backup.code, backup.stderr).toBe(0)
    const checked = await runOps(['check-env', '--env-file', envFile])
    expect(checked.code, checked.stderr).toBe(0)
    expect(checked.stdout).toContain('HOME_RENDERER_BACKUP_KEY')
    expect(checked.stdout).toContain('AI 켜짐')
    const alerts = await runOps(['alerts', '--env-file', envFile])
    expect(alerts.stdout).toContain('알림 없음')
    // 바깥 감시 신호(M3-17h). 주소는 이 기기 안의 가짜 감시이고, 주소와 응답 본문은 출력에 나오지 않아야 한다.
    let heartbeat = { code: 0 as number | null, stdout: '', stderr: '' }
    if (HAS_OPENSSL) {
      monitor = await startFakeMonitor()
      monitor.respond = { status: 200, body: extra.HEARTBEAT_ANSWER, delayMs: 0 }
      const heartbeatEnv = join(dir, 'heartbeat.env')
      writeEnvFile(heartbeatEnv, {
        ...readEnvFile(envFile), HOME_RENDERER_PORT: String(listening.port),
        HOME_RENDERER_HEARTBEAT_URL: `${monitor.origin}/${extra.HEARTBEAT_TOKEN}`,
      })
      heartbeat = await runOps(['heartbeat', '--env-file', heartbeatEnv], { env: { NODE_EXTRA_CA_CERTS: monitor.caFile } })
      expect(heartbeat.code, heartbeat.stderr).toBe(0)
      expect(monitor.requests).toEqual([{ method: 'GET', path: `/${extra.HEARTBEAT_TOKEN}`, body: '' }])
      const checkedHeartbeat = await runOps(['check-env', '--env-file', heartbeatEnv])
      expect(checkedHeartbeat.stdout).toContain('바깥 감시 설정됨')
      heartbeat.stdout += checkedHeartbeat.stdout + checkedHeartbeat.stderr
    }
    // 열쇠가 틀리면 값 없이 거절한다.
    const badEnv = join(dir, 'bad.env')
    writeEnvFile(badEnv, { ...readEnvFile(envFile), HOME_RENDERER_BACKUP_KEY: `${secrets.HOME_RENDERER_BACKUP_KEY.slice(0, 20)}` })
    const bad = await runOps(['backup', '--env-file', badEnv])
    expect(bad.code).toBe(1)
    const running = server
    expect(await running.stop()).toBe(0)
    server = null

    // 서버 기록(systemd라면 journal에 남는 것)과 운영 명령의 출력 모두
    const log = [
      ...running.output, backup.stdout, backup.stderr, checked.stdout, checked.stderr, alerts.stdout, bad.stdout, bad.stderr,
      heartbeat.stdout, heartbeat.stderr,
    ].join('\n')
    expect(log).toContain('server.listening')
    for (const value of [...Object.values(secrets), ...Object.values(extra)]) {
      expect(log).not.toContain(value)
      expect(log).not.toContain(value.slice(0, 20))
    }
  }, 30_000)
})
