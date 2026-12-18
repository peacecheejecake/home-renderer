import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import { HttpError } from './router.ts'

/** API 요청 본문의 최대 크기(byte). 이 단계의 경로는 이름, 역할 정도만 받는다. */
export const BODY_LIMIT = 16 * 1024

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>()
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const name = part.slice(0, index).trim()
    // 같은 이름이 둘이면 첫 것을 쓴다. 브라우저는 더 구체적인 경로의 쿠키를 먼저 보낸다.
    if (name && !cookies.has(name)) cookies.set(name, part.slice(index + 1).trim())
  }
  return cookies
}

export interface CookieOptions {
  secure: boolean
  /** 초. 0이면 지운다. 없으면 브라우저를 닫을 때까지 */
  maxAge?: number
}

/** 스크립트가 읽을 수 없고(HttpOnly), 다른 사이트에서 보낸 쓰기 요청에는 붙지 않는(SameSite=Lax) 쿠키 */
export function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax']
  if (options.secure) parts.push('Secure')
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`)
  return parts.join('; ')
}

/** 본문을 받는 시간 제한. idleMs 동안 자료가 오지 않거나 totalMs 안에 다 오지 않으면 408로 끊는다. */
export interface BodyTiming {
  idleMs: number
  totalMs: number
}

/**
 * 큰 본문 경로(집 옮기기, 메모 가져오기, 이미지 업로드)의 시간 제한. 이 경로들은 동시에 받는 자리가 적어서,
 * 느리게 보내는 연결이 자리를 오래 잡으면 다른 사람이 쓰지 못한다. 32MB도 약 2Mbps 망에서 3분 안에 보낸다.
 */
export const BIG_BODY_TIMING: BodyTiming = { idleMs: 15_000, totalMs: 180_000 }

export async function readBody(req: IncomingMessage, limit = BODY_LIMIT, timing?: BodyTiming): Promise<Buffer> {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, 'TOO_LARGE')
  if (timing === undefined) {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > limit) throw new HttpError(413, 'TOO_LARGE')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let idle: NodeJS.Timeout | undefined
    const fail = (error: unknown) => {
      cleanup()
      reject(error)
    }
    const timedOut = () => {
      fail(new HttpError(408, 'TIMEOUT'))
      // 남은 본문을 기다리지 않는다. 408 응답을 보낼 틈을 둔 뒤 연결을 끊는다.
      setTimeout(() => req.destroy(), 1000).unref()
    }
    const total = setTimeout(timedOut, timing.totalMs)
    const restartIdle = () => {
      clearTimeout(idle)
      idle = setTimeout(timedOut, timing.idleMs)
    }
    const onData = (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) return fail(new HttpError(413, 'TOO_LARGE'))
      chunks.push(chunk)
      restartIdle()
    }
    const onEnd = () => {
      cleanup()
      resolve(Buffer.concat(chunks))
    }
    const onError = (error: Error) => fail(error)
    // 보내는 쪽이 끊으면 'end' 없이 닫힌다. 자리를 바로 놓는다.
    const onClose = () => fail(new HttpError(400, 'ABORTED'))
    function cleanup() {
      clearTimeout(total)
      clearTimeout(idle)
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('close', onClose)
      req.pause()
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('close', onClose)
    restartIdle()
  })
}

/**
 * 큰 본문 경로(집 옮기기의 첫 장면 16MB, 메모 가져오기 32MB)의 기본 동시 수. JSON은 읽은 뒤 풀면 본문보다 몇 배 커지므로
 * 서버 전체로 4개까지만 받는다. 한 사람이 두 탭에서 하는 정도는 받는다.
 */
export const BIG_BODY_SLOTS = { perUser: 2, total: 4 } as const

/**
 * 큰 본문을 받는 요청의 동시 수. 본문을 끝까지 메모리에 모은 뒤 검사하므로 사람마다, 서버 전체로 동시에 받는 수를 묶는다.
 * 자리가 없으면 본문을 읽지 않고 429로 거절한다.
 */
export class BodySlots {
  readonly #byUser = new Map<string, number>()
  #total = 0
  readonly perUser: number
  readonly total: number

  constructor(perUser: number, total: number) {
    this.perUser = perUser
    this.total = total
  }

  /** 지금 잡힌 자리 수 */
  get inUse(): number {
    return this.#total
  }

  /** 자리가 있으면 잡고 놓는 함수를 돌려준다. 없으면 null */
  acquire(key: string): (() => void) | null {
    const mine = this.#byUser.get(key) ?? 0
    if (mine >= this.perUser || this.#total >= this.total) return null
    this.#byUser.set(key, mine + 1)
    this.#total++
    let released = false
    return () => {
      if (released) return
      released = true
      this.#total--
      const left = (this.#byUser.get(key) ?? 1) - 1
      if (left === 0) this.#byUser.delete(key)
      else this.#byUser.set(key, left)
    }
  }
}

const mediaType = (req: IncomingMessage) => (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()

export async function readJson(req: IncomingMessage): Promise<unknown> {
  if (mediaType(req) !== 'application/json') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
  const body = await readBody(req)
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw new HttpError(400, 'MALFORMED')
  }
}

export async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  if (mediaType(req) !== 'application/x-www-form-urlencoded') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
  return new URLSearchParams((await readBody(req)).toString('utf8'))
}

/**
 * 앞단 프록시를 얼마나 믿을지(HOME_RENDERER_TRUST_PROXY).
 * - false: 믿지 않는다. 연결한 쪽의 주소를 쓴다
 * - 수 N: 서버 앞에 프록시가 N단 있다. X-Forwarded-For의 오른쪽에서 N번째 값을 쓴다
 * - 'cloudflare': Cloudflare Tunnel 뒤다. CF-Connecting-IP만 쓴다
 */
export type TrustProxy = false | number | 'cloudflare'

/**
 * 요청 제한의 열쇠가 되는 주소.
 * X-Forwarded-For의 왼쪽 값은 요청한 쪽이 마음대로 적을 수 있다. 프록시마다 자기에게 연결한 쪽의 주소를 오른쪽 끝에
 * 붙이므로, 믿는 프록시가 N단이면 오른쪽에서 N번째 값이 마지막으로 믿을 수 있는 주소다. 값이 N개보다 적으면
 * 앞쪽 프록시를 거치지 않은 요청이라 가장 왼쪽 값(가장 가까운 믿는 프록시가 붙인 값)을 쓴다.
 * 'cloudflare'는 cloudflared가 넣는 CF-Connecting-IP만 본다. 이때 서버는 cloudflared만 닿는 주소(루프백)에 묶어야 한다.
 * 주소 형식이 아니면 연결한 쪽의 주소를 쓴다.
 */
export function clientAddress(req: IncomingMessage, trustProxy: TrustProxy): string {
  const socket = req.socket.remoteAddress ?? 'unknown'
  if (trustProxy === 'cloudflare') {
    const value = req.headers['cf-connecting-ip']
    const address = (Array.isArray(value) ? value.join(',') : value)?.trim()
    return address && isIP(address) ? address : socket
  }
  if (typeof trustProxy === 'number' && trustProxy >= 1) {
    const value = req.headers['x-forwarded-for']
    const entries = (Array.isArray(value) ? value.join(',') : value ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    if (entries.length === 0) return socket
    const address = entries[Math.max(0, entries.length - trustProxy)]!
    return isIP(address) ? address : socket
  }
  return socket
}

const LOOPBACK = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/

/** 이 기기 안에서 연결한 요청인지. 서버를 LAN 주소에 묶었을 때 자기 주소로 부른 연결도 이 기기 안이다. */
export function fromThisMachine(req: IncomingMessage): boolean {
  const remote = req.socket.remoteAddress ?? ''
  return LOOPBACK.test(remote) || (remote !== '' && remote === req.socket.localAddress)
}

/** 앞단 프록시(Caddy, cloudflared)가 붙이는 머리글. 프록시는 이 머리글을 붙이므로 요청한 쪽이 지울 수 없다. */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'cf-visitor', 'cf-ray']

/**
 * 프록시를 거치지 않고 이 기기 안에서 바로 부른 요청인지(배포의 건강 확인, 운영자의 curl).
 * 같은 기기의 프록시가 넘긴 바깥 요청도 루프백에서 오므로 주소만으로는 가를 수 없어 프록시 머리글이 없는지도 본다.
 */
export function directLocal(req: IncomingMessage): boolean {
  return fromThisMachine(req) && PROXY_HEADERS.every((name) => req.headers[name] === undefined)
}

/** 열쇠마다 시간 창 안의 횟수를 센다. 서버 하나라 메모리로 충분하다. */
export class RateLimiter {
  readonly #hits = new Map<string, { start: number; count: number }>()

  readonly limit: number
  readonly windowMs: number
  readonly now: () => number

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit
    this.windowMs = windowMs
    this.now = now
  }

  /** 이번 요청을 받아도 되면 true */
  hit(key: string): boolean {
    const t = this.now()
    if (this.#hits.size > 10_000) {
      for (const [k, v] of this.#hits) if (t - v.start >= this.windowMs) this.#hits.delete(k)
    }
    const entry = this.#hits.get(key)
    if (!entry || t - entry.start >= this.windowMs) {
      this.#hits.set(key, { start: t, count: 1 })
      return true
    }
    entry.count++
    return entry.count <= this.limit
  }
}

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!
))
