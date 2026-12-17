// 모듈이 아닌 일반 Worker다. 받은 주소의 libheif 파일을 고치지 않고 importScripts로 불러오기 위해서다.
// 그래서 이 파일에는 import와 export를 쓰지 않는다.

interface HeicImage {
  get_width(): number
  get_height(): number
  is_primary(): boolean
  display(target: { data: Uint8ClampedArray; width: number; height: number }, done: (result: unknown) => void): void
}
interface Libheif {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeicImage[] }
}
interface HeicRequest { scriptUrl: string; wasmUrl: string; bytes: Uint8Array; maxPixels: number }
type HeicResponse =
  | { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number }
  | { error: 'DECODER' | 'CORRUPT' | 'TOO_LARGE' | 'MEMORY'; message: string }

{
  const scope = self as unknown as {
    importScripts(url: string): void
    libheif(options: { wasmBinary: ArrayBuffer }): Libheif
    postMessage(message: HeicResponse, transfer?: Transferable[]): void
    onmessage: ((event: MessageEvent<HeicRequest>) => void) | null
  }

  const load = async ({ scriptUrl, wasmUrl }: HeicRequest) => {
    scope.importScripts(scriptUrl)
    const response = await fetch(wasmUrl)
    if (!response.ok) throw new Error(`${response.status} ${wasmUrl}`)
    return scope.libheif({ wasmBinary: await response.arrayBuffer() })
  }

  const decode = async (library: Libheif, { bytes, maxPixels }: HeicRequest): Promise<HeicResponse> => {
    const images = new library.HeifDecoder().decode(bytes)
    const image = images.find((candidate) => candidate.is_primary()) ?? images[0]
    if (!image) return { error: 'CORRUPT', message: '이미지가 없습니다' }
    const [width, height] = [image.get_width(), image.get_height()]
    if (width * height > maxPixels) return { error: 'TOO_LARGE', message: `${width} x ${height}` }
    const data = new Uint8ClampedArray(width * height * 4)
    const result = await new Promise((resolve) => image.display({ data, width, height }, resolve))
    return result ? { data, width, height } : { error: 'CORRUPT', message: '이미지를 풀지 못했습니다' }
  }

  scope.onmessage = async ({ data: request }) => {
    let library: Libheif
    try {
      library = await load(request)
    } catch (error) {
      scope.postMessage({ error: 'DECODER', message: String(error) })
      return
    }
    try {
      const response = await decode(library, request)
      scope.postMessage(response, 'data' in response ? [response.data.buffer] : [])
    } catch (error) {
      scope.postMessage({ error: error instanceof RangeError ? 'MEMORY' : 'CORRUPT', message: String(error) })
    }
  }
}
