/**
 * 운영 명령(M3-17). 절차는 docs/operations.md에 있다. 설정은 환경 파일(--env-file, 0600)에서만 읽고, 비밀값은 출력하지 않는다.
 *
 *   node packages/server/scripts/ops.ts <명령> [옵션]
 *
 *   deploy    --root R (--git 저장소 --rev 커밋 | --source 폴더) [--app build|skip|<dist 폴더>] [--offline]
 *   rollback  --root R [--to <release>] [--restore-db]
 *   releases  --root R
 *   backup    (매시간 timer가 부른다)
 *   snapshots
 *   restore   [--snapshot latest|<id>] [--allow-older-than-grace]
 *   alerts    알림 확인(종료 코드 0: 없음, 1: 있음)
 *   heartbeat 바깥 감시에 신호(주기 실행이 부른다). 서버가 살아 있고 알림이 없으면 성공, 아니면 실패 신호
 *             [--server-wait 초(서버가 답하지 않을 때 다시 물을 시간, 기본 30)]
 *             종료 코드 0: 성공 신호, 1: 알림이 있어 실패 신호(또는 설정 오류로 신호를 보내지 않음. stderr의 '오류:' 줄), 4: 바깥 주소에 닿지 못함
 *   check-env 환경 파일 검사
 *   keygen    백업 열쇠를 만들어 환경 파일 끝에 더한다(화면에는 열쇠 표시만)
 *
 * 공통: --env-file F(기본 <root>/shared/home-renderer.env), --service process|systemd:<단위>(기본 process),
 *       --health-timeout 초(기본 60), --stable-seconds 초(첫 건강 확인 뒤 다시 볼 때까지, 기본 5)
 */
import { randomBytes } from 'node:crypto'
import { appendFileSync, readFileSync, statfsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadAiConfig } from '../src/ai/config.ts'
import { ConfigError, loadConfig } from '../src/config.ts'
import { loadHistoryConfig } from '../src/history/config.ts'
import { loadImageConfig } from '../src/images/config.ts'
import { listSnapshots, runBackup } from '../src/ops/backup.ts'
import { loadOpsConfig, parseBackupKey } from '../src/ops/config.ts'
import { BACKUP_KEY_BYTES, keyId } from '../src/ops/crypto.ts'
import {
  activateRelease, currentRelease, DeployError, healthTargetOf, layoutOf, prepareRelease, processService, readState, rollback,
  systemdService, type DeployContext, type ReleaseSource, type ServiceControl,
} from '../src/ops/deploy.ts'
import { DiskGuard } from '../src/ops/disk.ts'
import { EnvFileError, readEnvFile } from '../src/ops/env-file.ts'
import { HEARTBEAT_ENV, HEARTBEAT_SERVER_WAIT_MS, loadHeartbeatUrl, readServerHealth, runHeartbeat } from '../src/ops/heartbeat.ts'
import { restoreBackup } from '../src/ops/restore.ts'
import { evaluateAlerts } from '../src/ops/status.ts'
import { openTarget } from '../src/ops/target.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: 'string' },
    'env-file': { type: 'string' },
    service: { type: 'string', default: 'process' },
    git: { type: 'string' },
    rev: { type: 'string' },
    source: { type: 'string' },
    app: { type: 'string', default: 'build' },
    offline: { type: 'boolean', default: false },
    pnpm: { type: 'string' },
    to: { type: 'string' },
    'restore-db': { type: 'boolean', default: false },
    snapshot: { type: 'string', default: 'latest' },
    'allow-older-than-grace': { type: 'boolean', default: false },
    'health-timeout': { type: 'string', default: '60' },
    'stable-seconds': { type: 'string', default: '5' },
    'server-wait': { type: 'string' },
  },
})

const say = (line: string) => process.stdout.write(`${line}\n`)
const fail = (message: string, code = 1): never => {
  process.stderr.write(`오류: ${message}\n`)
  process.exit(code)
}

function envFilePath(): string {
  if (values['env-file']) return values['env-file']
  if (values.root) return join(values.root, 'shared', 'home-renderer.env')
  return fail('--env-file 또는 --root가 필요하다')
}

function loadEnv(): Record<string, string> {
  return readEnvFile(envFilePath())
}

function serviceOf(root: string, envFile: string): ServiceControl {
  const value = values.service ?? 'process'
  if (value === 'process') return processService(layoutOf(root), envFile)
  if (value.startsWith('systemd:')) return systemdService(value.slice('systemd:'.length))
  return fail('--service는 process 또는 systemd:<단위>다')
}

function deployContext(env: Record<string, string>): DeployContext {
  const root = values.root ?? fail('--root가 필요하다')
  const config = loadConfig(env)
  const timeout = Number(values['health-timeout'])
  if (!Number.isFinite(timeout) || timeout <= 0) fail('--health-timeout은 초 단위 양수다')
  const stable = Number(values['stable-seconds'])
  if (!Number.isFinite(stable) || stable < 0) fail('--stable-seconds는 0 이상의 초다')
  return {
    layout: layoutOf(root), service: serviceOf(root, envFilePath()), dbPath: config.dbPath, health: healthTargetOf(env),
    healthTimeoutMs: timeout * 1000, stableMs: stable * 1000, log: say,
  }
}

async function main(command: string | undefined) {
  switch (command) {
    case 'deploy': {
      const env = loadEnv()
      const ctx = deployContext(env)
      let source: ReleaseSource
      if (values.git) source = { kind: 'git', repo: values.git, rev: values.rev ?? fail('--rev가 필요하다') }
      else if (values.source) source = { kind: 'dir', path: values.source }
      else return fail('--git과 --rev, 또는 --source가 필요하다')
      const app = values.app === 'build' || values.app === 'skip' ? values.app : { dist: values.app! }
      const release = await prepareRelease(ctx.layout, {
        source, app, offline: values.offline, log: say, ...(values.pnpm ? { pnpm: values.pnpm } : {}),
      })
      say(`release를 만들었다: ${release.id} (DB 변경 ${release.migrations.length}개를 안다)`)
      const result = await activateRelease(ctx, release.id)
      say(JSON.stringify(result))
      return
    }
    case 'rollback': {
      const env = loadEnv()
      const result = await rollback(deployContext(env), {
        ...(values.to ? { to: values.to } : {}), restoreDb: values['restore-db'],
      })
      say(JSON.stringify(result))
      return
    }
    case 'releases': {
      const layout = layoutOf(values.root ?? fail('--root가 필요하다'))
      const state = readState(layout)
      say(JSON.stringify({ current: currentRelease(layout), history: state.history.slice(-10) }, null, 2))
      return
    }
    case 'backup': {
      const env = loadEnv()
      const config = loadConfig(env)
      const image = loadImageConfig(env, config.env)
      const ops = loadOpsConfig(env)
      if (!ops.backup) return fail('HOME_RENDERER_BACKUP_TARGET이 없다')
      const result = await runBackup({
        dbPath: config.dbPath, imageDir: image.dir, target: openTarget(ops.backup.target), key: ops.backup.key,
        stateDir: ops.backup.stateDir, keepHours: ops.backup.keepHours, keepDays: ops.backup.keepDays,
      })
      say(JSON.stringify({ event: 'backup.done', ...result }))
      return
    }
    case 'snapshots': {
      const ops = loadOpsConfig(loadEnv())
      if (!ops.backup) return fail('HOME_RENDERER_BACKUP_TARGET이 없다')
      for (const s of await listSnapshots(openTarget(ops.backup.target))) say(`${s.id}${s.complete ? '' : ' (끝나지 않음)'}`)
      return
    }
    case 'restore': {
      const env = loadEnv()
      const config = loadConfig(env)
      const image = loadImageConfig(env, config.env)
      const ops = loadOpsConfig(env)
      const history = loadHistoryConfig(env)
      if (!ops.backup) return fail('HOME_RENDERER_BACKUP_TARGET이 없다')
      const report = await restoreBackup({
        target: openTarget(ops.backup.target), key: ops.backup.key, snapshot: values.snapshot ?? 'latest',
        dbPath: config.dbPath, imageDir: image.dir, graceMs: history.spaceGraceMs, allowOlderThanGrace: values['allow-older-than-grace'],
      })
      say(JSON.stringify({ event: 'restore.done', ...report }))
      say('공유 링크와 에이전트 토큰을 모두 회수하고 세션을 지웠다. 서버를 시작하면 유예가 지난 탈퇴와 휴지통을 바로 정리한다.')
      say(`주의: 사본 시각(${report.snapshot}) 이후의 권한 변경은 되살아날 수 있으니 구성원을 다시 확인하라. 그 뒤에 내보낸 구성원과 바꾼 역할이 사본 때로 돌아간다.`)
      if (report.missingImages > 0) {
        // 복구는 끝났지만 일부 사진이 '없는 사진'으로 보인다. 놓치지 않게 경고하고 종료 코드 2로 끝낸다.
        process.stderr.write(`경고: 백업 대상에 없는 이미지 ${report.missingImages}개는 복구하지 못했다. 다른 사본(--snapshot)을 확인한다\n`)
        process.exitCode = 2
      }
      return
    }
    case 'alerts': {
      const env = loadEnv()
      const config = loadConfig(env)
      const ops = loadOpsConfig(env)
      const alerts = evaluateAlerts({ stateDir: ops.backupStateDir, staleMs: ops.staleMs, now: Date.now(), production: config.env === 'production' })
      for (const alert of alerts) say(`${alert.code}: ${alert.message}`)
      if (alerts.length === 0) say('알림 없음')
      process.exitCode = alerts.length === 0 ? 0 : 1
      return
    }
    case 'heartbeat': {
      const env = loadEnv()
      const url = loadHeartbeatUrl(env) ?? fail(`${HEARTBEAT_ENV}가 없다`)
      const config = loadConfig(env)
      const image = loadImageConfig(env, config.env)
      const ops = loadOpsConfig(env)
      const wait = values['server-wait'] === undefined ? HEARTBEAT_SERVER_WAIT_MS / 1000 : Number(values['server-wait'])
      if (!Number.isFinite(wait) || wait < 0 || wait > 300) fail('--server-wait는 0~300초다')
      const server = await readServerHealth(healthTargetOf(env), { waitMs: wait * 1000 })
      // 서버의 확인 주기(10분)를 기다리지 않도록 백업 상태와 디스크는 여기서도 직접 본다.
      // 폴더가 없으면 만들지 않고 재지 않는다(서버 시작이 만든다).
      const disk = new DiskGuard({
        paths: [dirname(config.dbPath), image.dir], minFreeBytes: ops.diskMinFreeBytes,
        free: (path) => {
          const s = statfsSync(path)
          return s.bavail * s.bsize
        },
      })
      const localAlerts = evaluateAlerts({
        stateDir: ops.backupStateDir, staleMs: ops.staleMs, now: Date.now(), production: config.env === 'production', disk: disk.state,
      })
      const result = await runHeartbeat({ url, server, localAlerts })
      // 주소와 응답 본문은 출력하지 않는다.
      say(result.problems.length === 0 ? '알림 없음' : `알림: ${result.problems.join(', ')}`)
      if (result.delivered) {
        say(result.signal === 'success' ? '바깥 감시에 성공 신호를 보냈다' : '바깥 감시에 실패 신호를 보냈다')
        process.exitCode = result.signal === 'success' ? 0 : 1
      } else {
        process.stderr.write(`오류: 바깥 감시에 ${result.signal === 'success' ? '성공' : '실패'} 신호를 보내지 못했다(${result.failure})\n`)
        process.exitCode = 4
      }
      return
    }
    case 'check-env': {
      const env = loadEnv()
      const config = loadConfig(env)
      loadImageConfig(env, config.env)
      loadHistoryConfig(env)
      const ops = loadOpsConfig(env)
      if (ops.backup) openTarget(ops.backup.target)
      const heartbeat = loadHeartbeatUrl(env)
      const ai = loadAiConfig(env)
      // AI 키 값은 보이지 않는다. 켜졌는지(어느 자격인지)와 허용 사용자 수, 상한만 보인다.
      const signIn = ai.auth === 'sign-in' ? 'ant auth login 로그인 자격, ' : ''
      const aiText = signIn || ai.apiKey ? `AI 켜짐(${signIn}허용 ${ai.users.length}명, 월 상한 $${ai.monthlyMicroUsd / 1e6}·사람마다 $${ai.userMonthlyMicroUsd / 1e6})` : 'AI 꺼짐'
      say(`환경 파일 확인: ${config.env}, ${config.publicOrigin}, 로그인 ${config.login.provider}, 프록시 ${String(config.trustProxy)}, 백업 ${ops.backup ? '설정됨' : '없음'}, 바깥 감시 ${heartbeat ? '설정됨' : '없음'}, ${aiText}`)
      say(`설정된 이름: ${Object.keys(env).sort().join(', ')}`)
      return
    }
    case 'keygen': {
      const path = envFilePath()
      const env = readEnvFile(path)
      if (env.HOME_RENDERER_BACKUP_KEY) return fail('이미 HOME_RENDERER_BACKUP_KEY가 있다. 바꾸려면 docs/operations.md의 열쇠 바꾸기를 본다')
      const key = randomBytes(BACKUP_KEY_BYTES)
      const text = readFileSync(path, 'utf8')
      appendFileSync(path, `${text.endsWith('\n') || text === '' ? '' : '\n'}HOME_RENDERER_BACKUP_KEY=${key.toString('base64url')}\n`)
      parseBackupKey(key.toString('base64url'))
      say(`백업 열쇠를 ${path}에 더했다. 열쇠 표시: ${keyId(key).toString('hex')}`)
      say('이 열쇠를 서버 밖(암호 관리자와 종이 등)에도 두어야 서버를 잃었을 때 백업을 풀 수 있다.')
      return
    }
    default:
      fail('명령: deploy, rollback, releases, backup, snapshots, restore, alerts, heartbeat, check-env, keygen', 2)
  }
}

try {
  await main(positionals[0])
} catch (error) {
  if (error instanceof ConfigError || error instanceof EnvFileError) fail(`설정: ${error.message}`)
  if (error instanceof DeployError) fail(error.message, error.name === 'RollbackNeedsDbError' ? 3 : 1)
  fail(error instanceof Error ? error.message : String(error))
}
