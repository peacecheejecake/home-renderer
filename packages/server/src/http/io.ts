import type { IncomingMessage } from 'node:http'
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

export async function readBody(req: IncomingMessage, limit = BODY_LIMIT): Promise<Buffer> {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, 'TOO_LARGE')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, 'TOO_LARGE')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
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

/** 요청 제한의 열쇠가 되는 주소. 프록시를 믿을 때만 X-Forwarded-For의 첫 값을 쓴다. */
export function clientAddress(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for']
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim()
    if (first) return first
  }
  return req.socket.remoteAddress ?? 'unknown'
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
