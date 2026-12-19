import { BACKUP_EXTENSION, createBackup, type BackupExtensions } from './state/backup.ts'
import type { Home } from './state/homes.ts'
import { LIBRARY_FILE_EXTENSION, createLibraryFile } from './state/library-file.ts'
import type { FurnitureItem } from '@home-renderer/furniture'
import type { FileSaver } from '@home-renderer/platform'

/** 브라우저가 공간이 부족할 때 저장된 집을 먼저 지우지 않게 요청한다. 거절해도 쓰는 데는 문제가 없다. */
export function requestPersistence() {
  // http 주소로 연 휴대폰에는 navigator.storage가 없다.
  void (navigator.storage as StorageManager | undefined)?.persist?.().catch(() => {})
}

const today = () => {
  const now = new Date()
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}

/** 백업 파일을 내려받게 한다(웹뷰 앱은 platform의 저장 구현이 맡는다). 찾지 못해 뺀 이미지의 수를 돌려준다. */
export async function downloadBackup(saver: FileSaver, home: Home, getImage: (id: string) => Promise<Blob | undefined>, extensions?: BackupExtensions): Promise<number> {
  const { file, missing } = await createBackup(home, getImage, extensions)
  const name = home.title.replaceAll(/[\\/:*?"<>|\p{Cc}]/gu, '_')
  saver.download({ data: file, name: `${name}-${today()}${BACKUP_EXTENSION}` })
  return missing
}

/** 라이브러리 파일을 내려받게 한다. 찾지 못해 뺀 사진의 수를 돌려준다. */
export async function downloadLibrary(saver: FileSaver, items: readonly FurnitureItem[], getImage: (id: string) => Promise<Blob | undefined>): Promise<number> {
  const { file, missing } = await createLibraryFile(items, getImage)
  saver.download({ data: file, name: `가구 라이브러리-${today()}${LIBRARY_FILE_EXTENSION}` })
  return missing
}

/** 보내지 못한 변경(collab의 `home-renderer-unsent` v1)을 JSON 파일로 내려받게 한다(M3-8 기준 6). */
export function downloadUnsent(saver: FileSaver, data: unknown, title: string) {
  const name = title.replaceAll(/[\\/:*?"<>|\p{Cc}]/gu, '_')
  saver.download({ data: new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), name: `${name}-보내지 못한 변경-${today()}.json` })
}

export async function decodeImage(image: Blob): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(image)
  const { width, height } = bitmap
  bitmap.close()
  return { width, height }
}
