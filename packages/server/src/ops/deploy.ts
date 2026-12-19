import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, readlinkSync, writeFileSync, writeSync } from 'node:fs'
import { chmod, copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { backup as sqliteBackup, DatabaseSync } from 'node:sqlite'
import { snapshotId } from './backup.ts'
import { databaseFingerprint, sealDatabaseFile } from './restore.ts'

/**
 * 배포와 되돌리기(M3-17 기준 1). 폴더 구성:
 *
 *   <root>/releases/<id>/        코드 한 벌(release.json에 id와 아는 DB 변경 목록)
 *   <root>/current -> releases/<id>
 *   <root>/shared/home-renderer.env   설정과 비밀값(0600)
 *   <root>/shared/deploy/state.json   지금 버전과 배포 기록
 *   <root>/shared/deploy/db-before-<id>.sqlite   그 배포 직전의 DB
 *
 * 배포는 서버를 멈추고 → DB를 떠 두고 → current를 바꾸고 → 시작해 건강 확인을 한다.
 * 건강 확인이 실패하면 새 버전을 멈추고, DB 변경이 적용되었으면 떠 둔 DB로 되돌린 뒤 이전 버전을 다시 시작한다.
 * 서버가 멈춘 몇 초 동안 끊긴 편집자는 collab 클라이언트가 다시 연결하고 대기 묶음을 다시 보낸다(M3-8).
 */

export interface ReleaseManifest {
  id: string
  source: string
  createdAt: number
  /** 이 코드가 아는 DB 변경 id */
  migrations: string[]
}

export interface DeployEntry {
  id: string
  from: string | null
  at: number
  kind: 'deploy' | 'rollback'
  ok: boolean
  /** 이 배포 직전에 떠 둔 DB */
  dbBackup: string | null
  migrationsBefore: string[]
  migrationsAfter: string[]
}

export interface DeployState {
  current: string | null
  history: DeployEntry[]
}

/** 서버를 켜고 끄는 방법. 운영은 systemd, 집 컴퓨터와 시험은 직접 띄운 프로세스다. */
export interface ServiceControl {
  readonly description: string
  start(): Promise<void>
  stop(): Promise<void>
  /** 떠 있는지. 모르면 null */
  alive(): boolean | null
}

export class DeployError extends Error {
  override name = 'DeployError'
}

/** 되돌릴 버전이 모르는 DB 변경이 있어, 그 배포 직전의 DB로 돌아가야 하는 경우 */
export class RollbackNeedsDbError extends DeployError {
  override name = 'RollbackNeedsDbError'
}

export interface Layout {
  root: string
  releases: string
  current: string
  shared: string
  deployDir: string
  statePath: string
  run: string
  logs: string
}

export function layoutOf(root: string): Layout {
  const shared = join(root, 'shared')
  return {
    root,
    releases: join(root, 'releases'),
    current: join(root, 'current'),
    shared,
    deployDir: join(shared, 'deploy'),
    statePath: join(shared, 'deploy', 'state.json'),
    run: join(shared, 'run'),
    logs: join(shared, 'logs'),
  }
}

export function readState(layout: Layout): DeployState {
  try {
    return JSON.parse(readFileSync(layout.statePath, 'utf8')) as DeployState
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { current: null, history: [] }
    throw error
  }
}

async function writeState(layout: Layout, state: DeployState) {
  await mkdir(layout.deployDir, { recursive: true, mode: 0o700 })
  const temp = `${layout.statePath}.${randomBytes(4).toString('hex')}`
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  await rename(temp, layout.statePath)
}

/** 지금 current가 가리키는 release id */
export function currentRelease(layout: Layout): string | null {
  try {
    return readlinkSync(layout.current).split('/').at(-1) ?? null
  } catch {
    return null
  }
}

export function readRelease(layout: Layout, id: string): ReleaseManifest {
  return JSON.parse(readFileSync(join(layout.releases, id, 'release.json'), 'utf8')) as ReleaseManifest
}

/** DB에 적용된 변경 id. DB가 없으면 빈 목록 */
export function dbMigrations(dbPath: string): string[] {
  if (!existsSync(dbPath)) return []
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    if (!exists) return []
    return (db.prepare('SELECT id FROM schema_migrations ORDER BY id').all() as { id: string }[]).map((r) => r.id)
  } finally {
    db.close()
  }
}

/** 서버가 멈춘 동안 DB를 한 파일로 떠 둔다. */
export async function copyDatabase(dbPath: string, target: string): Promise<void> {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    await sqliteBackup(db, target)
  } finally {
    db.close()
  }
  const copy = new DatabaseSync(target)
  try {
    copy.exec('PRAGMA journal_mode = DELETE')
  } finally {
    copy.close()
  }
  await chmod(target, 0o600)
}

/** 떠 둔 DB로 바꾼다. 서버가 멈춘 상태에서만 부른다. WAL 파일이 남으면 섞이므로 함께 지운다. */
export async function replaceDatabase(dbPath: string, from: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal']) await rm(`${dbPath}${suffix}`, { force: true })
  const temp = `${dbPath}.${randomBytes(4).toString('hex')}.restore`
  await copyFile(from, temp)
  await chmod(temp, 0o600)
  await rename(temp, dbPath)
}

// ---------- release 만들기 ----------

export type ReleaseSource =
  /** 저장소의 한 커밋(git archive). 운영의 기본 */
  | { kind: 'git'; repo: string; rev: string }
  /** 폴더 그대로. 집 컴퓨터 시험과 자동 시험에 쓴다. git 저장소면 무시 규칙을 따른다 */
  | { kind: 'dir'; path: string }

export interface PrepareOptions {
  source: ReleaseSource
  /** pnpm 실행 파일. 기본 'pnpm' */
  pnpm?: string
  /** 내려받지 않고 이 컴퓨터의 pnpm 저장소만 쓴다 */
  offline?: boolean
  /** 앱 빌드: 'build'는 이 release 안에서 빌드, 'skip'은 하지 않음(서버만 시험), 그 밖은 미리 만든 dist 폴더 */
  app: 'build' | 'skip' | { dist: string }
  now?: () => number
  log?: (line: string) => void
}

/** 항상 빼는 것. samples/에는 개인 사진이 있다(AGENTS.md). */
const EXCLUDED = new Set(['node_modules', '.git', 'dist', 'samples', '.worktrees', 'test-results', 'playwright-report', 'coverage'])

function run(command: string, args: string[], cwd: string, log?: (line: string) => void) {
  log?.(`$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: process.env })
  if (result.status !== 0) {
    throw new DeployError(`${command} ${args[0] ?? ''} 실패(${result.status ?? result.signal}): ${(result.stderr || result.stdout || '').trim().split('\n').slice(-5).join(' / ')}`)
  }
  return result.stdout
}

/** 폴더를 release로 옮긴다. git 저장소면 무시 규칙을 따르고, 아니면 EXCLUDED만 뺀다. */
export async function copySourceTree(from: string, to: string) {
  if (existsSync(join(from, '.git'))) {
    const listed = spawnSync('git', ['-C', from, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
    if (listed.status !== 0) throw new DeployError(`git ls-files 실패: ${listed.stderr.trim()}`)
    for (const file of listed.stdout.split('\0').filter(Boolean)) {
      if (file.split('/').some((part) => EXCLUDED.has(part))) continue
      const source = join(from, file)
      const info = await stat(source).catch(() => null)
      if (!info?.isFile()) continue
      await mkdir(join(to, file, '..'), { recursive: true })
      await copyFile(source, join(to, file))
    }
    return
  }
  await cp(from, to, {
    recursive: true,
    filter: (source) => !relative(from, source).split(sep).some((part) => EXCLUDED.has(part)),
  })
}

async function extractGit(repo: string, rev: string, to: string): Promise<string> {
  const sha = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', `${rev}^{commit}`], { encoding: 'utf8' })
  if (sha.status !== 0) throw new DeployError(`커밋을 찾지 못했다: ${rev}`)
  const commit = sha.stdout.trim()
  await new Promise<void>((resolve, reject) => {
    const archive = spawn('git', ['-C', repo, 'archive', '--format=tar', commit], { stdio: ['ignore', 'pipe', 'inherit'] })
    const tar = spawn('tar', ['-x', '-f', '-', '-C', to], { stdio: ['pipe', 'inherit', 'inherit'] })
    archive.stdout.pipe(tar.stdin)
    let left = 2
    const done = (code: number | null) => {
      if (code !== 0) reject(new DeployError('git archive를 풀지 못했다'))
      else if (--left === 0) resolve()
    }
    archive.once('exit', done)
    tar.once('exit', done)
  })
  return commit
}

async function migrationIds(releaseDir: string): Promise<string[]> {
  const dir = join(releaseDir, 'packages', 'server', 'src', 'db', 'migrations')
  // DB 변경 id는 파일 이름과 같다(0001-accounts.ts → 0001-accounts). test/ops/backup.test.ts가 이것을 지킨다.
  return (await readdir(dir)).filter((name) => /^\d{4}-[a-z0-9-]+\.ts$/.test(name)).map((name) => name.slice(0, -3)).sort()
}

/** 새 release를 만든다. 다 만든 뒤에만 releases/<id>로 보인다. */
export async function prepareRelease(layout: Layout, options: PrepareOptions): Promise<ReleaseManifest> {
  const now = options.now ?? Date.now
  const log = options.log
  await mkdir(layout.releases, { recursive: true })
  const temp = join(layout.releases, `.new-${randomBytes(6).toString('hex')}`)
  await mkdir(temp)
  try {
    let label: string
    let sourceText: string
    if (options.source.kind === 'git') {
      const commit = await extractGit(options.source.repo, options.source.rev, temp)
      label = commit.slice(0, 10)
      sourceText = `git ${commit}`
    } else {
      await copySourceTree(options.source.path, temp)
      label = 'dir'
      sourceText = `dir ${options.source.path}`
    }
    const pnpm = options.pnpm ?? 'pnpm'
    const install = ['install', '--frozen-lockfile', ...(options.offline ? ['--offline'] : [])]
    if (options.app === 'build') {
      run(pnpm, install, temp, log)
      run(pnpm, ['--filter', '@home-renderer/app', 'build'], temp, log)
    } else {
      run(pnpm, [...install, '--prod'], temp, log)
      if (options.app !== 'skip') await cp(options.app.dist, join(temp, 'packages', 'app', 'dist'), { recursive: true })
    }
    const id = `${snapshotId(now())}-${label}`
    const manifest: ReleaseManifest = { id, source: sourceText, createdAt: now(), migrations: await migrationIds(temp) }
    await writeFile(join(temp, 'release.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    await rename(temp, join(layout.releases, id))
    return manifest
  } catch (error) {
    await rm(temp, { recursive: true, force: true })
    throw error
  }
}

/** current를 한 번에 바꾼다(새 링크를 만든 뒤 이름을 바꿔 덮는다). */
export async function switchCurrent(layout: Layout, id: string): Promise<void> {
  if (!existsSync(join(layout.releases, id, 'release.json'))) throw new DeployError(`release가 없다: ${id}`)
  const temp = `${layout.current}.${randomBytes(4).toString('hex')}`
  await symlink(join('releases', id), temp)
  await rename(temp, layout.current)
}

// ---------- 서버 켜고 끄기 ----------

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * 직접 띄우는 서버(집 컴퓨터, 시험). `node --env-file=<환경 파일> current/packages/server/src/main.ts`로 띄우므로
 * 비밀값이 명령줄(ps)에 나오지 않는다. 출력은 shared/logs/server.log에 붙인다.
 */
export function processService(layout: Layout, envFile: string, options: { node?: string } = {}): ServiceControl {
  const pidFile = join(layout.run, 'server.pid')
  const readPid = () => {
    try {
      const pid = Number(readFileSync(pidFile, 'utf8').trim())
      return Number.isInteger(pid) && pid > 0 ? pid : null
    } catch {
      return null
    }
  }
  return {
    description: '직접 띄운 프로세스',
    async start() {
      await mkdir(layout.run, { recursive: true, mode: 0o700 })
      await mkdir(layout.logs, { recursive: true, mode: 0o700 })
      const out = openSync(join(layout.logs, 'server.log'), 'a', 0o600)
      try {
        const child = spawn(options.node ?? process.execPath, [`--env-file=${envFile}`, join(layout.current, 'packages', 'server', 'src', 'main.ts')], {
          cwd: layout.root,
          detached: true,
          stdio: ['ignore', out, out],
          // 배포 명령의 환경을 물려주지 않는다. 설정은 환경 파일에서만 온다.
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? layout.root, TZ: process.env.TZ ?? 'Asia/Seoul' },
        })
        if (child.pid === undefined) throw new DeployError('서버를 띄우지 못했다')
        writeFileSync(pidFile, `${child.pid}\n`, { mode: 0o600 })
        child.unref()
      } finally {
        closeSync(out)
      }
    },
    async stop() {
      const pid = readPid()
      if (pid === null) return
      if (pidAlive(pid)) {
        process.kill(pid, 'SIGTERM')
        // 방이 남은 일을 저장하고 닫을 시간을 준다(main.ts의 SIGTERM 처리).
        for (let waited = 0; waited < 20_000 && pidAlive(pid); waited += 100) await sleep(100)
        if (pidAlive(pid)) {
          process.kill(pid, 'SIGKILL')
          for (let waited = 0; waited < 5_000 && pidAlive(pid); waited += 50) await sleep(50)
        }
      }
      await rm(pidFile, { force: true })
    },
    alive() {
      const pid = readPid()
      return pid !== null && pidAlive(pid)
    },
  }
}

/** systemd 단위. 배포 사용자에게 이 단위의 start·stop만 sudo로 허용한다(docs/operations.md). */
export function systemdService(unit: string, options: { sudo?: boolean } = {}): ServiceControl {
  if (!/^[a-zA-Z0-9@._-]+$/.test(unit)) throw new DeployError('systemd 단위 이름이 잘못되었다')
  const command = (action: string) => {
    const args = options.sudo === false ? ['systemctl', action, unit] : ['sudo', '-n', 'systemctl', action, unit]
    const result = spawnSync(args[0]!, args.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
    return result
  }
  return {
    description: `systemd ${unit}`,
    async start() {
      const r = command('start')
      if (r.status !== 0) throw new DeployError(`systemctl start 실패: ${r.stderr.trim()}`)
    },
    async stop() {
      const r = command('stop')
      if (r.status !== 0) throw new DeployError(`systemctl stop 실패: ${r.stderr.trim()}`)
    },
    alive() {
      const r = spawnSync('systemctl', ['is-active', '--quiet', unit])
      return r.status === 0
    },
  }
}

// ---------- 건강 확인 ----------

export interface HealthTarget {
  host: string
  port: number
}

export function healthTargetOf(env: Record<string, string | undefined>): HealthTarget {
  const host = env.HOME_RENDERER_HOST ?? '127.0.0.1'
  const port = Number(env.HOME_RENDERER_PORT ?? 5331)
  return { host: host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host, port }
}

/** 새 버전이 떠서 /api/health가 그 release id로 답할 때까지 기다린다. 프로세스가 죽으면 바로 실패한다. */
export async function waitHealthy(target: HealthTarget, release: string, options: { timeoutMs: number; alive?: () => boolean | null }): Promise<boolean> {
  const host = target.host.includes(':') ? `[${target.host}]` : target.host
  const url = `http://${host}:${target.port}/api/health`
  const end = Date.now() + options.timeoutMs
  // 막 띄운 프로세스는 pid 파일보다 늦게 뜰 수 있어 처음 잠깐은 죽음 확인을 하지 않는다.
  const graceEnd = Date.now() + 1000
  while (Date.now() < end) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (res.ok) {
        const body = await res.json() as { ok?: boolean; release?: string | null }
        if (body.ok === true && body.release === release) return true
      }
    } catch {
      // 아직 뜨지 않았다.
    }
    if (Date.now() > graceEnd && options.alive?.() === false) return false
    await sleep(250)
  }
  return false
}

// ---------- 배포와 되돌리기 ----------

export interface DeployContext {
  layout: Layout
  service: ServiceControl
  dbPath: string
  health: HealthTarget
  healthTimeoutMs?: number
  /** 첫 건강 확인을 통과한 뒤 이만큼 기다렸다가 한 번 더 본다. 뜨자마자 죽는 버전을 성공으로 치지 않기 위해서다. 기본 5000 */
  stableMs?: number
  now?: () => number
  log?: (line: string) => void
  /** 남길 release 수(지금과 바로 앞 버전은 늘 남긴다). 기본 5 */
  keepReleases?: number
}

/** 동시에 두 배포가 돌지 않게 한다. 죽은 프로세스가 남긴 잠금은 치운다. */
async function lockDeploy(layout: Layout): Promise<() => Promise<void>> {
  await mkdir(layout.deployDir, { recursive: true, mode: 0o700 })
  const path = join(layout.deployDir, 'lock')
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600)
      writeSync(fd, String(process.pid))
      closeSync(fd)
      return () => rm(path, { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const pid = Number(await readFile(path, 'utf8').catch(() => ''))
      if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) break
      await rm(path, { force: true })
    }
  }
  throw new DeployError('다른 배포가 돌고 있다')
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i])

export interface DeployResult {
  release: string
  previous: string | null
  /** 실패해 앞 버전으로 돌아갔는지 */
  rolledBack: boolean
  /** 떠 둔 DB로 되돌렸는지 */
  restoredDb: boolean
  migrationsApplied: string[]
}

/**
 * 만들어 둔 release로 바꾼다. 실패하면 앞 버전으로 자동으로 돌아가고 DeployError를 던진다(결과는 error.result).
 */
export async function activateRelease(ctx: DeployContext, id: string): Promise<DeployResult> {
  const { layout, service } = ctx
  const now = ctx.now ?? Date.now
  const log = ctx.log ?? (() => {})
  const unlock = await lockDeploy(layout)
  try {
    const state = readState(layout)
    const previous = state.current ?? currentRelease(layout)
    const before = dbMigrations(ctx.dbPath)
    log(`서버를 멈춘다(${service.description})`)
    await service.stop()
    let dbBackup: string | null = null
    if (existsSync(ctx.dbPath)) {
      dbBackup = join(layout.deployDir, `db-before-${id}.sqlite`)
      await copyDatabase(ctx.dbPath, dbBackup)
      log(`DB를 떠 두었다: ${dbBackup}`)
    }
    await switchCurrent(layout, id)
    log(`새 버전을 시작한다: ${id}`)
    await service.start()
    const healthTimeoutMs = ctx.healthTimeoutMs ?? 60_000
    let healthy = await waitHealthy(ctx.health, id, { timeoutMs: healthTimeoutMs, alive: () => service.alive() })
    const stableMs = ctx.stableMs ?? 5000
    if (healthy && stableMs > 0) {
      await sleep(stableMs)
      // 죽은 프로세스는 alive()로 곧바로 걸러지므로, 살아 있는 서버의 답은 첫 확인과 같은 시간만큼 기다린다.
      // 막 뜬 서버는 다시 붙는 편집자들의 방을 여느라 잠깐 느릴 수 있어, 짧게 끊으면 느린 기기에서 멀쩡한 버전을 되돌린다.
      healthy = service.alive() !== false && await waitHealthy(ctx.health, id, { timeoutMs: healthTimeoutMs, alive: () => service.alive() })
      if (!healthy) log('새 버전이 첫 건강 확인 뒤 곧 멈췄다')
    }
    const after = dbMigrations(ctx.dbPath)
    const applied = after.filter((m) => !before.includes(m))
    const entry: DeployEntry = {
      id, from: previous, at: now(), kind: 'deploy', ok: healthy, dbBackup, migrationsBefore: before, migrationsAfter: after,
    }
    if (healthy) {
      state.current = id
      state.history.push(entry)
      await writeState(layout, state)
      await pruneReleases(ctx, state)
      log(`배포 완료: ${id}${applied.length ? ` (DB 변경 ${applied.join(', ')})` : ''}`)
      return { release: id, previous, rolledBack: false, restoredDb: false, migrationsApplied: applied }
    }

    log('건강 확인 실패. 앞 버전으로 되돌린다')
    await service.stop()
    // 새 버전의 DB 변경은 되돌릴 수 없으므로(내리는 변경이 없다) 떠 둔 DB로 돌아간다. 실패한 버전이 받은 편집은 없다고 본다.
    const migrated = !same(before, dbMigrations(ctx.dbPath))
    if (migrated && dbBackup) {
      // 실패한 버전이 그사이 편집이나 로그인·회수를 받았다면 떠 둔 DB는 그보다 과거다. 백업 복구와 같이 권한과 방을 끊는다.
      const touched = databaseFingerprint(ctx.dbPath) !== databaseFingerprint(dbBackup)
      await replaceDatabase(ctx.dbPath, dbBackup)
      if (touched) sealDatabaseFile(ctx.dbPath, now())
      log(`DB를 배포 직전으로 되돌렸다${touched ? '(실패한 버전이 받은 것이 있어 세션·링크·토큰을 끊고 방을 새 세대로 열었다)' : ''}`)
    }
    state.history.push(entry)
    let recovered = false
    if (previous) {
      await switchCurrent(layout, previous)
      await service.start()
      recovered = await waitHealthy(ctx.health, previous, { timeoutMs: ctx.healthTimeoutMs ?? 60_000, alive: () => service.alive() })
      state.current = previous
    }
    await writeState(layout, state)
    const result: DeployResult = { release: previous ?? id, previous, rolledBack: true, restoredDb: migrated && dbBackup !== null, migrationsApplied: [] }
    const error = new DeployError(previous
      ? recovered ? `새 버전 ${id}이 건강 확인을 통과하지 못해 ${previous}로 되돌렸다` : `새 버전 ${id}도, 되돌린 ${previous}도 건강 확인을 통과하지 못했다`
      : `새 버전 ${id}이 건강 확인을 통과하지 못했다(앞 버전 없음)`)
    Object.assign(error, { result, recovered })
    throw error
  } finally {
    await unlock()
  }
}

/** 오래된 release와 떠 둔 DB를 지운다. 지금과 바로 앞 버전, 그 배포들의 DB는 남긴다. */
async function pruneReleases(ctx: DeployContext, state: DeployState) {
  const keep = ctx.keepReleases ?? 5
  const ids = (await readdir(ctx.layout.releases)).filter((name) => !name.startsWith('.')).sort()
  const ok = state.history.filter((e) => e.ok).map((e) => e.id)
  const protectedIds = new Set([state.current, ok.at(-2), ...ids.slice(-keep)].filter((v): v is string => typeof v === 'string'))
  for (const id of ids) if (!protectedIds.has(id)) await rm(join(ctx.layout.releases, id), { recursive: true, force: true })
  const backups = (await readdir(ctx.layout.deployDir)).filter((name) => /^db-(before|at-rollback)-.*\.sqlite$/.test(name)).sort()
  const needed = new Set(state.history.filter((e) => e.dbBackup && protectedIds.has(e.from ?? '')).map((e) => e.dbBackup!.split('/').at(-1)!))
  for (const name of backups.slice(0, -keep)) if (!needed.has(name)) await rm(join(ctx.layout.deployDir, name), { force: true })
}

export interface RollbackOptions {
  /** 되돌릴 release. 없으면 지금 버전으로 오기 직전의 버전 */
  to?: string
  /** 되돌릴 버전이 모르는 DB 변경이 있을 때, 그 배포 직전에 떠 둔 DB로 돌아간다(그 뒤의 편집을 잃는다) */
  restoreDb?: boolean
}

/**
 * 앞 버전으로 돌아간다. DB 변경은 내리는 방법이 없으므로, 되돌릴 버전이 모르는 변경이 DB에 있으면
 * 그 버전에서 배포해 올 때 떠 둔 DB를 쓴다. 그 뒤의 편집을 잃으므로 restoreDb를 명시해야 하고,
 * 지금의 DB는 db-at-rollback-<시각>.sqlite로 남긴다. 되돌린 DB는 백업 복구처럼 세션·링크·토큰을 끊는다.
 */
export async function rollback(ctx: DeployContext, options: RollbackOptions = {}): Promise<DeployResult> {
  const { layout, service } = ctx
  const now = ctx.now ?? Date.now
  const log = ctx.log ?? (() => {})
  const state = readState(layout)
  const current = state.current ?? currentRelease(layout)
  if (!current) throw new DeployError('지금 버전이 없다')
  const target = options.to ?? [...state.history].reverse().find((e) => e.ok && e.id === current && e.from)?.from
  if (!target) throw new DeployError('돌아갈 앞 버전을 찾지 못했다(--to로 고른다)')
  if (target === current) throw new DeployError('이미 그 버전이다')
  const manifest = readRelease(layout, target)
  const applied = dbMigrations(ctx.dbPath)
  const unknown = applied.filter((m) => !manifest.migrations.includes(m))
  let restoreFrom: DeployEntry | undefined
  if (unknown.length > 0) {
    // target에서 올라온 배포 중 마지막 것의, 배포 직전 DB. 그 DB의 변경을 target이 모두 알아야 한다.
    restoreFrom = [...state.history].reverse().find((e) => e.kind === 'deploy' && e.from === target && e.dbBackup !== null
      && e.migrationsBefore.every((m) => manifest.migrations.includes(m)) && existsSync(e.dbBackup))
    if (!restoreFrom) throw new DeployError(`되돌릴 버전이 모르는 DB 변경(${unknown.join(', ')})이 있는데 그 앞의 DB 사본이 없다. 백업에서 복구해야 한다`)
    if (!options.restoreDb) {
      throw new RollbackNeedsDbError(`${target}은 DB 변경 ${unknown.join(', ')}을 모른다. --restore-db를 주면 ${new Date(restoreFrom.at).toISOString()} 배포 직전의 DB로 돌아가고 그 뒤의 편집을 잃는다(지금 DB는 따로 남긴다)`)
    }
  }
  const unlock = await lockDeploy(layout)
  try {
    log(`서버를 멈춘다(${service.description})`)
    await service.stop()
    let restoredDb = false
    if (restoreFrom) {
      const keepNow = join(layout.deployDir, `db-at-rollback-${snapshotId(now())}.sqlite`)
      await copyDatabase(ctx.dbPath, keepNow)
      await replaceDatabase(ctx.dbPath, restoreFrom.dbBackup!)
      // 그 뒤의 편집과 회수가 사라진 과거 DB다. 백업 복구와 같이 세션·링크·토큰을 끊고 방을 새 세대로 연다.
      sealDatabaseFile(ctx.dbPath, now())
      restoredDb = true
      log(`DB를 ${restoreFrom.id} 배포 직전으로 되돌렸다. 되돌리기 전 DB: ${keepNow}`)
    }
    await switchCurrent(layout, target)
    await service.start()
    const healthy = await waitHealthy(ctx.health, target, { timeoutMs: ctx.healthTimeoutMs ?? 60_000, alive: () => service.alive() })
    state.history.push({
      id: target, from: current, at: now(), kind: 'rollback', ok: healthy, dbBackup: null, migrationsBefore: applied, migrationsAfter: dbMigrations(ctx.dbPath),
    })
    if (healthy) state.current = target
    await writeState(layout, state)
    if (!healthy) throw new DeployError(`되돌린 버전 ${target}이 건강 확인을 통과하지 못했다. 서버 기록(shared/logs 또는 journalctl)을 본다`)
    log(`되돌리기 완료: ${target}`)
    return { release: target, previous: current, rolledBack: true, restoredDb, migrationsApplied: [] }
  } finally {
    await unlock()
  }
}
