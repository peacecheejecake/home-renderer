/// <reference path="./heic.worker.ts" />
// libheif는 LGPL-3.0이다. 앱의 코드와 합치지 않고 받은 파일 그대로 따로 제공해 다른 빌드로 바꿔 낄 수 있게 한다.
import scriptUrl from 'libheif-js/libheif-wasm/libheif.js?url&no-inline'
import wasmUrl from 'libheif-js/libheif-wasm/libheif.wasm?url&no-inline'
import { FloorplanImageError } from './errors.ts'
import { isDisplayP3Heic } from './format.ts'
import { MAX_INPUT_PIXELS } from './limits.ts'

/** 브라우저가 HEIC를 읽지 못할 때 쓴다. 파일에 적힌 회전은 처리기가 반영한다. */
export function decodeHeic(bytes: Uint8Array, signal?: AbortSignal): Promise<ImageData> {
  const colorSpace = isDisplayP3Heic(bytes) ? 'display-p3' : 'srgb'
  return new Promise<ImageData>((resolve, reject) => {
    const worker = new Worker(new URL('./heic.worker.ts', import.meta.url))
    const onAbort = () => finish(() => reject(signal!.reason))
    // 처리기의 메모리는 줄어들지 않으므로 한 장마다 Worker를 끝낸다
    const finish = (settle: () => void) => {
      signal?.removeEventListener('abort', onAbort)
      worker.terminate()
      settle()
    }
    signal?.addEventListener('abort', onAbort)
    worker.onerror = (event) => {
      finish(() => reject(new FloorplanImageError('DECODER', event.message)))
    }
    worker.onmessage = ({ data }: MessageEvent<HeicResponse>) => {
      finish(() => {
        if ('error' in data) reject(new FloorplanImageError(data.error, data.message))
        else resolve(new ImageData(data.data, data.width, data.height, { colorSpace }))
      })
    }
    const request: HeicRequest = {
      scriptUrl: new URL(scriptUrl, location.href).href,
      wasmUrl: new URL(wasmUrl, location.href).href,
      bytes,
      maxPixels: MAX_INPUT_PIXELS,
    }
    worker.postMessage(request)
  })
}
