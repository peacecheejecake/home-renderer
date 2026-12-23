import { UserError } from '../errors.ts'
import type { HomeImages } from '../images.ts'
import { imageSrcOrMissing, isServerError, type ServerApi } from './api.ts'
import { withoutMetadata } from './clean-image.ts'

/** 서명한 주소는 한 시간 쓴다(M3-6). 조금 일찍 새로 받는다. */
const URL_REFRESH_MS = 50 * 60 * 1000
/** 서버에 닿지 못했을 때 다시 묻기까지 기다리는 시간 */
const RETRY_MS = 5_000

interface Known {
  url: string | null
  deleted: boolean
  /** 받은 시각 */
  at: number
}

/**
 * 서버 집(공간 하나)의 이미지(M3-14). 주소는 서버가 서명한 같은 출처 주소이며, 한꺼번에 물은 것은 한 요청으로 받는다.
 * - 소유자가 완전히 지운 사진은 deleted로 알려 '삭제된 사진'으로 그린다(M3-6). 접속 중에는 imagePurged로 바로 안다.
 * - 올릴 때는 메타데이터를 빼서 보낸다. 서버는 메타데이터가 있으면 거절한다(422 METADATA).
 * - 서버의 이미지는 서버가 정리하므로(유예 24시간, 열린 방은 건너뜀) 쥐지 않는다. keep과 close는 하는 일이 없다.
 */
export class ServerImages implements HomeImages {
  private readonly known = new Map<string, Known>()
  private readonly wanted = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private readonly purgedHashes = new Set<string>()
  private readonly loading = new Set<string>()
  private scheduled = false
  private version = 0
  private closed = false
  private readonly api: ServerApi
  private readonly spaceId: string
  private readonly now: () => number

  constructor(api: ServerApi, spaceId: string, now: () => number = Date.now) {
    this.api = api
    this.spaceId = spaceId
    this.now = now
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  getVersion = () => this.version

  get = (id: string): string | null | undefined => {
    if (this.purgedHashes.has(hashOf(id))) return null
    const known = this.known.get(id)
    if (!this.loading.has(id) && (!known || (known.url !== null && this.now() - known.at > URL_REFRESH_MS))) this.request(id)
    return known?.url
  }

  deleted = (id: string): boolean => this.purgedHashes.has(hashOf(id)) || this.known.get(id)?.deleted === true

  /** 소유자가 이 해시의 사진을 완전히 지웠다(collab의 imagePurged). 들고 있던 주소를 버린다. */
  purged(hash: string) {
    this.purgedHashes.add(hash)
    for (const id of [...this.known.keys()]) if (hashOf(id) === hash) this.known.delete(id)
    this.bump()
  }

  keep = async (): Promise<void> => {}

  add = async (blob: Blob): Promise<string> => {
    if (blob.size === 0) throw new UserError('빈 이미지입니다.')
    if (this.closed) throw new UserError('이미 나온 집이라 이미지를 올리지 못했습니다.')
    const clean = await withoutMetadata(blob)
    let id: string
    try {
      id = await this.api.uploadImage(this.spaceId, clean)
    } catch (error) {
      if (isServerError(error, 'PHOTO_DELETED')) throw new UserError('소유자가 완전히 지운 사진이라 이 집에 다시 올릴 수 없습니다.', { cause: error })
      if (isServerError(error, 'DISK_FULL')) throw new UserError('서버 저장 공간이 부족해 지금은 사진과 집을 올릴 수 없습니다. 편집은 계속할 수 있습니다.', { cause: error })
      throw error
    }
    // 올린 것과 같은 사진을 앞서 지운 것으로 알았다면, 서버가 받았으므로 이제는 있는 사진이다.
    this.purgedHashes.delete(hashOf(id))
    this.known.delete(id)
    this.bump()
    return id
  }

  close = async (): Promise<void> => {
    this.closed = true
    this.listeners.clear()
  }

  private request(id: string) {
    this.wanted.add(id)
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      const ids = [...this.wanted]
      this.wanted.clear()
      if (this.closed || ids.length === 0) return
      const at = this.now()
      // 받는 동안 같은 것을 다시 묻지 않는다. 앞서 받은 주소가 있으면 새 주소가 올 때까지 그것을 쓴다.
      for (const id of ids) this.loading.add(id)
      this.api.imageUrls(this.spaceId, ids).then(async (result) => {
        // 화면에 넣을 주소로 바꾼다(앱은 받아서 blob 주소). 닿지 못한 것이 있으면 모두 잠시 뒤 다시 묻는다.
        const srcs = await Promise.all(ids.map((id) => {
          const entry = result[id]
          return entry?.status === 'ok' ? imageSrcOrMissing(this.api, entry.url) : null
        }))
        for (const id of ids) this.loading.delete(id)
        if (this.closed) return
        ids.forEach((id, i) => {
          const entry = result[id]
          this.known.set(id, { url: srcs[i] ?? null, deleted: entry?.status === 'deleted', at })
        })
        this.bump()
      }).catch(() => {
        // 닿지 못했으면 잠시 뒤 다시 묻는다. 그동안은 읽는 중(또는 앞서 받은 주소)으로 둔다.
        setTimeout(() => {
          for (const id of ids) this.loading.delete(id)
          if (!this.closed) this.bump()
        }, RETRY_MS)
      })
    })
  }

  private bump() {
    this.version += 1
    for (const listener of [...this.listeners]) listener()
  }
}

/** 이미지 id(`<해시>:<타입>` 또는 `<해시>`)의 해시 부분 */
export const hashOf = (id: string) => id.split(':')[0]!

