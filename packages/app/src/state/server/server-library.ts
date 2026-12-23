import type { LibraryPhoto, LibraryStore } from '@home-renderer/furniture'
import type { CropRect, PhotoInput } from '@home-renderer/furniture/ui'
import type { FilePicker } from '@home-renderer/platform'
import { createHttpLibraryStore } from '@home-renderer/server/library-client'
import type { HomeLibrary } from '../desk.ts'
import { UserError, errorMessage } from '../errors.ts'
import { Store } from '../store.ts'
import { cropImage } from '../library-photos.ts'
import { imageSrcOrMissing, OfflineError, ServerError, type ServerApi } from './api.ts'
import { withoutMetadata } from './clean-image.ts'

/** 라이브러리 사진의 긴 변. 서버 한도(LIBRARY_IMAGE_LIMITS)와 이 기기의 라이브러리(LibraryPhotos)와 같다. */
const PHOTO_SIDE = 2048
/** 서명한 주소는 한 시간 쓴다(M3-6). 조금 일찍 새로 받는다. */
const URL_REFRESH_MS = 50 * 60 * 1000

/**
 * 로그인한 사람의 서버 라이브러리(M3-13). 가구는 createHttpLibraryStore, 사진은 서버의 내 라이브러리 이미지 경로를 쓴다.
 * 서버 집(M3-14)의 가구 화면에 넣는다. 이 기기에만 있는 집은 사진을 이 기기에 두어야 하므로 계속 이 기기의 라이브러리를 쓴다.
 * 서버 집에 가구를 놓을 때는 사본의 대표 사진을 attach로 공간에 먼저 잇는다(M3-6).
 */
export class ServerLibrary {
  readonly store: LibraryStore
  readonly photos: ServerLibraryPhotos
  private readonly api: ServerApi

  constructor(api: ServerApi, files: FilePicker, onFailed: (name: string, message: string) => void = () => {}) {
    this.api = api
    this.store = createHttpLibraryStore({ baseUrl: api.baseUrl, fetch: api.fetch })
    this.photos = new ServerLibraryPhotos(api, files, onFailed)
  }

  /** 서버 집의 편집 화면에 넣는 라이브러리(M3-14). 바뀜 알림은 이 탭 안에서만 한다. */
  forHome(): HomeLibrary {
    const changes = new Store(0)
    return { store: this.store, changes, changed: () => changes.set(changes.get() + 1), photos: this.photos }
  }

  /** 내 라이브러리의 사진을 서버 공간에 잇는다. 이어진 id를 돌려준다. 내 라이브러리에 없는 사진은 빠진다. */
  attach(spaceId: string, imageIds: readonly string[]): Promise<string[]> {
    return this.api.attachImages(spaceId, imageIds)
  }
}

/** 서버 라이브러리의 사진 입력(furniture/ui PhotoInput). */
export class ServerLibraryPhotos implements PhotoInput {
  private readonly api: ServerApi
  private readonly files: FilePicker
  private readonly onFailed: (name: string, message: string) => void
  private readonly urls = new Map<string, { url: string | null; at: number }>()
  private readonly wanted = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private scheduled = false

  constructor(api: ServerApi, files: FilePicker, onFailed: (name: string, message: string) => void) {
    this.api = api
    this.files = files
    this.onFailed = onFailed
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** 읽는 중이면 undefined, 서버의 내 라이브러리에 없으면 null. 한꺼번에 물은 것은 한 요청으로 받는다. */
  url = (imageId: string): string | null | undefined => {
    const known = this.urls.get(imageId)
    if (!known || Date.now() - known.at > URL_REFRESH_MS) this.request(imageId)
    return known?.url
  }

  private request(imageId: string) {
    this.wanted.add(imageId)
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      const ids = [...this.wanted]
      this.wanted.clear()
      // 같은 사진을 받는 중에 다시 묻지 않게 먼저 적어 둔다. 실패하면 지워 다음에 다시 묻는다.
      const now = Date.now()
      for (const id of ids) if (!this.urls.has(id)) this.urls.set(id, { url: null, at: now })
      this.api.imageUrls(null, ids).then(async (result) => {
        // 화면에 넣을 주소로 바꾼다(앱은 받아서 blob 주소). 받지 못하면 다음에 다시 묻는다.
        const srcs = await Promise.all(ids.map((id) => {
          const entry = result[id]
          return entry?.status === 'ok' ? imageSrcOrMissing(this.api, entry.url) : null
        }))
        ids.forEach((id, i) => this.urls.set(id, { url: srcs[i] ?? null, at: now }))
        for (const listener of [...this.listeners]) listener()
      }).catch(() => {
        for (const id of ids) if (this.urls.get(id)?.url === null) this.urls.delete(id)
      })
    })
  }

  /** 고른 사진을 다시 그려(메타데이터 없음) 서버에 올린다. 올리지 못한 사진은 알리고 건너뛴다. */
  pick = async (): Promise<LibraryPhoto[]> => {
    const list = await this.files.pick({ accept: ['image/*', '.heic', '.heif'], multiple: true })
    const stored: LibraryPhoto[] = []
    let first: unknown = null
    for (const file of list) {
      try {
        const { convertImageFile } = await import('@home-renderer/floorplan')
        const { blob, width, height } = await convertImageFile(file, { maxSide: PHOTO_SIDE })
        stored.push({ imageId: await this.upload(blob), width, height })
      } catch (error) {
        first ??= error
        this.onFailed(file.name, serverMessage(error))
      }
    }
    if (stored.length === 0 && first !== null) throw new UserError(serverMessage(first), { cause: first })
    return stored
  }

  /** 앱이 만든 이미지를 서버 라이브러리에 올린다. 메타데이터는 한 번 더 뺀다(서버가 있으면 거절한다). */
  add = async (blob: Blob, size: { width: number; height: number }): Promise<LibraryPhoto> =>
    ({ imageId: await this.upload(await withoutMetadata(blob)), width: size.width, height: size.height })

  crop = async (photo: LibraryPhoto, rect: CropRect): Promise<LibraryPhoto> => {
    const url = (await this.api.imageUrls(null, [photo.imageId]))[photo.imageId]
    if (url?.status !== 'ok') throw new UserError('사진을 찾을 수 없습니다.')
    let blob: Blob
    try {
      const res = await this.api.fetch(this.api.baseUrl + url.url, { credentials: 'same-origin' })
      if (!res.ok) throw new ServerError(res.status, 'IMAGE')
      blob = await res.blob()
    } catch (cause) {
      throw new UserError('사진을 받지 못했습니다. 연결을 확인해 주세요.', { cause })
    }
    const cropped = await cropImage(blob, photo, rect)
    return { imageId: await this.upload(cropped.blob), width: cropped.width, height: cropped.height }
  }

  private async upload(blob: Blob): Promise<string> {
    const id = await this.api.uploadImage(null, blob)
    this.urls.delete(id)
    return id
  }
}

/** 서버 요청의 오류를 화면 문구로 바꾼다. */
export function serverMessage(error: unknown): string {
  if (error instanceof OfflineError) return '서버에 닿지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.'
  if (error instanceof ServerError) {
    if (error.status === 401) return '로그인이 풀렸습니다. 다시 로그인해 주세요.'
    if (error.status === 429) return '잠시 요청이 많습니다. 조금 뒤에 다시 시도해 주세요.'
    if (error.code === 'METADATA') return '위치 같은 부가 정보가 든 이미지라 서버가 받지 않았습니다.'
    if (error.code === 'TOO_LARGE') return '서버에 올리기에는 너무 큰 이미지입니다.'
    // 서버 디스크가 부족하면 업로드만 막고 편집은 받는다(M3-17).
    if (error.code === 'DISK_FULL') return '서버 저장 공간이 부족해 지금은 사진과 집을 올릴 수 없습니다. 편집은 계속할 수 있습니다.'
    if (error.status >= 500) return '서버에 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.'
    // 이력·공유·토큰 경로(M3-15)의 오류
    if (error.code === 'LAST_OWNER') return '소유자가 한 명은 남아야 합니다.'
    if (error.code === 'DUPLICATE') return '같은 이름이 이미 있습니다.'
    if (error.code === 'CONFLICT') return '그사이 다른 사람이 바꿨습니다. 지금 상태를 다시 확인해 주세요.'
    if (error.code === 'TOO_MANY') return '살아 있는 링크가 너무 많습니다. 쓰지 않는 링크를 폐기한 뒤 다시 해 주세요.'
    if (error.code === 'LIMIT') return '토큰을 더 만들 수 없습니다. 쓰지 않는 토큰을 회수한 뒤 다시 해 주세요.'
    if (error.code === 'GONE') return '이미 폐기했거나 만료된 링크입니다.'
    if (error.code === 'REVOKED') return '이 집에서 내보내진 계정이라 다시 들어갈 수 없습니다. 소유자에게 다시 허용해 달라고 해 주세요.'
    if (error.status === 403) return '이 일을 할 권한이 없습니다.'
    if (error.status === 404) return '없거나 볼 수 없는 집입니다. 지워졌거나 권한이 회수되었을 수 있습니다.'
    if (error.status === 422 || error.status === 400) return typeof error.data.message === 'string' ? error.data.message : '입력한 값을 서버가 받지 않았습니다.'
    return '서버가 요청을 받지 않았습니다.'
  }
  return errorMessage(error)
}
