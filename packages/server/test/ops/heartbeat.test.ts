import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readEnvFile } from '../../src/ops/env-file.ts'
import { failUrlOf, loadHeartbeatUrl, readServerHealth, runHeartbeat } from '../../src/ops/heartbeat.ts'
import { HAS_OPENSSL, startFakeMonitor, type FakeMonitor } from './fake-monitor.ts'
import { runOps, writeEnvFile } from './remote.ts'

let dir = ''
let monitor: FakeMonitor | null = null
let local: Server | null = null
afterEach(async () => {
  await monitor?.close()
  monitor = null
  if (local) await new Promise<void>((resolve) => local!.close(() => resolve()))
  local = null
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

/** 부른 것을 적어 두는 가짜 fetch. 시험이 바깥으로 아무것도 보내지 않게 한다. */
function recordingFetch(answer: (url: string, init: RequestInit) => Promise<Response> | Response) {
  const calls: { url: string; init: RequestInit }[] = []
  const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, init })
    return answer(url, init)
  }) as typeof fetch
  return { calls, fn }
}

const URL_OK = new URL('https://hc.example/ping/abc')

describe('바깥 감시 주소 설정(M3-17h)', () => {
  it('없으면 null이고, https만 받으며 거절할 때 값을 오류에 넣지 않는다', () => {
    expect(loadHeartbeatUrl({})).toBeNull()
    expect(loadHeartbeatUrl({ HOME_RENDERER_HEARTBEAT_URL: '' })).toBeNull()
    expect(String(loadHeartbeatUrl({ HOME_RENDERER_HEARTBEAT_URL: 'https://hc.example/p/x?create=1#h' }))).toBe('https://hc.example/p/x?create=1')
    const secret = randomUUID()
    for (const value of [`http://hc.example/${secret}`, `ftp://hc.example/${secret}`, `hc.example/${secret}`, `https://u:${secret}@hc.example/x`]) {
      let message = ''
      try {
        loadHeartbeatUrl({ HOME_RENDERER_HEARTBEAT_URL: value })
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).toMatch(/HOME_RENDERER_HEARTBEAT_URL/)
      expect(message).not.toContain(secret)
    }
  })

  it('실패 주소는 경로 끝에 /fail을 붙이고 질의 문자열은 둔다', () => {
    expect(String(failUrlOf(new URL('https://hc.example/abc')))).toBe('https://hc.example/abc/fail')
    expect(String(failUrlOf(new URL('https://hc.example/key/slug/?create=1')))).toBe('https://hc.example/key/slug/fail?create=1')
  })
})

describe('서버 건강 확인(M3-17h)', () => {
  async function startLocal(body: () => unknown): Promise<number> {
    local = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body()))
    })
    await new Promise<void>((resolve) => local!.listen(0, '127.0.0.1', resolve))
    return (local.address() as { port: number }).port
  }

  it('이 기기 안의 자세한 상태에서 알림 코드를 받는다', async () => {
    const port = await startLocal(() => ({ ok: true, release: 'r1', alerts: ['BACKUP_STALE'] }))
    expect(await readServerHealth({ host: '127.0.0.1', port }, { waitMs: 0 })).toEqual({ up: true, alerts: ['BACKUP_STALE'] })
  })

  it('알림 코드가 없는 답(바깥용)은 살아 있다고 치지 않는다', async () => {
    const port = await startLocal(() => ({ ok: true }))
    expect(await readServerHealth({ host: '127.0.0.1', port }, { waitMs: 0 })).toEqual({ up: false, reason: 'no-detail' })
  })

  it('답하지 않으면 기다린 뒤 죽었다고 본다', async () => {
    const port = await startLocal(() => ({}))
    await new Promise<void>((resolve) => local!.close(() => resolve()))
    local = null
    let clock = 0
    const slept: number[] = []
    const result = await readServerHealth({ host: '127.0.0.1', port }, {
      waitMs: 5000, now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms },
    })
    expect(result).toEqual({ up: false, reason: 'unreachable' })
    // 배포로 잠깐 멈춘 서버를 기다리며 여러 번 다시 묻는다.
    expect(slept).toEqual([2000, 2000, 1000])
  })
})

describe('신호 보내기(M3-17h)', () => {
  it('서버가 살아 있고 알림이 없으면 감시 주소를 본문 없이 부른다', async () => {
    const { calls, fn } = recordingFetch(() => new Response('OK'))
    const result = await runHeartbeat({ url: URL_OK, server: { up: true, alerts: [] }, localAlerts: [], fetch: fn })
    expect(result).toEqual({ problems: [], signal: 'success', delivered: true, failure: null })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://hc.example/ping/abc')
    expect(calls[0]!.init.method).toBe('GET')
    expect(calls[0]!.init.body).toBeUndefined()
    // 다른 곳으로 넘기는 응답을 따르지 않는다.
    expect(calls[0]!.init.redirect).toBe('error')
  })

  it('알림이 있으면 /fail에 알림 코드만 보낸다', async () => {
    const { calls, fn } = recordingFetch(() => new Response('OK'))
    const result = await runHeartbeat({
      url: URL_OK, server: { up: true, alerts: ['FUTURE_CODE'] },
      localAlerts: [{ code: 'BACKUP_FAILED', message: '/var/lib/home-renderer 비밀 경로 오류' }], fetch: fn,
    })
    expect(result).toMatchObject({ problems: ['BACKUP_FAILED', 'FUTURE_CODE'], signal: 'fail', delivered: true })
    expect(calls[0]!.url).toBe('https://hc.example/ping/abc/fail')
    expect(calls[0]!.init.method).toBe('POST')
    expect(calls[0]!.init.body).toBe('BACKUP_FAILED\nFUTURE_CODE\n')
  })

  it('서버의 늦은 코드보다 직접 본 백업·디스크 상태를 따른다', async () => {
    // 서버는 10분마다 확인하므로 방금 성공한 백업에도 BACKUP_NEVER를 들고 있을 수 있다.
    const { calls, fn } = recordingFetch(() => new Response('OK'))
    const result = await runHeartbeat({ url: URL_OK, server: { up: true, alerts: ['BACKUP_NEVER', 'DISK_LOW'] }, localAlerts: [], fetch: fn })
    expect(result.signal).toBe('success')
    expect(calls[0]!.url).toBe('https://hc.example/ping/abc')
  })

  it('서버가 죽었거나 알림을 볼 수 없으면 실패 신호를 보낸다', async () => {
    const { calls, fn } = recordingFetch(() => new Response('OK'))
    expect((await runHeartbeat({ url: URL_OK, server: { up: false, reason: 'unreachable' }, localAlerts: [], fetch: fn })).problems).toEqual(['SERVER_DOWN'])
    expect((await runHeartbeat({ url: URL_OK, server: { up: false, reason: 'no-detail' }, localAlerts: [], fetch: fn })).problems).toEqual(['SERVER_HEALTH_UNREADABLE'])
    expect(calls.map((c) => c.url)).toEqual(['https://hc.example/ping/abc/fail', 'https://hc.example/ping/abc/fail'])
  })

  it('닿지 못하면 이유만 알린다(시간 초과, 네트워크, 응답 코드)', async () => {
    const hang = recordingFetch((_url, init) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
    }))
    const started = Date.now()
    expect(await runHeartbeat({ url: URL_OK, server: { up: true, alerts: [] }, localAlerts: [], fetch: hang.fn, timeoutMs: 50 }))
      .toMatchObject({ delivered: false, failure: 'timeout' })
    expect(Date.now() - started).toBeLessThan(5000)
    const down = recordingFetch(() => Promise.reject(new TypeError('fetch failed: https://hc.example/ping/abc')))
    expect(await runHeartbeat({ url: URL_OK, server: { up: true, alerts: [] }, localAlerts: [], fetch: down.fn }))
      .toMatchObject({ delivered: false, failure: 'network' })
    const notFound = recordingFetch(() => new Response('secret body', { status: 404 }))
    expect(await runHeartbeat({ url: URL_OK, server: { up: true, alerts: [] }, localAlerts: [], fetch: notFound.fn }))
      .toEqual({ problems: [], signal: 'success', delivered: false, failure: 'http-404' })
  })
})

describe.skipIf(!HAS_OPENSSL)('heartbeat 명령(M3-17h, 이 기기 안의 가짜 감시)', () => {
  async function setup(extra: Record<string, string> = {}) {
    dir = mkdtempSync(join(tmpdir(), 'hr-heartbeat-'))
    monitor = await startFakeMonitor()
    const token = randomUUID()
    const envFile = join(dir, 'prod.env')
    writeEnvFile(envFile, {
      HOME_RENDERER_ENV: 'production', HOME_RENDERER_HOST: '127.0.0.1',
      // 아무도 듣지 않는 포트: 서버가 죽어 있는 경우
      HOME_RENDERER_PORT: '1',
      HOME_RENDERER_PUBLIC_ORIGIN: 'https://home.example', HOME_RENDERER_TRUST_PROXY: '1',
      HOME_RENDERER_DB: join(dir, 'data', 'db.sqlite'), HOME_RENDERER_IMAGE_DIR: join(dir, 'data', 'images'),
      HOME_RENDERER_IMAGE_KEY: randomBytes(32).toString('base64url'),
      GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: `gcs-${randomBytes(12).toString('hex')}`,
      HOME_RENDERER_HEARTBEAT_URL: `${monitor.origin}/${token}`,
      ...extra,
    })
    const ca = monitor.caFile
    const run = (args: string[] = []) => runOps(['heartbeat', '--env-file', envFile, '--server-wait', '0', ...args], { env: { NODE_EXTRA_CA_CERTS: ca } })
    return { envFile, token, run }
  }

  it('서버가 떠 있지 않으면 실패 신호를 보내고 종료 코드 1, 주소와 응답 본문은 출력하지 않는다', async () => {
    const { token, run } = await setup()
    const answer = `answer-${randomUUID()}`
    monitor!.respond = { status: 200, body: answer, delayMs: 0 }
    const result = await run()
    expect(result.code, result.stderr).toBe(1)
    expect(monitor!.requests).toHaveLength(1)
    expect(monitor!.requests[0]).toMatchObject({ method: 'POST', path: `/${token}/fail` })
    // 백업 대상이 없는 운영 설정이므로 그것도 함께 알린다.
    expect(monitor!.requests[0]!.body).toBe('BACKUP_UNCONFIGURED\nSERVER_DOWN\n')
    expect(result.stdout).toContain('SERVER_DOWN')
    const output = result.stdout + result.stderr
    expect(output).not.toContain(token)
    expect(output).not.toContain(monitor!.origin)
    expect(output).not.toContain(answer)
  }, 30_000)

  it('감시가 오류로 답하거나 닿지 않으면 종료 코드 4로 알린다(값 없이)', async () => {
    const { token, run } = await setup()
    const answer = `answer-${randomUUID()}`
    monitor!.respond = { status: 500, body: answer, delayMs: 0 }
    const failed = await run()
    expect(failed.code).toBe(4)
    expect(failed.stderr).toContain('http-500')
    await monitor!.close()
    const origin = monitor!.origin
    monitor = null
    const unreachable = await run()
    expect(unreachable.code).toBe(4)
    expect(unreachable.stderr).toContain('network')
    for (const output of [failed.stdout + failed.stderr, unreachable.stdout + unreachable.stderr]) {
      expect(output).not.toContain(token)
      expect(output).not.toContain(origin)
      expect(output).not.toContain(answer)
    }
  }, 30_000)

  it('https가 아닌 주소는 부르지 않고 거절하고, 다른 운영 명령은 그 설정에 막히지 않는다', async () => {
    const { envFile } = await setup()
    const token = randomUUID()
    const httpEnv = join(dir, 'http.env')
    writeEnvFile(httpEnv, { ...readEnvFile(envFile), HOME_RENDERER_HEARTBEAT_URL: `http://127.0.0.1:1/${token}` })
    const result = await runOps(['heartbeat', '--env-file', httpEnv, '--server-wait', '0'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('https')
    expect(result.stdout + result.stderr).not.toContain(token)
    // 알림 확인은 감시 주소를 읽지 않으므로 그대로 돈다(백업 대상이 없어 알림 하나).
    const alerts = await runOps(['alerts', '--env-file', httpEnv])
    expect(alerts.stdout).toContain('BACKUP_UNCONFIGURED')
    const checked = await runOps(['check-env', '--env-file', envFile])
    expect(checked.code, checked.stderr).toBe(0)
    expect(checked.stdout).toContain('바깥 감시 설정됨')
    expect(monitor!.requests).toEqual([])
  }, 30_000)
})
