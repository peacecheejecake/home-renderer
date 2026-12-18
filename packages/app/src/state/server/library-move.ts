import { isLibraryError, type FurnitureItem, type LibraryPhoto, type LibraryStore } from '@home-renderer/furniture'
import type { AssetStore } from '@home-renderer/platform'
import { ServerError, type ServerApi } from './api.ts'
import { withoutMetadata } from './clean-image.ts'

export interface LibraryMoveResult {
  /** 서버 라이브러리에 새로 넣은 가구 수 */
  moved: number
  /** 서버에 같은 가구(id)가 이미 있어 서버 것을 둔 수. 라이브러리 불러오기와 같은 기본값(M2-12의 '지금 것 두기')이다 */
  kept: number
  /** 옮기지 못한 가구 */
  failed: { id: string; name: string | null; reason: string }[]
  /** 이 기기에 없거나 서버가 받지 않아 빼고 옮긴 사진 수 */
  droppedPhotos: number
}

export interface LibraryMoveDeps {
  /** 이 기기의 라이브러리 */
  local: LibraryStore
  assets: AssetStore
  api: ServerApi
  /** 로그인한 사람의 서버 라이브러리(createHttpLibraryStore) */
  server: LibraryStore
}

/**
 * 이 기기의 가구 라이브러리를 서버의 내 라이브러리로 옮긴다(M3-13). 이 기기의 라이브러리는 그대로 둔다.
 * 가구 id가 같으면 같은 가구로 보고 서버 것을 둔다. 그래서 끊긴 뒤 다시 해도 같은 가구가 둘 생기지 않는다.
 * 사진은 메타데이터를 빼서 올린다. 빼면 id가 바뀌므로 가구의 사진 목록과 대표 사진도 새 id로 고친다.
 * 끊김과 서버 오류는 던진다. 이미 옮긴 가구는 다음에 건너뛴다.
 * 이 기기에 없거나 서버가 받지 않는 사진은 묻지 않고 빼고, 끝난 뒤 알림에 그 수를 적는다. 사진은 가구의 부가 정보이고
 * 이 기기의 라이브러리는 그대로 남으므로, 가구마다 묻는 대신 한 번에 알린다(집 옮기기는 장면의 자리가 빠지므로 묻는다).
 */
export async function moveLibrary(deps: LibraryMoveDeps, onProgress?: (done: number, total: number) => void): Promise<LibraryMoveResult> {
  const { local, assets, api, server } = deps
  const result: LibraryMoveResult = { moved: 0, kept: 0, failed: [], droppedPhotos: 0 }
  const hold = assets.hold()
  try {
    const infos = await local.list()
    let done = 0
    onProgress?.(0, infos.length)
    for (const { id } of infos) {
      let stored
      try {
        stored = await local.load(id)
      } catch (error) {
        if (!isLibraryError(error)) throw error
        result.failed.push({ id, name: null, reason: '이 기기에 저장된 내용을 읽을 수 없습니다.' })
        continue
      } finally {
        onProgress?.(++done, infos.length)
      }
      if (!stored) continue
      if (await server.load(id)) {
        result.kept += 1
        continue
      }
      const { photos, rename, dropped } = await uploadPhotos(api, assets, hold, stored.item.photos)
      result.droppedPhotos += dropped
      const primary = stored.item.primaryPhoto === undefined ? undefined : rename.get(stored.item.primaryPhoto)
      const { primaryPhoto: _, ...rest } = stored.item
      const item: FurnitureItem = { ...rest, photos, ...(primary !== undefined && { primaryPhoto: primary }) }
      try {
        await server.save(item, null)
        result.moved += 1
      } catch (error) {
        // 다른 탭이나 기기가 그사이 같은 가구를 넣었다. 서버 것을 둔다.
        if (isLibraryError(error, 'CONFLICT')) result.kept += 1
        else if (isLibraryError(error)) result.failed.push({ id, name: stored.item.name, reason: '서버가 이 가구를 받지 않았습니다.' })
        else throw error
      }
    }
    return result
  } finally {
    await hold.release().catch(() => {})
  }
}

async function uploadPhotos(api: ServerApi, assets: AssetStore, hold: ReturnType<AssetStore['hold']>, photos: readonly LibraryPhoto[]) {
  await hold.add(photos.map((p) => p.imageId))
  const ready: { photo: LibraryPhoto; blob: Blob }[] = []
  // 이 기기의 사진 id → 서버에 둔 사진 id. 합쳐진 사진도 남은 사진을 가리켜 대표 사진이 사라지지 않게 한다.
  const renamed = new Map<string, string>()
  let dropped = 0
  for (const photo of photos) {
    const blob = await assets.get(photo.imageId)
    if (!blob) {
      dropped += 1
      continue
    }
    const clean = await withoutMetadata(blob)
    const imageId = clean === blob ? photo.imageId : await assets.put(clean, hold)
    renamed.set(photo.imageId, imageId)
    // 메타데이터만 다른 두 사진은 같은 사진이 된다. 가구에는 같은 사진을 두 번 둘 수 없다.
    if (ready.some((r) => r.photo.imageId === imageId)) continue
    ready.push({ photo: { ...photo, imageId }, blob: clean })
  }
  const status = ready.length > 0 ? await api.imageUrls(null, ready.map((r) => r.photo.imageId)) : {}
  const kept: LibraryPhoto[] = []
  for (const entry of ready) {
    if (status[entry.photo.imageId]?.status !== 'ok') {
      try {
        await api.uploadImage(null, entry.blob, entry.photo.imageId.split(':')[0])
      } catch (error) {
        if (!(error instanceof ServerError) || error.status >= 500 || error.status === 429 || error.status === 401) throw error
        dropped += 1
        continue
      }
    }
    kept.push(entry.photo)
  }
  const there = new Set(kept.map((p) => p.imageId))
  const rename = new Map([...renamed].filter(([, to]) => there.has(to)))
  return { photos: kept, rename, dropped }
}
