import type * as Pdfjs from 'pdfjs-dist'
// 일반 빌드는 최신 브라우저에만 있는 기능을 쓴다. 몇 해 지난 휴대폰에서도 열리게 legacy 빌드를 쓴다.
import libraryUrl from 'pdfjs-dist/legacy/build/pdf.min.mjs?url&no-inline'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url&no-inline'
import { createCanvas, releaseCanvas } from './canvas.ts'
import { FloorplanImageError } from './errors.ts'

// 글꼴이 들어 있지 않은 PDF(한글 문자표, 기본 글꼴)와 스캔 이미지(JPEG 2000, JBIG2)에 필요한 파일이다.
// 여기서는 주소만 모으고, 필요한 것만 앱과 같은 곳에서 내려받는다.
const ASSETS = import.meta.glob<string>([
  '../node_modules/pdfjs-dist/cmaps/*.bcmap',
  '../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}',
  '../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm',
], { query: '?url&no-inline', import: 'default', eager: true })

const assetUrls = new Map(Object.entries(ASSETS).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]))

let library: Promise<typeof Pdfjs> | undefined
let attempts = 0

/**
 * 브라우저는 한 번 받지 못한 모듈의 실패를 기억해, 연결이 돌아와도 같은 주소로는 다시 받지 않는다.
 * 그래서 번들러의 동적 import 대신 주소를 직접 다루고, 다시 시도할 때마다 주소를 바꾼다.
 */
function loadLibrary(): Promise<typeof Pdfjs> {
  if (!library) {
    const url = new URL(libraryUrl, location.href)
    if (attempts > 0) url.searchParams.set('retry', String(attempts))
    attempts += 1
    library = import(/* @vite-ignore */ url.href) as Promise<typeof Pdfjs>
    library.catch(() => { library = undefined })
  }
  return library.catch((error: unknown) => { throw new FloorplanImageError('DECODER', error) })
}

/** A4를 300dpi로 그린 긴 변. PDF에는 픽셀 크기가 없어 여기에 맞춘다. */
const PAGE_LONG_SIDE = 3508

export interface PdfFile {
  pageCount: number
  render(page: number, maxSide: number, signal?: AbortSignal): Promise<HTMLCanvasElement>
  close(): void
}

/** 흰색이 아닌 픽셀을 만나면 바로 끝낸다. */
function isBlank(canvas: HTMLCanvasElement): boolean {
  const context = canvas.getContext('2d')!
  for (let row = 0; row < canvas.height; row += 128) {
    const { data } = context.getImageData(0, row, canvas.width, Math.min(128, canvas.height - row))
    if (new Uint32Array(data.buffer).some((pixel) => pixel !== 0xffffffff)) return false
  }
  return true
}

function toImageError(error: unknown): unknown {
  if (error instanceof FloorplanImageError) return error
  const isPassword = error instanceof Error && error.name === 'PasswordException'
  return new FloorplanImageError(isPassword ? 'PASSWORD' : 'CORRUPT', error)
}

/** data는 처리기로 넘어가 더는 쓸 수 없다. */
export async function openPdf(data: Uint8Array, signal?: AbortSignal): Promise<PdfFile> {
  const pdfjs = await loadLibrary()
  signal?.throwIfAborted()

  // 받지 못한 보조 파일. 처리기는 이 실패를 무시하고 글자나 그림을 뺀 채 끝내므로 따로 기억한다.
  let missing: FloorplanImageError | null = null
  class AssetFactory {
    async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
      const url = assetUrls.get(filename)
      if (!url) throw new Error(`PDF 처리기에 없는 파일입니다: ${filename}`)
      try {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`${response.status} ${url}`)
        return new Uint8Array(await response.arrayBuffer())
      } catch (error) {
        missing = new FloorplanImageError('DECODER', error)
        throw error
      }
    }
  }

  // 처리기가 스스로 만든 Worker는 한 번 실패하면 그 페이지에서 다시 만들지 않으므로 직접 만든다
  const port = new Worker(new URL(workerUrl, location.href), { type: 'module' })
  const workerFailure = new Promise<never>((_, reject) => {
    port.addEventListener('error', (event) => reject(new FloorplanImageError('DECODER', event.message)))
  })
  workerFailure.catch(() => {})
  // 공개된 타입은 port를 null로만 적어 두었다
  const worker = new pdfjs.PDFWorker({ port: port as unknown as null, verbosity: pdfjs.VerbosityLevel.ERRORS })
  const task = pdfjs.getDocument({
    data,
    worker,
    BinaryDataFactory: AssetFactory,
    useWorkerFetch: false,
    // 그리기용 Worker는 파일이 하나 더 필요하고, 한 쪽만 그리는 데는 이득이 없다
    disableWorkerRendering: true,
    // stopAtErrors는 켜지 않는다. 정의되지 않은 자원 하나 같은 작은 결함에도 해석을 멈추는데,
    // 그때까지의 그림이 이미 넘어갔으면 오류 없이 나머지 벽이 빠진다.
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  })
  const close = () => {
    void task.destroy().catch(() => {}).finally(() => {
      worker.destroy()
      port.terminate()
    })
  }
  signal?.addEventListener('abort', close, { once: true })

  /**
   * 처리기가 알리지 않고 넘어간 실패를 찾는다. 내용이 중간부터 망가진 쪽은 찾지 못한다.
   * 처리기는 그 앞까지만 그리고 끝내며, 온전한 쪽과 구분할 방법을 주지 않는다.
   */
  const checkRendered = async (page: Pdfjs.PDFPageProxy, canvas: HTMLCanvasElement) => {
    if (missing) throw missing
    for (const objects of [page.objs, page.commonObjs]) {
      // 풀지 못한 그림은 이름만 있고 내용이 null이다
      for (const [id, data] of objects) {
        if (data === null && id.includes('img_')) throw new FloorplanImageError('CORRUPT')
      }
    }
    // 내용 전체를 풀지 못하면 그릴 것이 하나도 없는 쪽이 된다. 원래 아무 내용이 없는 쪽과 구분되지 않지만,
    // 그런 쪽은 평면도로 쓸 수 없으므로 함께 거절한다. 다시 해석하는 비용이 들어 흰 쪽만 확인한다.
    if (isBlank(canvas) && (await page.getOperatorList()).fnArray.length === 0) throw new FloorplanImageError('CORRUPT')
  }

  try {
    const pdf = await Promise.race([task.promise, workerFailure])
    signal?.throwIfAborted()
    return {
      pageCount: pdf.numPages,
      close,
      async render(number, maxSide, pageSignal) {
        let canvas: HTMLCanvasElement | undefined
        try {
          const page = await pdf.getPage(number)
          const original = page.getViewport({ scale: 1 })
          const scale = Math.min(maxSide, PAGE_LONG_SIDE) / Math.max(original.width, original.height)
          const viewport = page.getViewport({ scale })
          const created = createCanvas({
            width: Math.max(1, Math.round(viewport.width)), height: Math.max(1, Math.round(viewport.height)),
          })
          canvas = created.canvas
          pageSignal?.throwIfAborted()
          const rendering = page.render({ canvas, canvasContext: created.context, viewport })
          const cancel = () => rendering.cancel()
          pageSignal?.addEventListener('abort', cancel)
          await rendering.promise.finally(() => pageSignal?.removeEventListener('abort', cancel))
          await checkRendered(page, canvas)
          pageSignal?.throwIfAborted()
          page.cleanup()
          return canvas
        } catch (error) {
          if (canvas) releaseCanvas(canvas)
          pageSignal?.throwIfAborted()
          throw missing ?? toImageError(error)
        }
      },
    }
  } catch (error) {
    close()
    signal?.throwIfAborted()
    throw missing ?? toImageError(error)
  } finally {
    signal?.removeEventListener('abort', close)
  }
}
