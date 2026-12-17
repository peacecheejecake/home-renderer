import { PlatformError, type AssetStore } from '../index.ts'
import { result, type Database } from './database.ts'
import { sha256Hex } from './sha256.ts'

/**
 * id는 `<SHA-256>` 또는 `<SHA-256>:<미디어 타입>`이다. 바이트는 해시로만 저장해서
 * 같은 바이트를 다른 미디어 타입으로 넣어도 한 번만 저장하고, 각자 넣은 타입으로 돌려준다.
 */
export function createAssetStore(database: Database): AssetStore {
  return {
    async put(data) {
      let bytes: ArrayBuffer
      try {
        bytes = await data.arrayBuffer()
      } catch (cause) {
        throw new PlatformError('FILE_UNREADABLE', '파일을 읽지 못했습니다', { cause })
      }
      const hash = await sha256Hex(bytes)
      await database.run(['assets'], 'readwrite', async (tx) => {
        const assets = tx.objectStore('assets')
        if (await result(assets.getKey(hash)) === undefined) {
          // Blob을 그대로 넣으면 저장하지 못하는 WebKit 환경이 있어 바이트로 넣는다.
          assets.put(bytes, hash)
        }
      })
      return data.type ? `${hash}:${data.type}` : hash
    },

    async get(id) {
      const separator = id.indexOf(':')
      const hash = separator < 0 ? id : id.slice(0, separator)
      const type = separator < 0 ? '' : id.slice(separator + 1)
      const bytes: ArrayBuffer | undefined = await database.run(['assets'], 'readonly', (tx) =>
        result(tx.objectStore('assets').get(hash)))
      return bytes && new Blob([bytes], { type })
    },
  }
}
