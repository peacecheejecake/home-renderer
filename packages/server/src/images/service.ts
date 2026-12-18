import type { DatabaseSync } from 'node:sqlite'
import type { LinkPass, Principal } from '../access.ts'
import type { ImageFiles } from './files.ts'
import { hashOfId, ImageError, imageId, inspectImage, type ImageLimits, type InspectedImage } from './format.ts'
import { ImageRecords, type ImageOwner, type ImageRecord, type SpaceImageStatus } from './records.ts'
import { acceptedGrants, createUrlSigner, grantOf, type LinkImageClass, type UrlSigner } from './signing.ts'

/**
 * 이미지가 어디에 쓰이는지 알려주는 곳(M3-6 기준 5). 정리 작업은 여기서 받은 것을 지우지 않는다.
 * 돌려주는 값은 앱의 이미지 id(`<해시>:<타입>` 또는 `<해시>`)이고, 형식이 틀린 id는 무시한다.
 *
 * - space: 그 공간의 모든 브랜치 작업본(M3-7), 모든 커밋(M3-10), 되돌리기에 쓰는 변경 기록(M3-7)이 가리키는 이미지를
 *   모두 합해 돌려준다. 하나라도 빠지면 그 이미지는 지워질 수 있다. 접속자가 있어 그사이 실행 취소로 이미지가 다시
 *   들어올 수 있으면 'busy'로 그 공간을 건너뛰게 한다(계획 README: 서버 집은 접속자가 없을 때 정리한다).
 *   이 함수가 없으면 공간의 연결은 하나도 끊지 않는다.
 * - library: 그 사용자의 라이브러리 가구가 가리키는 사진(libraryImageSource). 없으면 라이브러리 연결을 끊지 않는다.
 *
 * 알 수 없으면 던진다. 그러면 정리 작업은 아무것도 지우지 않고 실패한다.
 */
export interface ImageReferences {
  space?(spaceId: string): Promise<Iterable<string> | 'busy'>
  library?(userId: string): Promise<Iterable<string> | 'busy'>
}

/** 여러 곳의 참조를 합친다. 하나라도 'busy'면 'busy'다. 한 종류(space, library)에 아무도 없으면 그 종류는 정리하지 않는다. */
export function combineReferences(...sources: ImageReferences[]): ImageReferences {
  const merge = (pick: (s: ImageReferences) => ((id: string) => Promise<Iterable<string> | 'busy'>) | undefined) => {
    const fns = sources.map(pick).filter((f): f is (id: string) => Promise<Iterable<string> | 'busy'> => f !== undefined)
    if (fns.length === 0) return undefined
    return async (id: string) => {
      const all: string[] = []
      for (const fn of fns) {
        const found = await fn(id)
        if (found === 'busy') return 'busy' as const
        all.push(...found)
      }
      return all
    }
  }
  const space = merge((s) => s.space?.bind(s))
  const library = merge((s) => s.library?.bind(s))
  return { ...(space ? { space } : {}), ...(library ? { library } : {}) }
}

export interface CleanupResult {
  /** 끊은 연결 수 */
  unlinked: number
  /** 지운 이미지(행과 파일) */
  deleted: string[]
  /** DB에 없어 지운 파일 */
  strayFiles: string[]
  /** 'busy'라 건너뛴 곳 */
  skipped: ImageOwner[]
}

export interface ImageServiceOptions {
  db: DatabaseSync
  files: ImageFiles
  /** 이미지 주소 서명 열쇠. 없으면 프로세스마다 새로 만든다. */
  signer?: UrlSigner
  /** 이미지 주소의 유효 시간. 기본 1시간 */
  urlTtlMs?: number
  now?: () => number
  /** 소유자가 공간에서 사진을 완전히 지운 뒤 부른다. 실시간 방(M3-7)이 접속자에게 알릴 자리다. */
  onPurged?: (spaceId: string, hash: string) => void
}

export interface UploadResult extends InspectedImage {
  /** 이 공간·라이브러리에 새로 이었으면 true. 다른 곳에 같은 파일이 있는지와는 관계없다(M3-6 기준 3). */
  created: boolean
}

/** 해시마다 파일 작업과 표 작업의 순서를 맞춘다. 서버 프로세스가 하나라서(계획 2.4) 메모리 잠금으로 충분하다. */
class KeyedLock {
  readonly #tails = new Map<string, Promise<unknown>>()

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve()
    const result = previous.then(fn, fn)
    const tail = result.catch(() => {})
    this.#tails.set(key, tail)
    void tail.then(() => {
      if (this.#tails.get(key) === tail) this.#tails.delete(key)
    })
    return result
  }
}

/** 주소 만료 시각을 10분 단위로 올린다. 같은 사진의 주소가 잠깐 사이에 바뀌지 않아 브라우저가 다시 받지 않는다. */
const BUCKET_MS = 10 * 60 * 1000

/**
 * 서버 이미지(M3-6). 파일(ImageFiles)과 표(ImageRecords)를 함께 다룬다.
 * 권한 판정(공간 역할)은 경로가 authorize로 하고, 여기서는 "이 공간·라이브러리에 이어진 이미지인가"만 본다.
 */
export class ImageService {
  readonly records: ImageRecords
  readonly files: ImageFiles
  readonly signer: UrlSigner
  readonly urlTtlMs: number
  readonly now: () => number
  readonly #lock = new KeyedLock()
  readonly #onPurged: (spaceId: string, hash: string) => void

  constructor(options: ImageServiceOptions) {
    this.records = new ImageRecords(options.db)
    this.files = options.files
    this.signer = options.signer ?? createUrlSigner()
    this.urlTtlMs = options.urlTtlMs ?? 60 * 60 * 1000
    this.now = options.now ?? Date.now
    this.#onPurged = options.onPurged ?? (() => {})
  }

  /**
   * 받은 바이트를 검사해 저장하고 owner에 잇는다. 검사에 걸리면 ImageError를 던지고 아무것도 남기지 않는다.
   * 파일을 다 쓴 뒤에 표에 적으므로 표에 있는 이미지는 언제나 파일이 있다.
   */
  async upload(owner: ImageOwner, bytes: Uint8Array, limits: ImageLimits, declared: { type?: string; hash?: string } = {}): Promise<UploadResult> {
    const image = inspectImage(bytes, limits, declared)
    return this.#lock.run(image.hash, async () => {
      // 파일을 쓰기 전에 본다. 표에 적을 때 다시 확인한다(record).
      if (owner.kind === 'space' && this.records.status(owner.spaceId, image.hash) === 'deleted') throw new ImageError('PHOTO_DELETED')
      await this.files.put(image.hash, bytes)
      const created = this.records.record(image, owner, this.now())
      return { ...image, created }
    })
  }

  /** owner에 이어진 이미지만 돌려준다. 없거나 다른 곳의 이미지는 똑같이 null이다. */
  async read(owner: ImageOwner, hash: string): Promise<{ record: ImageRecord; bytes: Buffer } | null> {
    if (!this.records.linked(owner, hash)) return null
    const record = this.records.find(hash)
    if (!record) return null
    const bytes = await this.files.get(hash)
    return bytes ? { record, bytes } : null
  }

  /** 라이브러리 사진을 공간에 잇는다(가구를 놓을 때). 이은 이미지의 id */
  attach(spaceId: string, userId: string, ids: readonly string[]): string[] {
    const hashes = ids.map(hashOfId).filter((h): h is string => h !== null)
    return this.records.attach(spaceId, userId, hashes, this.now()).map((hash) => imageId(hash, this.records.find(hash)!.type))
  }

  status(spaceId: string, id: string): SpaceImageStatus {
    const hash = hashOfId(id)
    return hash ? this.records.status(spaceId, hash) : 'missing'
  }

  /**
   * 이미지 주소. owner에 이어져 있지 않거나 요청한 쪽의 권한 id가 없으면 null이다.
   * 주소는 경로와 쿼리만이며, 받는 쪽이 같은 서버 주소에 붙여 쓴다.
   * link는 접근 근거가 읽기 링크일 때 그 링크이고, linkClass는 이 이미지가 장면에서 쓰인 갈래다(grantOf).
   */
  url(owner: ImageOwner, id: string, principal: Principal, link: LinkPass | null = null, linkClass?: LinkImageClass): string | null {
    const hash = hashOfId(id)
    const grant = grantOf(principal, owner.kind === 'space' ? link : null, linkClass)
    if (!hash || !grant || !this.records.linked(owner, hash)) return null
    const expiresAt = Math.ceil((this.now() + this.urlTtlMs) / BUCKET_MS) * BUCKET_MS
    const signature = this.signer.sign(owner, hash, grant, expiresAt)
    const base = owner.kind === 'space' ? `/api/spaces/${owner.spaceId}/images/${hash}` : `/api/library/images/${hash}`
    return `${base}?e=${expiresAt}&s=${signature}`
  }

  /**
   * 주소의 서명과 만료를 확인한다. 요청한 쪽이 주소를 받은 쪽과 같고, 지금의 접근 근거(link)로 받은 주소여야 한다.
   * 근거가 읽기 링크면 그 링크가 고른 갈래로 서명한 주소만 받는다.
   */
  checkUrl(owner: ImageOwner, hash: string, principal: Principal, link: LinkPass | null, query: URLSearchParams): 'ok' | 'expired' | 'invalid' {
    const grants = acceptedGrants(principal, owner.kind === 'space' ? link : null)
    const e = query.get('e') ?? ''
    const s = query.get('s') ?? ''
    if (grants.length === 0 || !/^\d{1,16}$/.test(e) || s.length === 0 || s.length > 100) return 'invalid'
    const expiresAt = Number(e)
    if (!grants.some((grant) => this.signer.verify(owner, hash, grant, expiresAt, s))) return 'invalid'
    return expiresAt <= this.now() ? 'expired' : 'ok'
  }

  /**
   * 소유자가 공간의 사진을 완전히 지운다(M3-6 기준 6). 공간과의 연결을 끊고 지운 기록을 남긴다.
   * 다른 공간이나 누군가의 라이브러리도 쓰지 않으면 파일까지 바로 지운다. 이 공간에 없던 사진이면 false
   */
  async purge(spaceId: string, id: string, userId: string): Promise<boolean> {
    const hash = hashOfId(id)
    if (!hash) return false
    const removed = await this.#lock.run(hash, async () => {
      const result = this.records.purge(spaceId, hash, userId, this.now())
      if (result.removed && result.remainingLinks === 0 && this.records.deleteIfUnlinked(hash)) await this.files.delete(hash)
      return result.removed
    })
    if (removed) this.#onPurged(spaceId, hash)
    return removed
  }

  /** 소유자가 지운 사진의 삭제 표시를 푼다. 표시가 없었으면 false */
  undelete(spaceId: string, id: string): boolean {
    const hash = hashOfId(id)
    return hash !== null && this.records.undelete(spaceId, hash)
  }

  /**
   * 쓰지 않는 이미지를 지운다(M3-6 기준 5).
   * 1. 모든 연결의 참조를 먼저 다 모은다. 하나라도 던지면 아무것도 지우지 않는다.
   * 2. 참조되지 않고 graceMs보다 오래전에 이어진 연결만 끊는다. 업로드 직후 아직 장면에 넣지 않은 이미지는 남는다.
   * 3. 어디에도 이어지지 않은 이미지의 행과 파일을 지운다.
   * 4. 표에 없는 파일(행을 적기 전에 멈춘 업로드, 지우다 실패한 파일)과 남은 임시 파일을 지운다.
   */
  async cleanup(references: ImageReferences, options: { graceMs: number }): Promise<CleanupResult> {
    const cutoff = this.now() - options.graceMs
    const links = this.records.links()
    const used = new Map<string, Set<string> | 'busy' | 'unknown'>()
    const keyOf = (owner: ImageOwner) => (owner.kind === 'space' ? `s:${owner.spaceId}` : `l:${owner.userId}`)
    for (const { owner } of links) {
      const key = keyOf(owner)
      if (used.has(key)) continue
      const source = owner.kind === 'space' ? references.space : references.library
      if (!source) {
        used.set(key, 'unknown')
        continue
      }
      const found = await source(owner.kind === 'space' ? owner.spaceId : owner.userId)
      used.set(key, found === 'busy' ? 'busy' : new Set([...found].map(hashOfId).filter((h): h is string => h !== null)))
    }

    const result: CleanupResult = { unlinked: 0, deleted: [], strayFiles: [], skipped: [] }
    const skipped = new Set<string>()
    const candidates = new Set<string>()
    for (const link of links) {
      const key = keyOf(link.owner)
      const refs = used.get(key)!
      if (refs === 'busy') {
        if (!skipped.has(key)) result.skipped.push(link.owner)
        skipped.add(key)
        continue
      }
      if (refs === 'unknown' || refs.has(link.hash) || link.addedAt > cutoff) continue
      if (this.records.unlink(link.owner, link.hash, cutoff)) {
        result.unlinked++
        candidates.add(link.hash)
      }
    }
    // 연결이 없는 채로 남은 행(전에 지우다 멈춘 것)도 함께 본다.
    const linkedNow = new Set(this.records.links().map((l) => l.hash))
    for (const hash of this.records.allHashes()) if (!linkedNow.has(hash)) candidates.add(hash)
    for (const hash of candidates) {
      await this.#lock.run(hash, async () => {
        if (!this.records.deleteIfUnlinked(hash)) return
        await this.files.delete(hash)
        result.deleted.push(hash)
      })
    }

    for (const file of await this.files.list()) {
      if (file.modifiedAt > cutoff) continue
      await this.#lock.run(file.hash, async () => {
        if (this.records.find(file.hash)) return
        await this.files.delete(file.hash)
        result.strayFiles.push(file.hash)
      })
    }
    await this.files.sweepTemporary(cutoff)
    return result
  }
}
