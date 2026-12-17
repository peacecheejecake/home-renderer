import type { Platform } from '@home-renderer/platform'
import { isUnreadable } from './errors.ts'
import { imagesInDocument } from './homes.ts'
import { Store } from './store.ts'

export interface ImageReport {
  count: number
  bytes: number
  /**
   * 쓰지 않는 이미지를 다 지웠는지(done), 아니면 왜 남겼는지.
   * held: 다른 탭이나 올리는 중인 일이 쥐고 있다. damaged: 열 수 없는 집이 있어 무엇을 쓰는지 모른다.
   * unsupported: 다른 탭이 쓰는지 알 수 없는 환경이다. failed: 저장소를 읽거나 쓰지 못했다.
   */
  state: 'done' | 'held' | 'damaged' | 'unsupported' | 'failed'
}

/**
 * 쓰지 않는 이미지를 지운다.
 *
 * 열린 집은 처음 열 때의 이미지와 그 뒤 올린 이미지를 나갈 때까지 모두 쥔다(ImageUrls). 실행 취소는 집을 나가면
 * 사라지므로 그때까지는 무엇이든 되살릴 수 있고, 나간 뒤에는 저장된 집에 없는 이미지를 되살릴 길이 없다.
 * 그래서 집에서 나왔을 때와 집을 지웠을 때 정리한다. 창을 그냥 닫았거나 정리하다 실패했거나 다른 탭이 쥐고 있어
 * 남은 것은 앱을 열 때, 집을 열 때, 목록으로 돌아올 때 다시 정리한다.
 */
export class Cleanup extends Store<ImageReport | null> {
  private readonly platform: Pick<Platform, 'assets'>
  private running: Promise<void> | null = null
  private again = false

  constructor(platform: Pick<Platform, 'assets'>) {
    super(null)
    this.platform = platform
  }

  /** 부른 뒤의 상태로 정리하고 나서 끝난다. 실패하지 않는다. */
  run = (): Promise<void> => {
    this.again = true
    this.running ??= this.repeat().finally(() => { this.running = null })
    return this.running
  }

  private async repeat() {
    while (this.again) {
      this.again = false
      const state = await this.remove()
      this.set(await this.platform.assets.list().then(
        (list) => ({ count: list.length, bytes: list.reduce((sum, { size }) => sum + size, 0), state }),
        () => null))
    }
  }

  private async remove(): Promise<ImageReport['state']> {
    let damaged = false
    try {
      return await this.platform.assets.removeUnused((document) => {
        try {
          return imagesInDocument(document)
        } catch (error) {
          damaged = true
          throw error
        }
      })
    } catch (error) {
      return damaged || isUnreadable(error) ? 'damaged' : 'failed'
    }
  }
}
