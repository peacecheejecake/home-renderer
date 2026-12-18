import type { Action, Role } from '@home-renderer/sharing'
import { ACTIONS } from '@home-renderer/sharing'
import type { IncomingMessage } from 'node:http'
import type { LinkPass, Principal } from '../access.ts'
import type { Session, User } from '../store.ts'

/**
 * 경로마다 반드시 적는 권한 선언(계획 2.11: 모든 경로가 공통 권한 함수를 거친다).
 * - public: 누구나. 로그인 시작과 콜백처럼 로그인 전에 써야 하는 것만
 * - signedIn: 로그인한 사람. 공간에 매이지 않는 것(내 정보, 내 공간 목록, 공간 만들기)
 * - space: 경로의 :spaceId 공간에서 action을 할 수 있는 사람. sharing의 allows로 판정한다
 */
export type Access =
  | { kind: 'public' }
  | { kind: 'signedIn' }
  | { kind: 'space'; action: Action }

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

export interface RequestContext {
  req: IncomingMessage
  url: URL
  params: Readonly<Record<string, string>>
  principal: Principal
  /** 로그인했으면 그 세션과 사람 */
  session: Session | null
  user: User | null
  /** space 경로에서 판정한 역할 */
  role: Role | null
  /** space 경로를 읽기 링크로 허용했으면 그 링크(M3-11). 응답에서 링크가 고르지 않은 내용을 빼는 데 쓴다 */
  link: LinkPass | null
  /** 본문을 JSON으로 읽는다. 크기, 형식이 잘못되면 HttpError를 던진다. */
  json(): Promise<unknown>
  /** 본문을 application/x-www-form-urlencoded로 읽는다. */
  form(): Promise<URLSearchParams>
}

export interface Reply {
  status: number
  json?: unknown
  html?: string
  /** 그대로 보낼 바이트(이미지). Content-Type은 headers에 넣는다. */
  body?: Uint8Array
  /** 303으로 보낸다. 늘 서버가 만든 주소만 넣는다. */
  redirect?: string
  cookies?: string[]
  headers?: Record<string, string>
}

export interface Route {
  method: Method
  /** '/api/spaces/:spaceId'처럼 쓴다. space 권한이면 :spaceId가 있어야 한다. */
  path: string
  access: Access
  handler(ctx: RequestContext): Promise<Reply> | Reply
}

/** WebSocket 경로. 업그레이드 때 Origin, 세션, 권한을 확인한다. 공간에 매인 것만 둔다. */
export interface LiveRoute {
  path: string
  access: { kind: 'space'; action: Action }
}

export class HttpError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

/** 경로 변수는 id 형식만 받는다. 다른 값은 없는 경로와 같게 404다. */
const PARAM = /^[A-Za-z0-9_-]{1,64}$/

interface Compiled<T> {
  value: T
  segments: string[]
}

function compile(path: string): string[] {
  if (!path.startsWith('/') || path.includes('//') || (path.length > 1 && path.endsWith('/'))) {
    throw new Error(`경로 형식이 잘못되었다: ${path}`)
  }
  return path.split('/').slice(1)
}

/** 권한 선언을 확인한다. 선언이 없거나 잘못된 경로는 등록 자체가 실패한다. */
export function checkAccess(path: string, access: Access | undefined): void {
  if (!access || typeof access !== 'object') throw new Error(`권한 선언이 없다: ${path}`)
  if (access.kind === 'space') {
    if (!(ACTIONS as readonly string[]).includes(access.action)) throw new Error(`알 수 없는 동작: ${path}`)
    if (!compile(path).includes(':spaceId')) throw new Error(`space 권한 경로에 :spaceId가 없다: ${path}`)
  } else if (access.kind !== 'public' && access.kind !== 'signedIn') {
    throw new Error(`알 수 없는 권한 선언: ${path}`)
  }
}

export class Router<T extends { path: string }> {
  readonly #entries: Compiled<T>[] = []

  readonly key: (value: T) => string

  constructor(key: (value: T) => string) {
    this.key = key
  }

  add(value: T): void {
    const segments = compile(value.path)
    if (this.#entries.some((e) => this.key(e.value) === this.key(value))) throw new Error(`경로가 겹친다: ${this.key(value)}`)
    this.#entries.push({ value, segments })
  }

  get all(): T[] {
    return this.#entries.map((e) => e.value)
  }

  /** filter가 참인 것 중 경로가 맞는 첫 항목 */
  match(pathname: string, filter: (value: T) => boolean = () => true): { value: T; params: Record<string, string> } | null {
    const parts = pathname.split('/').slice(1)
    for (const entry of this.#entries) {
      if (!filter(entry.value) || entry.segments.length !== parts.length) continue
      const params: Record<string, string> = {}
      let ok = true
      for (let i = 0; i < parts.length && ok; i++) {
        const segment = entry.segments[i]!
        const part = parts[i]!
        if (segment.startsWith(':')) {
          if (PARAM.test(part)) params[segment.slice(1)] = part
          else ok = false
        } else if (segment !== part) {
          ok = false
        }
      }
      if (ok) return { value: entry.value, params }
    }
    return null
  }
}
