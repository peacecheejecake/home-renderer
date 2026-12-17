import { createCanvas, encodeCanvas, releaseCanvas, type ImageResult } from './canvas.ts'
import { FloorplanImageError } from './errors.ts'
import { detectFormat, findWebpOrientation, verifyFile, type ImageFormat } from './format.ts'
import { decodeHeic } from './heic.ts'
import { clampMaxSide, fitWithin, MAX_FILE_BYTES } from './limits.ts'
import { openPdf } from './pdf.ts'

export interface DecodeOptions {
  /** PDF의 쪽 번호. 1부터 센다. 이미지는 1뿐이다. */
  page?: number | undefined
  /** 결과의 긴 변 한도. MAX_SIDE보다 크게 줄 수 없다. */
  maxSide?: number | undefined
  signal?: AbortSignal | undefined
}

export interface OpenedFile {
  format: ImageFormat
  /** 이미지는 1 */
  pageCount: number
  /** 촬영 방향을 반영하고 한도 안으로 줄인 캔버스. 투명한 곳은 흰색이다. */
  decode(options?: DecodeOptions): Promise<HTMLCanvasElement>
  /** 다 쓰면 부른다. 이미 만든 캔버스는 그대로 쓸 수 있다. */
  close(): void
}

/** 브라우저가 읽는다. 촬영 방향(EXIF)은 WebP를 빼고 브라우저가 반영한다. 읽지 못하면 null */
async function decodeNatively(blob: Blob): Promise<HTMLImageElement | null> {
  const url = URL.createObjectURL(blob)
  const image = new Image()
  try {
    image.src = url
    await image.decode()
    return image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** 저장된 그림을 EXIF 방향대로 세우는 캔버스 변환. 크기는 세우기 전의 것이다. */
function uprightTransform(orientation: number, w: number, h: number): [number, number, number, number, number, number] {
  switch (orientation) {
    case 2: return [-1, 0, 0, 1, w, 0]
    case 3: return [-1, 0, 0, -1, w, h]
    case 4: return [1, 0, 0, -1, 0, h]
    case 5: return [0, 1, 1, 0, 0, 0]
    case 6: return [0, 1, -1, 0, h, 0]
    case 7: return [0, -1, -1, 0, h, w]
    case 8: return [0, -1, 1, 0, 0, w]
    default: return [1, 0, 0, 1, 0, 0]
  }
}

function drawFitted(
  image: CanvasImageSource, width: number, height: number, maxSide: number, orientation = 1,
): HTMLCanvasElement {
  const size = fitWithin(width, height, maxSide)
  const { canvas, context } = createCanvas(orientation >= 5 ? { width: size.height, height: size.width } : size)
  context.setTransform(...uprightTransform(orientation, size.width, size.height))
  context.drawImage(image, 0, 0, size.width, size.height)
  return canvas
}

async function decodeImage(
  bytes: Uint8Array<ArrayBuffer>, format: Exclude<ImageFormat, 'pdf'>, maxSide: number, signal?: AbortSignal,
): Promise<HTMLCanvasElement> {
  const orientation = format === 'webp' ? findWebpOrientation(bytes) : null
  let file = bytes
  if (orientation) {
    // 방향을 지운 사본을 읽게 해, 방향을 반영하는 브라우저에서도 두 번 돌지 않게 한다
    file = bytes.slice()
    new DataView(file.buffer).setUint16(orientation.at, 1, orientation.littleEndian)
  }
  // 파일의 MIME이 틀리면 읽지 않는 브라우저가 있어 확인한 형식으로 다시 적는다
  const image = await decodeNatively(new Blob([file], { type: `image/${format}` }))
  signal?.throwIfAborted()
  if (image) return drawFitted(image, image.naturalWidth, image.naturalHeight, maxSide, orientation?.value)
  if (format !== 'heic') throw new FloorplanImageError('CORRUPT')

  const bitmap = await createImageBitmap(await decodeHeic(bytes, signal))
  try {
    signal?.throwIfAborted()
    return drawFitted(bitmap, bitmap.width, bitmap.height, maxSide)
  } finally {
    bitmap.close()
  }
}

/**
 * 파일의 형식과 손상 여부를 확인하고 연다. 읽을 수 없으면 FloorplanImageError를 던진다.
 * signal로 중단하면 signal.reason을 그대로 던진다.
 */
export async function openImageFile(file: Blob, { signal }: { signal?: AbortSignal | undefined } = {}): Promise<OpenedFile> {
  signal?.throwIfAborted()
  if (file.size === 0) throw new FloorplanImageError('EMPTY')
  if (file.size > MAX_FILE_BYTES) throw new FloorplanImageError('TOO_LARGE')
  const bytes = new Uint8Array(await file.arrayBuffer().catch((error: unknown) => {
    throw new FloorplanImageError('UNREADABLE', error)
  }))
  signal?.throwIfAborted()
  const format = detectFormat(bytes)
  if (!format) throw new FloorplanImageError('UNSUPPORTED')
  verifyFile(bytes, format)

  const checkPage = (page: number, pageCount: number) => {
    if (!(Number.isInteger(page) && page >= 1 && page <= pageCount)) throw new FloorplanImageError('PAGE')
  }

  if (format === 'pdf') {
    const pdf = await openPdf(bytes, signal)
    return {
      format,
      pageCount: pdf.pageCount,
      async decode({ page = 1, maxSide, signal: pageSignal } = {}) {
        pageSignal?.throwIfAborted()
        checkPage(page, pdf.pageCount)
        return pdf.render(page, clampMaxSide(maxSide), pageSignal)
      },
      close: pdf.close,
    }
  }
  return {
    format,
    pageCount: 1,
    async decode({ page = 1, maxSide, signal: pageSignal } = {}) {
      pageSignal?.throwIfAborted()
      checkPage(page, 1)
      return decodeImage(bytes, format, clampMaxSide(maxSide), pageSignal)
    },
    close() {},
  }
}

/** 편집 없이 바로 쓸 이미지로 바꾼다. 방향 반영, 크기 제한, 부가 정보 제거만 한다(공간 사진, PH-1). */
export async function convertImageFile(file: Blob, options: DecodeOptions = {}): Promise<ImageResult> {
  const opened = await openImageFile(file, options)
  try {
    const canvas = await opened.decode(options)
    try {
      const result = await encodeCanvas(canvas, opened.format)
      options.signal?.throwIfAborted()
      return result
    } finally {
      releaseCanvas(canvas)
    }
  } finally {
    opened.close()
  }
}
