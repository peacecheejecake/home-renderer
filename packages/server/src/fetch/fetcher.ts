import { lookup } from 'node:dns/promises'
import { request, type IncomingMessage } from 'node:http'
import { connect as netConnect, isIP, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import type { Transform } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { EMPTY_DENY_LIST, isDeniedAddress, isInternalHostname, isPublicAddress, literalAddress, type AddressDenyList } from './address.ts'

/**
 * 바깥 주소를 안전하게 가져오기(계획 M4 2.9). 상품 주소 가져오기(M4-12)만 쓴다.
 * - http는 포트 80, https는 443만 받는다. 주소 안의 사용자 정보는 거절한다.
 * - 이름을 직접 풀어 모든 답이 바깥 주소일 때만, 검사한 그 주소로 연결한다(DNS 재바인딩 방지). 연결은 이 모듈이 직접 만든다.
 * - 넘겨주기는 직접 따라가며 매번 같은 검사를 한다.
 * - 받는 크기는 전송된 바이트와 압축을 푼 바이트 모두 한도를 둔다. 시간 한도는 이름 풀기부터 마지막 바이트까지 전체다.
 * - 쿠키와 인증 머리글을 보내지 않고, 자기 이름을 밝히는 User-Agent를 쓴다. 환경의 프록시 설정도 쓰지 않는다.
 * 이 모듈은 기록을 남기지 않는다. 주소와 응답 내용은 부르는 쪽도 기록하지 않는다(도메인과 결과 코드만).
 */

export type Resolver = (hostname: string) => Promise<readonly { address: string; family: number }[]>

export const systemResolver: Resolver = (hostname) => lookup(hostname, { all: true, verbatim: true })

export type FetchFailure =
  /** 주소 형식이 틀렸다 */
  | 'BAD_URL'
  /** http·https가 아니다 */
  | 'SCHEME'
  /** 80·443이 아닌 포트 */
  | 'PORT'
  /** 주소에 사용자 정보가 있다 */
  | 'USERINFO'
  /** 내부망, 루프백, 메타데이터 같은 바깥이 아닌 주소(이름이나 이름을 푼 결과) */
  | 'ADDRESS'
  /** 이름을 풀지 못했다 */
  | 'DNS'
  /** 연결하지 못했거나 도중에 끊겼다 */
  | 'CONNECT'
  /** 넘겨주기가 한도를 넘었거나 주소가 없다 */
  | 'REDIRECT'
  /** 크기 한도를 넘었다(압축을 푼 크기 포함) */
  | 'TOO_LARGE'
  /** 시간 한도를 넘었다 */
  | 'TIMEOUT'
  /** 압축을 풀 수 없거나 모르는 압축 방식이다 */
  | 'DECODE'

export class FetchRefused extends Error {
  readonly code: FetchFailure
  constructor(code: FetchFailure) {
    super(code)
    this.name = 'FetchRefused'
    this.code = code
  }
}

export interface FetchLimits {
  /** 본문 최대 바이트(전송된 것과 압축을 푼 것 각각) */
  maxBytes: number
  /** 이름 풀기부터 본문 끝까지의 전체 시간 */
  timeoutMs: number
  /** 따라갈 넘겨주기 수 */
  maxRedirects: number
}

/** 페이지 한도(계획 2.9: 본문 3MB, 전체 10초, 넘겨주기 3번) */
export const PAGE_LIMITS: FetchLimits = { maxBytes: 3 * 1024 * 1024, timeoutMs: 10_000, maxRedirects: 3 }
/** robots.txt 한도. RFC 9309는 500KiB 이상을 읽으라고 하지만 넘으면 거기까지만 본다. */
export const ROBOTS_LIMITS: FetchLimits = { maxBytes: 512 * 1024, timeoutMs: 5_000, maxRedirects: 3 }
/** 이미지 하나의 한도 */
export const IMAGE_LIMITS: FetchLimits = { maxBytes: 8 * 1024 * 1024, timeoutMs: 10_000, maxRedirects: 3 }

export interface FetchedResponse {
  /** 마지막으로 요청한 주소(넘겨준 뒤) */
  url: URL
  status: number
  /** Content-Type의 미디어 타입(소문자, 매개변수 뺌) */
  type: string
  /** Content-Type의 charset(소문자) */
  charset: string | null
  /** 압축을 푼 본문 */
  body: Buffer
}

export interface SafeFetcherOptions {
  resolve?: Resolver
  /** 공인 주소라도 거절할 주소(HOME_RENDERER_FETCH_DENY). 주소 글, 이름 풀기의 답, 넘겨준 곳 모두에 적용한다. */
  deny?: AddressDenyList
  /**
   * 시험 전용: 검사를 통과한 주소 대신 실제로 연결할 곳. 검사는 그대로 한 뒤 연결만 이 기기의 가짜 서버로 돌린다.
   * 운영 설정에서는 주지 않는다(main.ts).
   */
  dial?: (target: { address: string; port: number; hostname: string }) => { host: string; port: number }
  /** 시험 전용: https 가짜 서버의 인증서를 믿게 한다 */
  ca?: string | Buffer
  userAgent?: string
}

/** robots.txt에서 찾을 이름과 같은 낱말로 시작한다(RFC 9309의 product token). */
export const ROBOT_NAME = 'home-renderer'
export const DEFAULT_USER_AGENT = `${ROBOT_NAME}/1.0 (+product link preview; one page per user request)`

const REDIRECTS = new Set([301, 302, 303, 307, 308])

export interface CheckedUrl {
  url: URL
  hostname: string
  port: number
  tls: boolean
}

/** 주소 형식 검사(이름 풀기 전). 통과하지 못하면 FetchRefused */
export function checkUrl(input: string | URL): CheckedUrl {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new FetchRefused('BAD_URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new FetchRefused('SCHEME')
  if (url.username !== '' || url.password !== '') throw new FetchRefused('USERINFO')
  const tls = url.protocol === 'https:'
  const port = url.port === '' ? (tls ? 443 : 80) : Number(url.port)
  // https는 443, http는 80만. 다른 조합(https의 80 등)은 거절한다.
  if (port !== (tls ? 443 : 80)) throw new FetchRefused('PORT')
  const hostname = url.hostname
  if (hostname === '' || hostname.length > 253) throw new FetchRefused('BAD_URL')
  const literal = literalAddress(hostname)
  if (literal !== null) {
    if (!isPublicAddress(literal)) throw new FetchRefused('ADDRESS')
  } else if (isInternalHostname(hostname)) {
    throw new FetchRefused('ADDRESS')
  }
  url.hash = ''
  return { url, hostname, port, tls }
}

export interface FetchHooks {
  /** 요청마다(넘겨준 곳 포함) 연결하기 전에 부른다. 던지면 그 요청을 보내지 않는다(robots.txt 확인). */
  beforeRequest?: (url: URL) => Promise<void>
}

export interface SafeFetcher {
  /** 주소 하나를 가져온다. 2xx가 아닌 응답도 돌려준다(부르는 쪽이 403 등을 판단). 넘겨주기는 따라간다. */
  get(url: string | URL, accept: string, limits: FetchLimits, hooks?: FetchHooks): Promise<FetchedResponse>
}

function contentType(res: IncomingMessage): { type: string; charset: string | null } {
  const value = String(res.headers['content-type'] ?? '')
  const [type = '', ...params] = value.split(';')
  let charset: string | null = null
  for (const p of params) {
    const [k, v] = p.split('=')
    if (k?.trim().toLowerCase() === 'charset' && v) charset = v.trim().replace(/^"|"$/g, '').toLowerCase()
  }
  return { type: type.trim().toLowerCase(), charset }
}

function decoderFor(encoding: string): Transform | null | 'unknown' {
  switch (encoding) {
    case '':
    case 'identity':
      return null
    case 'gzip':
    case 'x-gzip':
      return createGunzip()
    case 'deflate':
      return createInflate()
    case 'br':
      return createBrotliDecompress()
    default:
      return 'unknown'
  }
}

export function createSafeFetcher(options: SafeFetcherOptions = {}): SafeFetcher {
  const resolve = options.resolve ?? systemResolver
  const deny = options.deny ?? EMPTY_DENY_LIST
  const allowed = (address: string) => isPublicAddress(address) && !isDeniedAddress(address, deny)
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT

  /** 이름을 풀어 검사한다. 답 가운데 하나라도 바깥이 아니면 거절한다(섞인 답으로 내부를 고르게 하는 것을 막는다). */
  async function addressOf(checked: CheckedUrl): Promise<string> {
    const literal = literalAddress(checked.hostname)
    if (literal !== null) {
      if (!allowed(literal)) throw new FetchRefused('ADDRESS')
      return literal
    }
    let answers: readonly { address: string; family: number }[]
    try {
      answers = await resolve(checked.hostname)
    } catch {
      throw new FetchRefused('DNS')
    }
    if (answers.length === 0) throw new FetchRefused('DNS')
    if (answers.some((a) => !allowed(a.address))) throw new FetchRefused('ADDRESS')
    return answers[0]!.address
  }

  /** 검사한 주소로 한 번 요청한다. 응답 머리글까지 받은 상태로 돌려준다. */
  function send(checked: CheckedUrl, address: string, accept: string, track: (destroy: () => void) => void): Promise<IncomingMessage> {
    const target = options.dial?.({ address, port: checked.port, hostname: checked.hostname }) ?? { host: address, port: checked.port }
    // scheme의 기본 포트만 받으므로 URL.host에는 포트가 붙지 않는다.
    const host = checked.url.host
    return new Promise((resolvePromise, reject) => {
      const req = request({
        method: 'GET',
        path: `${checked.url.pathname}${checked.url.search}`,
        setHost: false,
        headers: {
          host,
          'user-agent': userAgent,
          accept,
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'ko,en;q=0.8',
        },
        createConnection: (): Socket => {
          if (!checked.tls) return netConnect({ host: target.host, port: target.port })
          return tlsConnect({
            host: target.host,
            port: target.port,
            // 인증서는 사용자가 준 이름으로 확인한다. 이름이 IP면 SNI를 보내지 않고 IP로 확인한다.
            ...(isIP(checked.hostname.replace(/^\[|\]$/g, '')) ? {} : { servername: checked.hostname }),
            ALPNProtocols: ['http/1.1'],
            ...(options.ca ? { ca: options.ca } : {}),
          })
        },
      })
      track(() => req.destroy())
      req.once('response', resolvePromise)
      req.once('error', () => reject(new FetchRefused('CONNECT')))
      req.end()
    })
  }

  function readBody(res: IncomingMessage, limit: number, track: (destroy: () => void) => void): Promise<Buffer> {
    const declared = Number(res.headers['content-length'])
    if (Number.isFinite(declared) && declared > limit) {
      res.destroy()
      return Promise.reject(new FetchRefused('TOO_LARGE'))
    }
    const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase()
    const decoder = decoderFor(encoding)
    if (decoder === 'unknown') {
      res.destroy()
      return Promise.reject(new FetchRefused('DECODE'))
    }
    return new Promise((resolvePromise, reject) => {
      const chunks: Buffer[] = []
      let raw = 0
      let decoded = 0
      let done = false
      const stop = (error: FetchRefused | null) => {
        if (done) return
        done = true
        res.destroy()
        decoder?.destroy()
        if (error) reject(error)
        else resolvePromise(Buffer.concat(chunks))
      }
      track(() => stop(new FetchRefused('TIMEOUT')))
      const take = (chunk: Buffer) => {
        decoded += chunk.length
        if (decoded > limit) return stop(new FetchRefused('TOO_LARGE'))
        chunks.push(chunk)
      }
      res.on('data', (chunk: Buffer) => {
        raw += chunk.length
        if (raw > limit) return stop(new FetchRefused('TOO_LARGE'))
        if (decoder) decoder.write(chunk)
        else take(chunk)
      })
      res.once('error', () => stop(new FetchRefused('CONNECT')))
      res.once('aborted', () => stop(new FetchRefused('CONNECT')))
      if (decoder) {
        decoder.on('data', take)
        decoder.once('error', () => stop(new FetchRefused('DECODE')))
        decoder.once('end', () => stop(null))
        res.once('end', () => decoder.end())
      } else {
        res.once('end', () => stop(null))
      }
    })
  }

  return {
    async get(input, accept, limits, hooks = {}) {
      let destroy: (() => void) | null = null
      let expired = false
      // 시간이 지난 뒤에는 새 연결을 만들지 않는다(이름 풀기가 늦게 끝나도).
      const track = (fn: () => void) => {
        if (expired) fn()
        destroy = fn
      }
      let timer: NodeJS.Timeout | undefined
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true
          reject(new FetchRefused('TIMEOUT'))
          destroy?.()
        }, limits.timeoutMs)
      })
      const run = async (): Promise<FetchedResponse> => {
        let checked = checkUrl(input)
        for (let hop = 0; ; hop++) {
          await hooks.beforeRequest?.(checked.url)
          if (expired) throw new FetchRefused('TIMEOUT')
          const address = await addressOf(checked)
          if (expired) throw new FetchRefused('TIMEOUT')
          const res = await send(checked, address, accept, track)
          const status = res.statusCode ?? 0
          if (REDIRECTS.has(status)) {
            const location = res.headers.location
            res.destroy()
            if (!location || hop >= limits.maxRedirects) throw new FetchRefused('REDIRECT')
            let next: URL
            try {
              next = new URL(location, checked.url)
            } catch {
              throw new FetchRefused('REDIRECT')
            }
            // 넘겨준 곳도 처음과 같은 검사를 한다(형식, 포트, 사용자 정보, 이름, 주소).
            checked = checkUrl(next)
            continue
          }
          const body = await readBody(res, limits.maxBytes, track)
          return { url: checked.url, status, ...contentType(res), body }
        }
      }
      const pending = run()
      try {
        return await Promise.race([pending, deadline])
      } finally {
        clearTimeout(timer)
        // 시간이 지나 끝난 경우 뒤늦은 거절이 처리되지 않은 채 남지 않게 한다.
        pending.catch(() => {})
        deadline.catch(() => {})
      }
    },
  }
}
