import {
  hasProductMetadata, pageText, productPageDrafts, readProductPage,
  type ProductImportFailure, type ProductImportPhoto, type ProductImportResult,
} from '@home-renderer/furniture'
import type { DatabaseSync } from 'node:sqlite'
import { LIBRARY_IMAGE_LIMITS } from '../images/format.ts'
import type { ImageService } from '../images/service.ts'
import type { DiskGate } from '../ops/disk.ts'
import { literalAddress } from './address.ts'
import {
  checkUrl, FetchRefused, IMAGE_LIMITS, PAGE_LIMITS, ROBOT_NAME, ROBOTS_LIMITS,
  type FetchFailure, type FetchedResponse, type FetchLimits, type SafeFetcher,
} from './fetcher.ts'
import { reencodeProductImage } from './images.ts'
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, type Robots } from './robots.ts'

/**
 * 상품 주소 가져오기(FN-7, M4-12의 서버 부분). 사용자가 누를 때 한 페이지만 받는다.
 * 1. 사람마다 시간당, 도메인마다 분당 제한(DB product_imports)과 동시 수 제한. 도메인 제한은 넘겨준 곳과 사진 요청도 센다
 * 2. 요청마다(넘겨준 곳과 이미지 포함) robots.txt를 확인한다. 막히면 가져오지 않는다
 * 3. 페이지를 안전하게 받아(fetcher.ts) JSON-LD·Open Graph를 읽고 라이브러리 양식 제안 초안을 만든다(Claude 없음)
 * 4. 대표 이미지 최대 3장을 같은 방어로 받아 다시 인코딩해 사용자의 라이브러리 이미지로 저장한다
 * 403·429와 봇 차단 화면은 '가져올 수 없음'과 스크린샷 안내다. 우회하지 않는다.
 * 기록에는 도메인과 결과 코드만 남긴다. 주소 전체, 쿼리, 응답 본문은 기록과 DB에 남기지 않는다.
 *
 * 메타데이터가 없으면 페이지에서 사람이 읽는 글(pageText, 길이 제한)을 결과의 text로 함께 돌려준다. 앱이 사용자에게 보이고
 * 사용자가 확인하면 AI 작업 PAGE로 보낸다(M4-12b). 가져오기는 이 글을 저장하거나 기록하지 않는다.
 * 다만 사용자가 정리를 보내면 글은 AI 작업의 옵션이므로 다른 작업 옵션처럼 ai_jobs.request에 결과 보존 기간(90일) 동안 남는다.
 */

export interface ProductImportLimits {
  /** 사람마다 한 시간에(계획 2.9 제안값 30) */
  userPerHour: number
  /** 같은 도메인을 모든 사람이 합쳐 1분에 */
  domainPerMinute: number
  /** 같은 도메인의 사진 요청을 모든 사람이 합쳐 1분에. 쇼핑몰은 사진을 페이지와 같은 도메인에 두기도 해 페이지와 따로 센다 */
  photoDomainPerMinute: number
  /** 사람마다 동시에 */
  perUser: number
  /** 서버 전체 동시에 */
  total: number
  /** 받을 사진 수 */
  photos: number
  /** 사진 후보를 시도할 최대 수 */
  photoAttempts: number
  /** 가져오기 하나의 전체 시간(페이지, robots.txt, 사진). 넘으면 남은 사진을 건너뛴다 */
  totalMs: number
}

export const DEFAULT_PRODUCT_IMPORT_LIMITS: ProductImportLimits = {
  userPerHour: 30, domainPerMinute: 10, photoDomainPerMinute: 40, perUser: 1, total: 3, photos: 3, photoAttempts: 6, totalMs: 20_000,
}

/** 기록 보존 */
export const PRODUCT_IMPORT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export type ProductImportErrorCode = 'IMPORT_DISABLED' | 'INVALID_URL' | 'RATE' | 'BUSY'

export class ProductImportError extends Error {
  readonly status: number
  readonly code: ProductImportErrorCode
  readonly extra: Record<string, unknown>
  constructor(status: number, code: ProductImportErrorCode, extra: Record<string, unknown> = {}) {
    super(code)
    this.name = 'ProductImportError'
    this.status = status
    this.code = code
    this.extra = extra
  }
}

export interface ProductImportOptions {
  db: DatabaseSync
  images: Pick<ImageService, 'upload'>
  fetcher: SafeFetcher
  /** 꺼져 있으면 경로가 IMPORT_DISABLED(503)다. 기본은 꺼짐(HOME_RENDERER_PRODUCT_IMPORT) */
  enabled: boolean
  disk?: DiskGate
  limits?: Partial<ProductImportLimits>
  now?: () => number
  log?: (event: string, detail?: Record<string, unknown>) => void
}

/** 흔한 2단계 국가 도메인(co.kr, com.au 등)의 둘째 이름 */
const SECOND_LEVEL = new Set(['co', 'or', 'go', 'ne', 're', 'pe', 'ac', 'com', 'net', 'org', 'gov', 'edu', 'mil'])

/**
 * 도메인 제한의 열쇠. 하위 도메인을 바꿔 가며 제한을 피하지 못하게 등록 도메인에 가깝게 줄인다
 * (공개 접미사 목록을 두지 않은 어림이다: 국가 도메인 앞이 co·com 등이면 세 단계, 아니면 두 단계).
 */
export function domainKey(hostname: string): string {
  const name = hostname.toLowerCase().replace(/\.$/, '')
  if (literalAddress(name) !== null) return name
  const labels = name.split('.')
  if (labels.length <= 2) return name
  const tld = labels.at(-1)!
  const keep = tld.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2
  return labels.slice(-keep).join('.')
}

/** 봇 차단·확인 화면의 흔적. 상품 메타데이터가 없는 페이지에서만 본다(정상 페이지에도 로그인용 captcha 글이 있을 수 있다). */
const CHALLENGE = [
  'cf-browser-verification', 'challenge-platform', 'cf_chl_', '<title>just a moment', '<title>attention required',
  'captcha', 'are you a robot', 'verify you are human', 'access denied', 'px-captcha', 'distil_r_captcha', '보안문자', '자동입력 방지',
]

const FAILURE_OF: Record<FetchFailure, ProductImportFailure> = {
  BAD_URL: 'REDIRECT', SCHEME: 'REDIRECT', PORT: 'REDIRECT', USERINFO: 'REDIRECT', REDIRECT: 'REDIRECT',
  // 내부 주소, 이름 풀기 실패, 연결 실패는 구분하지 않는다(내부망에 어떤 이름이 있는지 알리지 않는다).
  ADDRESS: 'UNREACHABLE', DNS: 'UNREACHABLE', CONNECT: 'UNREACHABLE',
  TOO_LARGE: 'TOO_LARGE', TIMEOUT: 'TIMEOUT', DECODE: 'FAILED',
}

class RobotsBlocked extends Error {}

/** 페이지 글. 없으면 빈 객체라 결과에 text가 없다 */
function textOf(html: string): { text?: string } {
  const text = pageText(html)
  return text === undefined ? {} : { text }
}
class DomainLimited extends Error {}

/** 시간 한도는 실제 시각으로 잰다(now는 기록 시각이고 시험에서 멈춰 있을 수 있다). */
const clock = () => performance.now()

/** charset 이름으로 글을 푼다. 모르는 이름이면 UTF-8 */
function decodeHtml(response: FetchedResponse): string {
  let charset = response.charset
  if (!charset) {
    const head = response.body.subarray(0, 4096).toString('latin1').toLowerCase()
    charset = /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_-]{1,40})/.exec(head)?.[1] ?? null
  }
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(response.body)
  } catch {
    return new TextDecoder('utf-8').decode(response.body)
  }
}

export class ProductImportService {
  readonly enabled: boolean
  readonly limits: ProductImportLimits
  readonly #o: ProductImportOptions
  readonly #now: () => number
  readonly #log: (event: string, detail?: Record<string, unknown>) => void
  readonly #active = new Map<string, number>()
  #total = 0
  /** origin → robots 판정과 받은 시각. 같은 쇼핑몰을 잇달아 가져올 때 robots.txt를 다시 받지 않는다. */
  readonly #robots = new Map<string, { robots: Robots; at: number }>()
  readonly #q

  constructor(options: ProductImportOptions) {
    this.#o = options
    this.enabled = options.enabled
    this.limits = { ...DEFAULT_PRODUCT_IMPORT_LIMITS, ...options.limits }
    this.#now = options.now ?? Date.now
    this.#log = options.log ?? (() => {})
    const db = options.db
    this.#q = {
      userCount: db.prepare(`SELECT COUNT(*) AS n, MIN(at) AS first FROM product_imports WHERE user_id = ? AND kind = 'import' AND at > ?`),
      domainCount: db.prepare(`SELECT COUNT(*) AS n, MIN(at) AS first FROM product_imports WHERE domain = ? AND kind IN ('import', 'request') AND at > ?`),
      photoCount: db.prepare(`SELECT COUNT(*) AS n FROM product_imports WHERE domain = ? AND kind = 'photo' AND at > ?`),
      insert: db.prepare(`INSERT INTO product_imports (user_id, kind, domain, result, at) VALUES (?, 'import', ?, 'started', ?)`),
      request: db.prepare(`INSERT INTO product_imports (user_id, kind, domain, result, at) VALUES (?, ?, ?, 'REQUEST', ?)`),
      finish: db.prepare('UPDATE product_imports SET result = ? WHERE id = ?'),
      sweep: db.prepare('DELETE FROM product_imports WHERE at < ?'),
    }
  }

  /** 제한을 확인하고 기록을 남긴다. 확인과 기록이 한 동기 구간이라 동시에 눌러도 넘지 않는다. */
  #admit(userId: string, domain: string): number {
    const now = this.#now()
    const user = this.#q.userCount.get(userId, now - 60 * 60 * 1000) as { n: number; first: number | null }
    if (user.n >= this.limits.userPerHour) {
      throw new ProductImportError(429, 'RATE', { scope: 'user', retryAfterMs: (user.first ?? now) + 60 * 60 * 1000 - now })
    }
    const site = this.#q.domainCount.get(domain, now - 60 * 1000) as { n: number; first: number | null }
    if (site.n >= this.limits.domainPerMinute) {
      throw new ProductImportError(429, 'RATE', { scope: 'domain', retryAfterMs: (site.first ?? now) + 60 * 1000 - now })
    }
    return Number(this.#q.insert.run(userId, domain, now).lastInsertRowid)
  }

  /**
   * 가져오기 안의 요청 하나를 그 도메인의 분당 제한에 센다. 넘으면 DomainLimited.
   * 넘겨준 곳(request)은 페이지 제한에, 사진(photo, 넘김 포함)은 사진 제한에 센다.
   */
  #take(userId: string, hostname: string, kind: 'request' | 'photo'): void {
    const now = this.#now()
    const domain = domainKey(hostname)
    const [count, limit] = kind === 'photo' ? [this.#q.photoCount, this.limits.photoDomainPerMinute] : [this.#q.domainCount, this.limits.domainPerMinute]
    const site = count.get(domain, now - 60 * 1000) as { n: number }
    if (site.n >= limit) throw new DomainLimited()
    this.#q.request.run(userId, kind, domain, now)
  }

  #slot(userId: string): () => void {
    const mine = this.#active.get(userId) ?? 0
    if (mine >= this.limits.perUser || this.#total >= this.limits.total) throw new ProductImportError(429, 'BUSY')
    this.#active.set(userId, mine + 1)
    this.#total++
    let released = false
    return () => {
      if (released) return
      released = true
      this.#total--
      const left = (this.#active.get(userId) ?? 1) - 1
      if (left <= 0) this.#active.delete(userId)
      else this.#active.set(userId, left)
    }
  }

  async #robotsFor(url: URL): Promise<Robots> {
    const origin = url.origin
    const cached = this.#robots.get(origin)
    if (cached && this.#now() - cached.at < 60 * 60 * 1000) return cached.robots
    let robots: Robots
    try {
      const response = await this.#o.fetcher.get(new URL('/robots.txt', origin), 'text/plain', ROBOTS_LIMITS)
      // RFC 9309: 4xx는 규칙 없음, 5xx는 전부 막힘으로 본다.
      robots = response.status >= 200 && response.status < 300 ? parseRobots(response.body.toString('utf8'), ROBOT_NAME)
        : response.status >= 400 && response.status < 500 ? ALLOW_ALL
        : DISALLOW_ALL
    } catch (error) {
      // 크기 초과는 받은 데까지가 아니라 통째로 버린다. 받지 못하면 막힘으로 본다. 주소 문제는 그대로 올린다.
      if (error instanceof FetchRefused && (error.code === 'ADDRESS' || error.code === 'DNS' || error.code === 'CONNECT' || error.code === 'TIMEOUT')) throw error
      // 잠깐의 오류일 수 있어 기억하지 않는다.
      return DISALLOW_ALL
    }
    if (this.#robots.size > 500) this.#robots.clear()
    this.#robots.set(origin, { robots, at: this.#now() })
    return robots
  }

  readonly #checkRobots = async (url: URL) => {
    const robots = await this.#robotsFor(url)
    if (!robots.allows(`${url.pathname}${url.search}`)) throw new RobotsBlocked()
  }

  /** 상품 주소 하나를 가져온다. 사용자의 잘못(꺼짐, 형식, 제한)은 ProductImportError, 가져올 수 없음은 ok:false 결과다. */
  async importProduct(userId: string, input: string): Promise<ProductImportResult> {
    if (!this.enabled) throw new ProductImportError(503, 'IMPORT_DISABLED')
    let checked
    try {
      checked = checkUrl(input)
    } catch (error) {
      if (error instanceof FetchRefused) throw new ProductImportError(400, 'INVALID_URL', { reason: error.code })
      throw error
    }
    const domain = domainKey(checked.hostname)
    const release = this.#slot(userId)
    try {
      const recordId = this.#admit(userId, domain)
      const deadline = clock() + this.limits.totalMs
      let result: ProductImportResult
      try {
        result = await this.#run(userId, checked.url, deadline)
      } catch (error) {
        this.#q.finish.run('ERROR', recordId)
        this.#log('product.import', { domain, result: 'ERROR', error: error instanceof Error ? error.name : 'unknown' })
        throw error
      }
      const code = result.ok ? `OK_${result.metadata.toUpperCase().replace('-', '_')}` : result.reason
      this.#q.finish.run(code, recordId)
      this.#log('product.import', { domain, result: code, ...(result.ok ? { photos: result.photos.length } : {}) })
      return result
    } finally {
      release()
    }
  }

  /** 남은 시간 안에서의 한도. 남은 시간이 없으면 null */
  #within(limits: FetchLimits, deadline: number): FetchLimits | null {
    const left = Math.floor(deadline - clock())
    return left < 500 ? null : { ...limits, timeoutMs: Math.min(limits.timeoutMs, left) }
  }

  async #run(userId: string, url: URL, deadline: number): Promise<ProductImportResult> {
    const fail = (reason: ProductImportFailure): ProductImportResult => ({ ok: false, reason, hint: 'SCREENSHOT' })
    let page: FetchedResponse
    // 처음 주소는 #admit이 이미 셌다. 넘겨준 곳부터 그 도메인의 제한에 센다.
    let first = true
    const beforePage = async (next: URL) => {
      await this.#checkRobots(next)
      if (first) first = false
      else this.#take(userId, next.hostname, 'request')
    }
    try {
      page = await this.#o.fetcher.get(url, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', this.#within(PAGE_LIMITS, deadline) ?? PAGE_LIMITS, { beforeRequest: beforePage })
    } catch (error) {
      if (error instanceof RobotsBlocked) return fail('ROBOTS')
      if (error instanceof DomainLimited) return { ok: false, reason: 'RATE', hint: 'RETRY' }
      if (error instanceof FetchRefused) return fail(FAILURE_OF[error.code])
      throw error
    }
    if (page.status === 401 || page.status === 403 || page.status === 429) return fail('BLOCKED')
    if (page.status === 404 || page.status === 410) return fail('NOT_FOUND')
    const html = page.type === 'text/html' || page.type === 'application/xhtml+xml' ? decodeHtml(page) : null
    if (page.status === 503 && html !== null && CHALLENGE.some((c) => html.toLowerCase().includes(c))) return fail('BLOCKED')
    if (page.status < 200 || page.status >= 300) return fail('FAILED')
    if (html === null) return fail('NOT_HTML')

    const meta = readProductPage(html, page.url.href)
    const found = hasProductMetadata(meta)
    if (!found && CHALLENGE.some((c) => html.toLowerCase().includes(c))) return fail('BLOCKED')
    const drafts = productPageDrafts(meta, url.href)

    const photos: ProductImportPhoto[] = []
    let skippedPhotos = 0
    let skippedByRate = 0
    const candidates = meta.images.slice(0, this.limits.photoAttempts)
    const canStore = this.#o.disk?.allowsUploads() ?? true
    for (const candidate of candidates) {
      if (photos.length >= this.limits.photos) break
      const limits = this.#within(IMAGE_LIMITS, deadline)
      if (!canStore || limits === null) {
        skippedPhotos++
        continue
      }
      const photo = await this.#photo(userId, candidate, limits)
      if (photo === 'RATE') skippedByRate++
      if (photo !== null && photo !== 'RATE' && !photos.some((p) => p.imageId === photo.imageId)) photos.push(photo)
      else skippedPhotos++
    }
    return {
      ok: true,
      domain: page.url.hostname,
      metadata: meta.found.jsonLd && found ? 'json-ld' : found ? 'open-graph' : 'none',
      drafts,
      photos,
      skippedPhotos,
      skippedByRate,
      needsText: !found,
      ...(!found && textOf(html)),
    }
  }

  /** 사진 하나. 막히거나 형식·크기가 맞지 않으면 null(이유는 남기지 않는다), 도메인 제한이면 'RATE' */
  async #photo(userId: string, url: string, limits: FetchLimits): Promise<ProductImportPhoto | null | 'RATE'> {
    const before = async (next: URL) => {
      await this.#checkRobots(next)
      this.#take(userId, next.hostname, 'photo')
    }
    try {
      const response = await this.#o.fetcher.get(url, 'image/jpeg,image/png,image/webp;q=0.9', limits, { beforeRequest: before })
      if (response.status < 200 || response.status >= 300) return null
      const { bytes } = await reencodeProductImage(response.body)
      const saved = await this.#o.images.upload({ kind: 'library', userId }, bytes, LIBRARY_IMAGE_LIMITS)
      return { imageId: saved.id, width: saved.width, height: saved.height }
    } catch (error) {
      if (error instanceof DomainLimited) return 'RATE'
      return null
    }
  }

  /** 보존 기간이 지난 기록을 지운다 */
  sweep(): number {
    return Number(this.#q.sweep.run(this.#now() - PRODUCT_IMPORT_RETENTION_MS).changes)
  }
}
