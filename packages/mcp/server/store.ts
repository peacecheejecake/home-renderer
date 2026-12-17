import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** 앱은 브라우저나 주소(localhost, 127.0.0.1)마다 따로 짝짓는다. 넘으면 오래된 것부터 버린다. */
const MAX_APPS = 10

const digest = (value: string) => createHash('sha256').update(value).digest()
const isSame = (a: string, b: string) => timingSafeEqual(digest(a), digest(b))
const secret = () => randomBytes(32).toString('base64url')

/** 시험은 반드시 HOME_RENDERER_CONFIG_DIR로 다른 폴더를 쓴다. 이 폴더는 다른 사용자가 열 수 없게 바꾼다. */
export const configDir = (env: NodeJS.ProcessEnv = process.env) =>
  resolve(env.HOME_RENDERER_CONFIG_DIR || join(homedir(), '.config', 'home-renderer'))

/**
 * 에이전트의 토큰과 짝지은 앱. 쓸 때마다 파일에서 읽으므로, 다른 터미널에서 새로 만들거나 지운 것이 바로 통한다.
 */
export class Store {
  readonly #dir: string
  /**
   * 에이전트가 보낼 헤더를 JSON으로 담은 파일. Claude Code의 headersHelper와 Codex의 http_headers_helper가 이 형식을 그대로 읽어서,
   * 토큰을 명령이나 설정에 적지 않아도 되고 새로 만든 뒤에 다시 등록하지 않아도 된다.
   */
  readonly headersFile: string
  readonly #appsFile: string

  constructor(dir = configDir()) {
    this.#dir = dir
    this.headersFile = join(dir, 'agent-headers.json')
    this.#appsFile = join(dir, 'apps.json')
  }

  /** 폴더와 토큰을 준비한다. 이미 있으면 권한만 바로잡는다. */
  prepare() {
    this.#openDir()
    for (const file of [this.headersFile, this.#appsFile]) if (existsSync(file)) chmodSync(file, 0o600)
    if (this.#token() === null) this.newToken()
  }

  newToken() { this.#write(this.headersFile, { Authorization: `Bearer ${secret()}` }) }

  isToken(authorization: string | undefined): boolean {
    const token = this.#token()
    const sent = /^Bearer +([^ ]+)$/i.exec(authorization ?? '')?.[1]
    return token !== null && sent !== undefined && isSame(sent, token)
  }

  get hasApps(): boolean { return this.#apps().length > 0 }

  /** 앱의 자격을 새로 만든다. 파일에는 해시만 둔다. */
  addApp(): string {
    const credential = secret()
    this.#write(this.#appsFile, [...this.#apps(), digest(credential).toString('hex')].slice(-MAX_APPS))
    return credential
  }

  isApp(credential: string): boolean {
    const sent = digest(credential)
    return this.#apps().some((hash) => timingSafeEqual(Buffer.from(hash, 'hex'), sent))
  }

  forgetApps() { rmSync(this.#appsFile, { force: true }) }

  #token(): string | null {
    const headers = read(this.headersFile) as { Authorization?: unknown } | null
    return typeof headers?.Authorization === 'string' ? /^Bearer ([\w-]{43})$/.exec(headers.Authorization)?.[1] ?? null : null
  }

  #apps(): string[] {
    const apps = read(this.#appsFile)
    return Array.isArray(apps) ? apps.filter((hash): hash is string => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)) : []
  }

  #openDir() {
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 })
    chmodSync(this.#dir, 0o700)
  }

  /** 다 쓴 파일로 한 번에 바꾼다. 쓰는 도중에 읽는 쪽이 반쪽을 보지 않게 한다. */
  #write(file: string, value: unknown) {
    this.#openDir()
    const temporary = `${file}.${randomBytes(6).toString('hex')}`
    try {
      writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' })
      renameSync(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
}

/** 없거나 읽을 수 없거나 망가진 파일은 없는 것으로 본다. 그러면 아무도 접속할 수 없다. */
function read(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
