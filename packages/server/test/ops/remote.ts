import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Browser, type Harness } from '../helpers.ts'

/** 이 저장소의 서버 실행 파일과 운영 명령 */
export const SERVER_ROOT = join(import.meta.dirname, '..', '..')
export const MAIN = join(SERVER_ROOT, 'src', 'main.ts')
export const OPS = join(SERVER_ROOT, 'scripts', 'ops.ts')

/**
 * 고르는 범위. 운영체제가 나가는 연결에 내주는 임시 포트(macOS 49152~65535, 리눅스 32768~60999) 밖이다.
 * 임시 포트를 고르면 확인한 뒤 서버가 듣기 전이나 다시 띄우는 사이에 다른 시험의 HTTP 연결이 그 포트를 가져갈 수 있다.
 */
const PORT_MIN = 20_000
const PORT_MAX = 32_000

/** 이 주소에 묶을 수 있는지. 그 주소 종류(IPv6 등)가 이 컴퓨터에 없으면 아무도 쓸 수 없으니 비었다고 본다. */
const canBind = (port: number, host: string) => new Promise<boolean>((resolve) => {
  const probe = createServer()
  probe.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT'))
  probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve(true)))
})

/**
 * 지금 비어 있는 연속 포트 count개의 첫 번호를 받는다. 다른 작업 폴더의 시험이 같은 때 돌 수 있어 고정 포트를 쓰면 서로의 서버에 막힌다.
 * 루프백과 모든 주소를 IPv4·IPv6로 다 본다. 묶는 쪽이 SO_REUSEADDR을 쓰면 127.0.0.1만 보아서는 0.0.0.0이나 ::1에서 듣는 프로그램을 놓친다.
 */
export async function freePorts(count: number): Promise<number> {
  for (;;) {
    const first = PORT_MIN + Math.floor(Math.random() * (PORT_MAX - PORT_MIN - count))
    let free = true
    for (let port = first; free && port < first + count; port++) {
      for (const host of ['127.0.0.1', '::1', '0.0.0.0', '::']) {
        if (!await canBind(port, host)) {
          free = false
          break
        }
      }
    }
    if (free) return first
  }
}

/** 지금 비어 있는 포트 하나 */
export const freePort = () => freePorts(1)

/** 환경 파일을 0600으로 쓴다. */
export function writeEnvFile(path: string, env: Record<string, string>) {
  writeFileSync(path, `${Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 })
  chmodSync(path, 0o600)
}

/**
 * 다른 프로세스로 띄운 실제 서버(main.ts)에 붙는 브라우저. 가짜 로그인 화면의 양식을 HTTP로 채워 로그인한다.
 */
export class RemoteBrowser extends Browser {
  constructor(base: string, origin: string | null) {
    super({ base } as Harness, origin)
  }

  override async login(user: string | { sub: string; name?: string | null; email?: string | null }) {
    const u = typeof user === 'string' ? { sub: user, name: user, email: `${user}@example.com` } : user
    const start = await this.get('/auth/login')
    if (start.status !== 303 || !start.location) throw new Error(`로그인 시작 실패 ${start.status}`)
    const page = new URL(start.location)
    const form = new URLSearchParams(page.searchParams)
    form.set('sub', u.sub)
    form.set('name', u.name ?? '')
    form.set('email', u.email ?? '')
    const approved = await this.request('POST', '/auth/fake/authorize', { body: form.toString() })
    if (approved.status !== 303 || !approved.location) throw new Error(`가짜 승인 실패 ${approved.status}`)
    const callback = new URL(approved.location)
    const done = await this.get(`${callback.pathname}${callback.search}`)
    if (done.status !== 303) throw new Error(`로그인 실패 ${done.status} ${done.text}`)
    return done
  }
}

export interface RunningServer {
  child: ChildProcess
  output: string[]
  stop(): Promise<number | null>
}

/** main.ts를 환경 파일로 띄우고 'server.listening'을 기다린다. 출력(서버 기록)은 output에 모은다. */
export function startMain(envFile: string, options: { cwd?: string; main?: string } = {}): Promise<RunningServer> {
  const child = spawn(process.execPath, [`--env-file=${envFile}`, options.main ?? MAIN], {
    cwd: options.cwd ?? SERVER_ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
  })
  const output: string[] = []
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  createInterface({ input: child.stderr! }).on('line', (line) => output.push(line))
  return new Promise((resolve, reject) => {
    createInterface({ input: child.stdout! }).on('line', (line) => {
      output.push(line)
      if (line.includes('"server.listening"')) {
        resolve({
          child, output,
          async stop() {
            if (child.exitCode === null) child.kill('SIGTERM')
            return exited
          },
        })
      }
    })
    void exited.then((code) => reject(new Error(`서버가 시작하지 못했다(${code}): ${output.join('\n')}`)))
  })
}

/** 운영 명령을 실행한다. */
export function runOps(
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [OPS, ...args], {
      cwd: options.cwd ?? SERVER_ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...options.env },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString() })
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString() })
    // 'exit'는 파이프를 다 읽기 전에 올 수 있으므로 출력까지 다 받은 'close'를 기다린다.
    child.once('close', (code) => resolve({ code, stdout, stderr }))
  })
}
