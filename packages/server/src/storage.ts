import type { DatabaseSync } from 'node:sqlite'
import type { Route } from './http/router.ts'
import type { ImageFiles } from './images/files.ts'
import { imageRoutes, UploadBudget } from './images/routes.ts'
import { combineReferences, ImageService, type CleanupResult, type ImageReferences } from './images/service.ts'
import { createUrlSigner } from './images/signing.ts'
import { libraryRoutes } from './library/routes.ts'
import { libraryImageSource } from './library/store.ts'
import type { DiskGate } from './ops/disk.ts'

export interface StorageOptions {
  /** SqliteStore.db. 계정 표와 같은 DB를 쓴다. */
  db: DatabaseSync
  files: ImageFiles
  /** 이미지 주소 서명 열쇠. 없으면 프로세스마다 새로 만든다. */
  signingKey?: Uint8Array | null
  /** 이미지 주소의 유효 시간. 기본 1시간 */
  urlTtlMs?: number
  /** 사용자마다 한 시간에 올릴 수 있는 바이트. 기본 500MB */
  uploadBytesPerHour?: number
  now?: () => number
  /** 소유자가 사진을 완전히 지운 뒤(실시간 방이 알릴 자리, M3-7) */
  onPurged?: (spaceId: string, hash: string) => void
  /** 디스크가 부족하면 업로드를 막는다(M3-17) */
  disk?: DiskGate
}

/** 정리 작업의 유예 시간 기본값. 업로드한 뒤 하루 안에 장면이나 가구에 넣지 않은 이미지만 지운다. */
export const IMAGE_GRACE_MS = 24 * 60 * 60 * 1000

export interface Storage {
  images: ImageService
  /** createServerApp의 routes에 넣는다. */
  routes(): Route[]
  /**
   * 쓰지 않는 이미지를 정리한다. 라이브러리 참조는 여기서 넣고, 공간 참조(작업본, 커밋, 변경 기록)는
   * 뒤 task(M3-7, M3-10)가 space로 넘긴다. 공간 참조가 없으면 공간의 이미지는 하나도 지우지 않는다.
   */
  cleanup(spaces?: ImageReferences, options?: { graceMs?: number }): Promise<CleanupResult>
}

/** 서버 이미지와 가구 라이브러리(M3-6)를 조립한다. */
export function createStorage(options: StorageOptions): Storage {
  const now = options.now ?? Date.now
  const images = new ImageService({
    db: options.db,
    files: options.files,
    signer: createUrlSigner(options.signingKey ?? undefined),
    now,
    ...(options.urlTtlMs !== undefined ? { urlTtlMs: options.urlTtlMs } : {}),
    ...(options.onPurged ? { onPurged: options.onPurged } : {}),
  })
  const budget = new UploadBudget(options.uploadBytesPerHour ?? 500 * 1024 * 1024, 60 * 60 * 1000, now)
  const library = libraryImageSource(options.db)
  return {
    images,
    routes: () => [...imageRoutes({ images, budget, ...(options.disk ? { disk: options.disk } : {}) }), ...libraryRoutes({ db: options.db, now })],
    cleanup: (spaces = {}, cleanupOptions = {}) =>
      images.cleanup(combineReferences({ ...(spaces.space ? { space: spaces.space.bind(spaces) } : {}) }, library), {
        graceMs: cleanupOptions.graceMs ?? IMAGE_GRACE_MS,
      }),
  }
}
