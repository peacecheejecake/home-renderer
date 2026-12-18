import type { AssetHold, AssetStore } from '@home-renderer/platform'
import { UserError } from './errors.ts'

/**
 * 열린 집의 이미지. 이 기기의 집은 ImageUrls, 서버의 집은 ServerImages(server/server-images.ts)다.
 * 편집 화면은 이것만 안다.
 */
export interface HomeImages {
  subscribe(listener: () => void): () => void
  getVersion(): number
  /** 화면용 주소. 읽는 중이면 undefined, 없으면 null */
  get(id: string): string | null | undefined
  /** 소유자가 완전히 지운 사진이다('삭제된 사진'). 이 기기의 집에는 없다. */
  deleted?(id: string): boolean
  /** 닫을 때까지 지워지지 않게 한다. */
  keep(ids: Iterable<string>): Promise<void>
  /** 새 이미지를 저장하고 id를 돌려준다. */
  add(blob: Blob): Promise<string>
  close(): Promise<void>
}

/**
 * 저장된 이미지의 화면용 주소. 그리는 쪽은 바로 값을 받아야 하므로 처음 물을 때 읽기 시작하고, 읽으면 알린다.
 * 주소는 집을 닫을 때 한꺼번에 해제한다.
 *
 * 여기에 넣은 이미지는 닫을 때까지 쥐어 정리되지 않게 한다. 장면에서 빠져도 실행 취소로 되살릴 수 있고,
 * 갓 올린 이미지는 아직 저장된 집에 없다.
 */
export class ImageUrls implements HomeImages {
  private readonly urls = new Map<string, string | null>()
  private readonly loading = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private version = 0
  private closed = false
  private readonly assets: AssetStore
  private readonly hold: AssetHold

  constructor(assets: AssetStore) {
    this.assets = assets
    this.hold = assets.hold()
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  getVersion = () => this.version

  /** 읽는 중이면 undefined, 저장소에 없으면 null */
  get = (id: string): string | null | undefined => {
    if (!this.urls.has(id) && !this.loading.has(id)) void this.load(id)
    return this.urls.get(id)
  }

  private async load(id: string) {
    this.loading.add(id)
    const blob = await this.assets.get(id).catch(() => undefined)
    this.loading.delete(id)
    if (!this.closed && !this.urls.has(id)) this.set(id, blob ? URL.createObjectURL(blob) : null)
  }

  private set(id: string, url: string | null) {
    this.urls.set(id, url)
    this.version += 1
    for (const listener of [...this.listeners]) listener()
  }

  /** 닫을 때까지 지워지지 않게 한다. */
  keep = (ids: Iterable<string>): Promise<void> => this.hold.add(ids)

  /** 새 이미지를 저장하고 바로 쓸 수 있게 한다. */
  async add(blob: Blob): Promise<string> {
    if (blob.size === 0) throw new UserError('빈 이미지입니다.')
    // 닫은 뒤에는 쥘 수 없다. 저장하면 아무도 쓰지 않는 파일만 남는다.
    if (this.closed) throw new UserError('이미 나온 집이라 이미지를 올리지 못했습니다.')
    const id = await this.assets.put(blob, this.hold)
    if (!this.closed && !this.urls.get(id)) this.set(id, URL.createObjectURL(blob))
    return id
  }

  /** 주소를 해제하고 이미지를 놓는다. 놓은 뒤에 끝난다. */
  close(): Promise<void> {
    this.closed = true
    for (const url of this.urls.values()) if (url) URL.revokeObjectURL(url)
    this.urls.clear()
    return this.hold.release()
  }
}
