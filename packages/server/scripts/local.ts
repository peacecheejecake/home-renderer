/**
 * 로컬 실사용 실행(docs/local-use.md). 저장소 최상위에서 `pnpm local`.
 *
 *   pnpm local [start]      앱을 빌드하고 서버와 앱을 함께 띄운다. Ctrl+C로 둘 다 끝낸다
 *   pnpm local backup       (멈춘 상태에서) 데이터 폴더를 사본 폴더에 복사한다
 *   pnpm local reset        (멈춘 상태에서) 데이터 폴더를 사본 폴더로 옮겨 처음 상태로 만든다
 *   옵션: --fake-ai(가짜 AI, 다른 데이터 폴더), --lan(같은 와이파이의 다른 기기에서 열기, 위험), --port N(앱 N, 서버 N+1)
 *
 * 설정 결정은 local-plan.ts에 있다. 비밀값(API 키, 이미지 서명 열쇠)은 화면과 기록에 내지 않는다.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { EnvFileError, readEnvFile } from '../src/ops/env-file.ts'
import { describeAi, localPaths, LocalUsageError, parseLocalArgs, planLocal, type LocalPaths } from './local-plan.ts'

const SERVER_DIR = resolve(import.meta.dirname, '..')
const APP_DIR = resolve(SERVER_DIR, '..', 'app')
const VITE = join(APP_DIR, 'node_modules', 'vite', 'bin', 'vite.js')

const USAGE = `사용법: pnpm local [start|backup|reset|help] [--fake-ai] [--lan] [--port N]
  start   서버와 앱을 띄운다(기본). Ctrl+C로 끝낸다
  backup  멈춘 상태에서 데이터 폴더를 복사해 둔다
  reset   멈춘 상태에서 데이터 폴더를 사본 폴더로 옮겨 처음부터 시작한다
  --fake-ai  바깥으로 요청하지 않는 가짜 AI(실제 데이터와 다른 폴더)
  --lan      같은 와이파이의 휴대폰에서 열 수 있게 한다(위험: docs/local-use.md)
  --port N   앱 포트(기본 5370). 서버는 N+1
자세한 안내: docs/local-use.md`

const fail = (message: string, code = 1): never => {
  console.error(`오류: ${message}`)
  process.exit(code)
}

/** 사본 폴더 이름의 시각. 이 컴퓨터의 현지 시각과 시간대(예: 2026-12-21_14-50-00+0900) */
const stamp = (date = new Date()) => {
  const two = (n: number) => String(n).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const zone = `${offset >= 0 ? '+' : '-'}${two(Math.floor(Math.abs(offset) / 60))}${two(Math.abs(offset) % 60)}`
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}_${two(date.getHours())}-${two(date.getMinutes())}-${two(date.getSeconds())}${zone}`
}

/** 이 주소·포트에 묶을 수 있는지. 이미 다른 프로그램이 쓰면 false */
const canBind = (port: number, host: string) => new Promise<boolean>((resolvePort) => {
  const probe = createServer()
  // 이 컴퓨터에 그 주소 종류(IPv6 등)가 없으면 아무도 쓸 수 없으니 비었다고 본다.
  probe.once('error', (error: NodeJS.ErrnoException) => resolvePort(error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT'))
  probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolvePort(true)))
})

/**
 * 서버와 앱 포트가 비었는지 먼저 본다. 남이 쓰는 포트면 건강 확인이 남의 서버에 닿아 그것을 내 서버로 알게 된다.
 * localhost는 ::1과 127.0.0.1 어느 쪽으로도 풀리므로 둘 다 본다.
 */
async function busyPorts(ports: number[], lan: boolean): Promise<number[]> {
  const busy: number[] = []
  for (const port of ports) {
    for (const host of ['127.0.0.1', '::1', ...(lan ? ['0.0.0.0'] : [])]) {
      if (!await canBind(port, host)) {
        busy.push(port)
        break
      }
    }
  }
  return busy
}

/** 실행 중 표시. 같은 데이터 폴더를 두 실행이 함께 쓰지 않게 하고, 백업·초기화가 실행 중에 돌지 않게 한다. */
const lockPath = (paths: LocalPaths) => join(paths.dataDir, 'local.lock')

function runningPid(paths: LocalPaths): number | null {
  let pid: number
  try {
    pid = Number(readFileSync(lockPath(paths), 'utf8').trim())
  } catch {
    return null
  }
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    process.kill(pid, 0)
    return pid
  } catch {
    return null
  }
}

function backup(paths: LocalPaths, reset: boolean) {
  if (!existsSync(paths.dataDir)) fail(`데이터 폴더가 없다: ${paths.dataDir}`)
  const pid = runningPid(paths)
  if (pid !== null) fail(`실행 중이다(pid ${pid}). 먼저 그 터미널에서 Ctrl+C로 끝낸다`)
  mkdirSync(paths.backupsDir, { recursive: true, mode: 0o700 })
  const name = `${reset ? 'reset' : 'backup'}-${paths.dataDir.endsWith('-fake-ai') ? 'fake-ai-' : ''}${stamp()}`
  const target = join(paths.backupsDir, name)
  if (reset) {
    renameSync(paths.dataDir, target)
    console.log(`초기화했다. 예전 데이터는 여기로 옮겼다(필요 없으면 지운다):\n  ${target}`)
  } else {
    cpSync(paths.dataDir, target, { recursive: true, filter: (src) => !src.endsWith('local.lock') })
    console.log(`복사했다:\n  ${target}\n되돌리려면 멈춘 상태에서 데이터 폴더를 지우고 이 폴더를 그 이름으로 옮긴다(docs/local-use.md).`)
  }
}

/** 이미지 주소 서명 열쇠. 데이터 폴더에 두어 다시 시작해도 앱이 이미지 주소를 다시 받지 않게 한다. */
function imageKey(paths: LocalPaths): string {
  const file = join(paths.dataDir, 'image.key')
  if (existsSync(file)) return readFileSync(file, 'utf8').trim()
  const key = randomBytes(32).toString('base64url')
  writeFileSync(file, `${key}\n`, { mode: 0o600, flag: 'wx' })
  return key
}

function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) return item.address
    }
  }
  return null
}

async function waitFor(url: string, child: ChildProcess, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode !== null) return false
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      await res.body?.cancel()
      if (res.ok) return true
    } catch {
      // 아직 뜨지 않았다.
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

const tail = (file: string, lines = 20) => {
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n')
  } catch {
    return ''
  }
}

async function start(options: ReturnType<typeof parseLocalArgs>, paths: LocalPaths) {
  // DB, 이미지, 기록을 이 사용자만 읽게 한다. 자식 프로세스(서버, 빌드)도 물려받는다.
  process.umask(0o077)
  mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 })
  chmodSync(paths.dataDir, 0o700)
  const other = runningPid(paths)
  if (other !== null) fail(`이미 실행 중이다(pid ${other}). 그 터미널을 쓰거나 Ctrl+C로 끝낸 뒤 다시 실행한다`)
  writeFileSync(lockPath(paths), `${process.pid}\n`, { mode: 0o600 })
  const releaseLock = () => {
    if (runningPid(paths) === process.pid) rmSync(lockPath(paths), { force: true })
  }

  let envFile: Record<string, string> | null = null
  const envFound = existsSync(paths.envFile)
  if (envFound) {
    try {
      envFile = readEnvFile(paths.envFile)
    } catch (error) {
      releaseLock()
      if (error instanceof EnvFileError) fail(error.message)
      throw error
    }
  }
  const plan = planLocal({ options, paths, env: process.env, envFile, imageKey: imageKey(paths), lanAddress: options.lan ? lanAddress() : null })
  const busy = await busyPorts([plan.appPort, plan.serverPort], options.lan)
  if (busy.length > 0) {
    releaseLock()
    fail(`포트 ${busy.join(', ')}을(를) 다른 프로그램이 쓰고 있다. 그 프로그램을 끄거나 --port로 다른 포트를 준다(앱 N, 서버 N+1). 예: pnpm local --port ${plan.appPort + 10}`)
  }

  const logs = join(paths.dataDir, 'logs')
  mkdirSync(logs, { recursive: true, mode: 0o700 })
  const log = (name: string) => openSync(join(logs, name), 'a', 0o600)
  const outDir = join('node_modules', '.cache', `local-dist-${plan.appPort}`)

  console.log('home-renderer 로컬 실행')
  console.log(`  데이터: ${paths.dataDir}`)
  console.log(`  ${describeAi(plan, { path: paths.envFile, found: envFound })}`)
  if (plan.ignoredKeys.length > 0) console.log(`  환경 파일에서 쓰지 않은 이름: ${plan.ignoredKeys.join(', ')}`)
  console.log('  앱을 빌드하는 중…')

  const children: ChildProcess[] = []
  let stopping = false
  const stop = async (code: number) => {
    if (stopping) return
    stopping = true
    // 서버는 SIGTERM을 받으면 방이 남은 일을 저장하고 닫는다.
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const deadline = setTimeout(() => {
      for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 30_000)
    await Promise.all(children.map((child) => child.exitCode !== null || child.signalCode !== null
      ? null
      : new Promise((r) => child.once('exit', r))))
    clearTimeout(deadline)
    // 빌드 결과와 Vite 캐시(vite.config.ts의 cacheDir)는 시작할 때마다 새로 만든다. 포트마다 따로 생기므로 남기면 쌓인다.
    rmSync(join(APP_DIR, outDir), { recursive: true, force: true })
    rmSync(join(APP_DIR, 'node_modules', `.vite-${plan.appPort}`), { recursive: true, force: true })
    releaseLock()
    if (code === 0) console.log('\n끝냈다. 데이터는 그대로 남아 있다.')
    process.exit(code)
  }
  // 터미널 창을 닫으면 화면 출력이 실패한다. 그 오류로 실행기가 먼저 죽으면 서버가 정리 없이 끝나므로 무시한다.
  process.stdout.on('error', () => {})
  process.stderr.on('error', () => {})
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stop(0))
  process.on('exit', () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  })

  const run = (name: string, command: string[], cwd: string, env: Record<string, string>, logFile: string) => {
    const fd = log(logFile)
    // 자식은 따로 프로세스 그룹에 둔다. 터미널의 Ctrl+C나 창 닫기(SIGHUP)를 자식이 직접 받으면 서버는 SIGHUP에 정리 없이 죽는다.
    // 신호는 이 실행기만 받아 SIGTERM으로 넘긴다. 이 실행기가 SIGKILL로 죽으면 자식이 남는다(docs/local-use.md 9장).
    const child = spawn(process.execPath, command, { cwd, env, stdio: ['ignore', fd, fd], detached: true })
    closeSync(fd)
    children.push(child)
    child.once('exit', (code, signal) => {
      if (stopping || name === 'build') return
      console.error(`\n${name}가 멈췄다(${signal ?? `종료 코드 ${code}`}). 기록: ${join(logs, logFile)}\n${tail(join(logs, logFile))}`)
      void stop(1)
    })
    return child
  }

  const build = run('build', [VITE, 'build', '--outDir', outDir, '--emptyOutDir'], APP_DIR, plan.appEnv, 'build.log')
  const built = await new Promise<number | null>((r) => build.once('exit', (code) => r(code)))
  if (stopping) return
  if (built !== 0) {
    console.error(`앱 빌드에 실패했다. 기록: ${join(logs, 'build.log')}\n${tail(join(logs, 'build.log'))}`)
    return stop(1)
  }
  children.splice(children.indexOf(build), 1)

  const server = run('서버', [join(SERVER_DIR, 'src', 'main.ts')], SERVER_DIR, plan.serverEnv, 'server.log')
  if (!await waitFor(`${plan.serverOrigin}/api/health`, server, 60_000)) {
    if (!stopping) {
      console.error(`서버가 뜨지 않았다. 기록: ${join(logs, 'server.log')}\n${tail(join(logs, 'server.log'))}`)
      await stop(1)
    }
    return
  }
  const app = run('앱', [VITE, 'preview', '--outDir', outDir, ...(options.lan ? ['--host', '0.0.0.0'] : [])], APP_DIR, plan.appEnv, 'app.log')
  if (!await waitFor(`http://localhost:${plan.appPort}/`, app, 60_000)) {
    if (!stopping) {
      console.error(`앱이 뜨지 않았다. 기록: ${join(logs, 'app.log')}\n${tail(join(logs, 'app.log'))}`)
      await stop(1)
    }
    return
  }

  console.log(`\n브라우저로 여세요: ${plan.appOrigin}`)
  console.log('  로그인은 가짜 로그인 화면에서 한다(비밀번호 없음). 기본 sub "dev-user"를 그대로 쓰면 늘 같은 사람이다.')
  console.log('  두 번째 사람으로 시험하려면 시크릿 창이나 다른 브라우저에서 다른 sub(예: friend)로 로그인한다.')
  if (options.lan) {
    console.log('\n  주의: 같은 와이파이의 누구나 이 주소로 들어와 아무 이름으로 로그인할 수 있다. 다 쓰면 바로 끈다.')
    console.log('  이 컴퓨터의 브라우저도 위 주소로 연다(localhost로 열면 로그인이 이어지지 않는다).')
  }
  console.log('끝내기: Ctrl+C')
}

async function main() {
  let options
  let paths
  try {
    options = parseLocalArgs(process.argv.slice(2))
    paths = localPaths(process.env, homedir(), { fakeAi: options.fakeAi })
  } catch (error) {
    if (error instanceof LocalUsageError) fail(`${error.message}\n${USAGE}`, 2)
    throw error
  }
  if (options.command === 'help') return console.log(USAGE)
  if (options.command === 'backup' || options.command === 'reset') return backup(paths, options.command === 'reset')
  if (existsSync(paths.dataDir) && !statSync(paths.dataDir).isDirectory()) fail(`데이터 폴더 자리에 파일이 있다: ${paths.dataDir}`)
  await start(options, paths)
}

await main()
