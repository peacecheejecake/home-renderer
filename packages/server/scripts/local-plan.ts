/**
 * 로컬 실사용 실행(`pnpm local`, docs/local-use.md)의 설정 결정. 파일과 프로세스를 다루지 않는 순수 함수만 두어 시험한다.
 * 실행은 scripts/local.ts가 한다.
 */
import { isAbsolute, join } from 'node:path'

/** 실사용 기본 포트. 앱이 이 포트, 서버가 다음 포트다. 데모·시험 포트(5304, 5308~5311, 5330대, 5340~5359)와 겹치지 않게 정했다. */
export const LOCAL_DEFAULT_PORT = 5370

/** 가짜 로그인 화면의 기본 sub(server src/routes/auth.ts). AI 사용자 목록을 따로 정하지 않으면 이 사람만 AI를 쓴다. */
export const LOCAL_DEFAULT_USER = 'dev-user'

export type LocalCommand = 'start' | 'backup' | 'reset' | 'help'

export interface LocalOptions {
  readonly command: LocalCommand
  /** 바깥으로 요청하지 않는 가짜 AI. 실제 데이터와 섞이지 않게 다른 데이터 폴더를 쓴다 */
  readonly fakeAi: boolean
  /** 같은 와이파이의 다른 기기에서 열 수 있게 앱을 모든 주소에 연다(위험, 문서 참고) */
  readonly lan: boolean
  readonly port: number
}

export class LocalUsageError extends Error {
  override name = 'LocalUsageError'
}

export function parseLocalArgs(argv: readonly string[]): LocalOptions {
  let command: LocalCommand = 'start'
  let fakeAi = false
  let lan = false
  let port = LOCAL_DEFAULT_PORT
  const rest = [...argv]
  // pnpm은 `pnpm local -- --lan`처럼 적으면 '--'를 그대로 넘긴다.
  while (rest.length > 0) {
    const arg = rest.shift()!
    if (arg === '--') continue
    if (arg === 'start' || arg === 'backup' || arg === 'reset' || arg === 'help') command = arg
    else if (arg === '--help' || arg === '-h') command = 'help'
    else if (arg === '--fake-ai') fakeAi = true
    else if (arg === '--lan') lan = true
    else if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg === '--port' ? rest.shift() : arg.slice('--port='.length)
      port = Number(value)
      if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new LocalUsageError('--port는 1024~65534 사이의 정수다(서버는 그다음 포트를 쓴다)')
    } else {
      throw new LocalUsageError(`모르는 인자: ${arg}`)
    }
  }
  if (lan && command !== 'start') throw new LocalUsageError('--lan은 시작할 때만 쓴다')
  return { command, fakeAi, lan, port }
}

export interface LocalPaths {
  /** DB, 이미지, 이미지 서명 열쇠, 기록 */
  readonly dataDir: string
  /** 백업과 초기화가 옮겨 둔 사본 */
  readonly backupsDir: string
  /** AI 키 등을 넣는 환경 파일(저장소 밖) */
  readonly envFile: string
}

/**
 * 데이터는 macOS 앱 데이터 자리(~/Library/Application Support)에 둔다. 저장소 밖이라 git과 worktree 정리에 휩쓸리지 않고,
 * iCloud로 동기화되는 문서·데스크톱 폴더가 아니며(SQLite WAL 파일이 동기화로 깨질 수 있다), Time Machine에는 들어간다.
 * 개발 서버의 기본 DB(~/.home-renderer/server-dev.sqlite)와도 섞이지 않는다.
 * HOME_RENDERER_LOCAL_DIR, HOME_RENDERER_LOCAL_ENV로 바꿀 수 있다(절대 경로). 시험이 쓴다.
 */
export function localPaths(env: Readonly<Record<string, string | undefined>>, home: string, options: { fakeAi: boolean }): LocalPaths {
  const override = env.HOME_RENDERER_LOCAL_DIR
  if (override !== undefined && !isAbsolute(override)) throw new LocalUsageError('HOME_RENDERER_LOCAL_DIR는 절대 경로여야 한다')
  const envOverride = env.HOME_RENDERER_LOCAL_ENV
  if (envOverride !== undefined && !isAbsolute(envOverride)) throw new LocalUsageError('HOME_RENDERER_LOCAL_ENV는 절대 경로여야 한다')
  const base = override ?? join(home, 'Library', 'Application Support', 'home-renderer-local')
  return {
    // 가짜 AI는 비용 장부와 결과를 남기므로 실제 데이터와 다른 폴더를 쓴다.
    dataDir: options.fakeAi ? `${base}-fake-ai` : base,
    backupsDir: `${base}-backups`,
    envFile: envOverride ?? join(home, '.secrets', 'home-renderer', 'local.env'),
  }
}

/** 환경 파일에서 받는 이름. 그 밖의 이름(듣는 주소, 로그인 방식 등)은 무시해 로컬 실행의 안전 설정을 바꾸지 못하게 한다. */
const ACCEPTED = new Set([
  'ANTHROPIC_API_KEY', 'HOME_RENDERER_AI_AUTH', 'HOME_RENDERER_AI_USERS', 'HOME_RENDERER_AI_MONTHLY_USD', 'HOME_RENDERER_AI_USER_MONTHLY_USD',
  'HOME_RENDERER_AI_PRICE_FILE', 'HOME_RENDERER_AI_KRW_PER_USD',
])
const accepted = (name: string) => ACCEPTED.has(name) || /^HOME_RENDERER_AI_MODEL_[A-Z_]+$/.test(name)

/**
 * 셸에서 물려받으면 안 되는 이름. 셸에 다른 용도의 ANTHROPIC_API_KEY나 ANTHROPIC_BASE_URL이 있어도 쓰지 않고,
 * 로컬 실행이 정한 HOME_RENDERER_* 설정을 셸 값이 덮지 않게 한다.
 */
const inheritedBlocked = (name: string) => /^(ANTHROPIC_|HOME_RENDERER_|GOOGLE_CLIENT_)/.test(name)

export interface LocalPlanInput {
  readonly options: LocalOptions
  readonly paths: LocalPaths
  /** 셸 환경(process.env) */
  readonly env: Readonly<Record<string, string | undefined>>
  /** 환경 파일 내용. 파일이 없으면 null */
  readonly envFile: Readonly<Record<string, string>> | null
  /** 이미지 주소 서명 열쇠(base64url). 데이터 폴더에 두어 다시 시작해도 이미지 주소가 유지된다 */
  readonly imageKey: string
  /** --lan일 때 다른 기기가 열 이 컴퓨터의 주소(IPv4) */
  readonly lanAddress?: string | null
}

export interface LocalPlan {
  readonly appPort: number
  readonly serverPort: number
  /** 브라우저로 열 주소 */
  readonly appOrigin: string
  /** 서버가 듣는 주소(늘 루프백) */
  readonly serverOrigin: string
  readonly serverEnv: Record<string, string>
  readonly appEnv: Record<string, string>
  /** sign-in: 키 대신 `ant auth login` 로그인 자격(HOME_RENDERER_AI_AUTH=sign-in) */
  readonly ai: { readonly mode: 'on' | 'sign-in' | 'off' | 'fake'; readonly users: readonly string[] }
  /** 환경 파일에 있었지만 받지 않은 이름(값은 담지 않는다) */
  readonly ignoredKeys: readonly string[]
}

export function planLocal(input: LocalPlanInput): LocalPlan {
  const { options, paths } = input
  const appPort = options.port
  const serverPort = options.port + 1
  if (options.lan && !input.lanAddress) throw new LocalUsageError('--lan: 이 컴퓨터의 와이파이 주소(IPv4)를 찾지 못했다')
  const appOrigin = options.lan ? `http://${input.lanAddress}:${appPort}` : `http://localhost:${appPort}`
  const serverOrigin = `http://127.0.0.1:${serverPort}`

  const base: Record<string, string> = {}
  for (const [name, value] of Object.entries(input.env)) {
    if (value !== undefined && !inheritedBlocked(name)) base[name] = value
  }

  const fromFile: Record<string, string> = {}
  const ignoredKeys: string[] = []
  for (const [name, value] of Object.entries(input.envFile ?? {})) {
    if (accepted(name)) fromFile[name] = value
    else ignoredKeys.push(name)
  }
  const hasKey = Boolean(fromFile.ANTHROPIC_API_KEY?.trim())
  // 키와 함께 적었거나 값이 틀리면 서버가 설정 오류로 멈추고 그 문장을 보인다. 여기서는 화면 표시만 정한다.
  const signIn = fromFile.HOME_RENDERER_AI_AUTH?.trim() === 'sign-in'
  const users = (fromFile.HOME_RENDERER_AI_USERS ?? LOCAL_DEFAULT_USER).split(',').map((s) => s.trim()).filter(Boolean)
  const mode = options.fakeAi ? 'fake' : signIn ? 'sign-in' : hasKey ? 'on' : 'off'
  // 가짜 AI에는 키도 로그인 자격 설정도 넘기지 않는다(서버도 가짜일 때 보지 않지만, 쓰지 않을 자격은 프로세스에 두지 않는다).
  const aiEnv = { ...fromFile }
  if (options.fakeAi) {
    delete aiEnv.ANTHROPIC_API_KEY
    delete aiEnv.HOME_RENDERER_AI_AUTH
  }

  const serverEnv: Record<string, string> = {
    ...base,
    ...aiEnv,
    HOME_RENDERER_AI_USERS: users.join(','),
    // 가짜 로그인은 개발 설정에서만, 루프백에 묶을 때만 켜진다(server config.ts). 서버는 늘 127.0.0.1에서만 듣는다.
    HOME_RENDERER_ENV: 'development',
    HOME_RENDERER_LOGIN: 'fake',
    HOME_RENDERER_HOST: '127.0.0.1',
    HOME_RENDERER_PORT: String(serverPort),
    // 브라우저는 앱 주소만 본다. 서버 경로(/api, /auth, /mcp)는 앱의 프록시가 넘긴다.
    HOME_RENDERER_PUBLIC_ORIGIN: appOrigin,
    HOME_RENDERER_APP_ORIGIN: appOrigin,
    HOME_RENDERER_DB: join(paths.dataDir, 'db.sqlite'),
    HOME_RENDERER_IMAGE_DIR: join(paths.dataDir, 'images'),
    HOME_RENDERER_IMAGE_KEY: input.imageKey,
    ...(options.fakeAi ? { HOME_RENDERER_AI_FAKE: '1' } : {}),
  }
  const appEnv: Record<string, string> = {
    ...base,
    PORT: String(appPort),
    HOME_RENDERER_SERVER: serverOrigin,
  }
  return { appPort, serverPort, appOrigin, serverOrigin, serverEnv, appEnv, ai: { mode, users }, ignoredKeys: ignoredKeys.sort() }
}

/** 화면에 보일 AI 상태 한 줄. 키 값은 넣지 않는다 */
export function describeAi(plan: LocalPlan, envFile: { path: string; found: boolean }): string {
  if (plan.ai.mode === 'fake') return 'AI: 가짜(바깥으로 요청하지 않음, 비용 없음). 데이터는 실제와 다른 폴더'
  if (plan.ai.mode === 'off') return `AI: 꺼짐(${envFile.found ? '환경 파일에 ANTHROPIC_API_KEY나 HOME_RENDERER_AI_AUTH=sign-in이 없음' : `환경 파일 없음: ${envFile.path}`})`
  if (plan.ai.mode === 'sign-in') return `AI: 켜짐(실제 Claude API, 유료, ant auth login 로그인 자격). 쓸 수 있는 로그인 sub: ${plan.ai.users.join(', ')}`
  return `AI: 켜짐(실제 Claude API, 유료). 쓸 수 있는 로그인 sub: ${plan.ai.users.join(', ')}`
}
