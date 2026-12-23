import { PlatformError, type FileSaver, type OutputFile } from '../index.ts'
import type { NativeDeps } from './deps.ts'
import { isShareCancel } from './links.ts'

/** 공유할 파일을 잠깐 두는 앱 캐시 안 폴더. 새로 공유할 때마다 비운다. */
export const SHARE_DIR = 'share'
/** 한 번에 넘기는 바이트 수. 3의 배수여야 base64 조각을 이어 붙여도 하나의 base64와 같다. */
export const CHUNK_BYTES = 3 * 256 * 1024

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/**
 * 웹뷰는 blob 주소 내려받기(`<a download>`)로 파일을 남기지 않는다(M5-1b 보고 3장). 앱은 파일을 앱 캐시에 쓰고
 * OS 공유 창으로 보낸다. 사용자는 공유 창에서 '파일에 저장'이나 다른 앱을 고른다. 그래서 내려받기도 공유 창이다.
 */
export function createNativeFileSaver(deps: NativeDeps): FileSaver {
  const fs = deps.filesystem
  /** 파일을 캐시에 쓰고 그 주소를 준다. 이름이 그대로 보이도록 공유마다 새 하위 폴더에 둔다. */
  async function write(file: OutputFile, stamp: number): Promise<string> {
    await fs.rmdir({ path: SHARE_DIR, directory: 'CACHE', recursive: true }).catch(() => {})
    const path = `${SHARE_DIR}/${stamp}/${file.name}`
    const size = file.data.size
    // 큰 백업 파일을 한꺼번에 문자열로 만들지 않게 조각으로 나눠 넘긴다.
    for (let at = 0; at === 0 || at < size; at += CHUNK_BYTES) {
      const data = base64(new Uint8Array(await file.data.slice(at, at + CHUNK_BYTES).arrayBuffer()))
      if (at === 0) await fs.writeFile({ path, data, directory: 'CACHE', recursive: true })
      else await fs.appendFile({ path, data, directory: 'CACHE' })
    }
    return (await fs.getUri({ path, directory: 'CACHE' })).uri
  }
  async function share(file: OutputFile): Promise<'shared' | 'cancelled'> {
    let uri: string
    try {
      uri = await write(file, Date.now())
    } catch (cause) {
      throw new PlatformError('STORAGE_FAILED', '공유할 파일을 만들지 못했습니다. 기기의 저장 공간을 확인해 주세요.', { cause })
    }
    try {
      await deps.share.share({ files: [uri], ...(file.title && { title: file.title, dialogTitle: file.title }) })
      return 'shared'
    } catch (error) {
      if (isShareCancel(error)) return 'cancelled'
      throw new PlatformError('SHARE_FAILED', '공유하지 못했습니다.', { cause: error })
    }
  }
  return {
    canShare: () => true,
    share,
    download(file) {
      share(file).catch((error: unknown) => console.error('파일을 저장하지 못했습니다', error))
    },
  }
}
