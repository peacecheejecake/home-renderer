import type { LibraryPhoto } from '@home-renderer/furniture'
import type { CropRect, PhotoInput } from '@home-renderer/furniture/ui'
import type { AssetStore, FilePicker } from '@home-renderer/platform'
import { UserError, errorMessage } from './errors.ts'
import type { ImageUrls } from './images.ts'
import { withoutMetadata } from './server/clean-image.ts'

/** 상품 사진은 치수표 글자를 읽을 수 있어야 해서 방 사진과 같은 크기로 줄인다. */
const PHOTO_SIDE = 2048

/**
 * 가구 화면(furniture/ui)에 넣는 사진 입력. platform의 파일 선택과 이미지 저장소를 쓴다.
 * 고른 사진은 다시 그려 저장하므로 위치정보 같은 부가 정보가 남지 않고, 긴 변이 PHOTO_SIDE를 넘지 않는다.
 *
 * 저장한 사진은 images가 쥔다. 가구를 저장하기 전에 정리가 지우지 않게 하려는 것이다. 가구 화면을 닫을 때 images를 닫으면
 * 저장하지 않은 가구의 사진은 다음 정리 때 지워진다.
 */
export class LibraryPhotos implements PhotoInput {
  private readonly files: FilePicker
  private readonly assets: AssetStore
  private readonly images: ImageUrls
  private readonly onFailed: (name: string, message: string) => void

  constructor(files: FilePicker, assets: AssetStore, images: ImageUrls, onFailed: (name: string, message: string) => void) {
    this.files = files
    this.assets = assets
    this.images = images
    this.onFailed = onFailed
  }

  url = (imageId: string) => this.images.get(imageId)
  subscribe = (listener: () => void) => this.images.subscribe(listener)

  /** 한 장씩 바꿔 저장한다. 바꾸지 못한 사진은 알리고 건너뛴다. 모두 실패하면 첫 오류를 던진다. */
  pick = async (): Promise<LibraryPhoto[]> => {
    const list = await this.files.pick({ accept: ['image/*', '.heic', '.heif'], multiple: true })
    const stored: LibraryPhoto[] = []
    let first: unknown = null
    for (const file of list) {
      try {
        const { convertImageFile } = await import('@home-renderer/floorplan')
        const { blob, width, height } = await convertImageFile(file, { maxSide: PHOTO_SIDE })
        stored.push({ imageId: await this.images.add(blob), width, height })
      } catch (error) {
        first ??= error
        this.onFailed(file.name, errorMessage(error))
      }
    }
    if (stored.length === 0 && first !== null) throw new UserError(errorMessage(first), { cause: first })
    return stored
  }

  /** 앱이 만든 이미지를 그대로 저장한다. 메타데이터는 한 번 더 뺀다. */
  add = async (blob: Blob, size: { width: number; height: number }): Promise<LibraryPhoto> =>
    ({ imageId: await this.images.add(await withoutMetadata(blob)), width: size.width, height: size.height })

  /** 사진의 일부를 새 사진으로 저장한다. 원본은 그대로 둔다. 상자는 사진 안으로 맞춘다. */
  crop = async (photo: LibraryPhoto, rect: CropRect): Promise<LibraryPhoto> => {
    const blob = await this.assets.get(photo.imageId)
    if (!blob) throw new UserError('사진을 찾을 수 없습니다.')
    const cropped = await cropImage(blob, photo, rect)
    return { imageId: await this.images.add(cropped.blob), width: cropped.width, height: cropped.height }
  }
}

/**
 * 사진의 일부를 새 이미지로 만든다. 상자는 사진 안으로 맞춘다.
 * 캔버스로 다시 저장한 결과에도 브라우저가 메타데이터를 넣을 수 있어(Safari의 EXIF) 빼고 돌려준다. 서버는 메타데이터가 있으면 받지 않는다.
 */
export async function cropImage(blob: Blob, photo: Pick<LibraryPhoto, 'width' | 'height'>, rect: CropRect): Promise<{ blob: Blob; width: number; height: number }> {
  const x = Math.max(0, Math.min(photo.width - 1, Math.round(rect.x)))
  const y = Math.max(0, Math.min(photo.height - 1, Math.round(rect.y)))
  const width = Math.max(1, Math.min(photo.width - x, Math.round(rect.width)))
  const height = Math.max(1, Math.min(photo.height - y, Math.round(rect.height)))
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')!.drawImage(bitmap, x, y, width, height, 0, 0, width, height)
    const type = blob.type === 'image/png' ? 'image/png' : 'image/jpeg'
    const cropped = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92))
    canvas.width = 0
    canvas.height = 0
    if (!cropped) throw new UserError('사진을 자르지 못했습니다. 저장 공간이나 메모리가 부족할 수 있습니다.')
    return { blob: await withoutMetadata(cropped), width, height }
  } finally {
    bitmap.close()
  }
}
