import { mkdirSync, statfsSync } from 'node:fs'

/** 업로드를 받아도 되는지. 이미지 업로드와 집 옮기기 경로가 본문을 읽기 전에 묻는다. */
export interface DiskGate {
  allowsUploads(): boolean
}

export interface DiskState {
  /** 살펴본 폴더 중 가장 적게 남은 바이트 */
  freeBytes: number
  low: boolean
  checkedAt: number
}

/**
 * 디스크 남은 공간을 살핀다(M3-17 기준 4). 남은 공간이 minFreeBytes보다 적으면 업로드부터 막고,
 * 편집(작은 쓰기)은 그대로 둔다. 편집마저 쓰지 못하면 SQLite가 실패하고, 방은 확정을 보내지 않고 다시 연다.
 * 요청마다 statfs를 부르지 않도록 intervalMs 동안 값을 쓴다.
 */
export class DiskGuard implements DiskGate {
  readonly #paths: readonly string[]
  readonly #minFreeBytes: number
  readonly #intervalMs: number
  readonly #now: () => number
  readonly #free: (path: string) => number
  #state: DiskState

  constructor(options: {
    paths: readonly string[]
    minFreeBytes: number
    intervalMs?: number
    now?: () => number
    /** 시험용. 폴더의 남은 바이트 */
    free?: (path: string) => number
  }) {
    this.#paths = options.paths
    this.#minFreeBytes = options.minFreeBytes
    this.#intervalMs = options.intervalMs ?? 10_000
    this.#now = options.now ?? Date.now
    this.#free = options.free ?? ((path) => {
      mkdirSync(path, { recursive: true })
      const s = statfsSync(path)
      // bavail은 root가 아닌 사용자가 쓸 수 있는 블록이다.
      return s.bavail * s.bsize
    })
    this.#state = this.#measure()
  }

  #measure(): DiskState {
    let freeBytes = Number.POSITIVE_INFINITY
    for (const path of this.#paths) {
      try {
        freeBytes = Math.min(freeBytes, this.#free(path))
      } catch {
        // 잴 수 없으면 막지 않는다. 쓰기 실패는 저장 쪽이 따로 처리한다.
      }
    }
    return { freeBytes, low: freeBytes < this.#minFreeBytes, checkedAt: this.#now() }
  }

  get state(): DiskState {
    if (this.#now() - this.#state.checkedAt >= this.#intervalMs) this.#state = this.#measure()
    return this.#state
  }

  allowsUploads(): boolean {
    return !this.state.low
  }
}
