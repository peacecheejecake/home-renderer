import type { AssetStore } from '@home-renderer/platform'
import { UserError } from './errors.ts'

/**
 * 저장된 이미지의 화면용 주소. 그리는 쪽은 바로 값을 받아야 하므로 처음 물을 때 읽기 시작하고, 읽으면 알린다.
 * 주소는 집을 닫을 때 한꺼번에 해제한다.
 */
export class ImageUrls {
  private readonly urls = new Map<string, string | null>()
  private readonly loading = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private version = 0
  private closed = false
  private readonly assets: AssetStore

  constructor(assets: AssetStore) {
    this.assets = assets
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

  /** 새 이미지를 저장하고 바로 쓸 수 있게 한다. */
  async add(blob: Blob): Promise<string> {
    if (blob.size === 0) throw new UserError('빈 이미지입니다.')
    const id = await this.assets.put(blob)
    if (!this.closed && !this.urls.get(id)) this.set(id, URL.createObjectURL(blob))
    return id
  }

  close() {
    this.closed = true
    for (const url of this.urls.values()) if (url) URL.revokeObjectURL(url)
    this.urls.clear()
  }
}
