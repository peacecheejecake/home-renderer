import { inspectImage, LIBRARY_IMAGE_LIMITS, type InspectedImage } from '../images/format.ts'

/**
 * 상품 페이지에서 받은 이미지를 라이브러리 사진으로 다시 인코딩한다(계획 M4 2.8 4번, M4-12 기준 5).
 * - PNG, JPEG, WebP만 받는다. 머리글의 가로·세로를 먼저 읽어 풀기 전에 픽셀 수를 막는다(압축 폭탄).
 * - 새 캔버스에 그려 JPEG로 다시 쓰므로 EXIF·XMP·설명 같은 메타데이터가 남지 않는다. 투명한 곳은 흰 바탕이다.
 * - 긴 변은 라이브러리 한도(2048)로 줄이고, 결과를 서버 이미지 검사(inspectImage)로 다시 확인한다.
 */

/** 풀 수 있는 최대 픽셀 수. 4096×4096을 풀면 약 64MB다(1GB 서버, 계획 2.4). */
export const MAX_DECODE_PIXELS = 4096 * 4096
/** 한 변의 최대 픽셀 수 */
export const MAX_DECODE_SIDE = 10_000

export type SourceImageType = 'image/png' | 'image/jpeg' | 'image/webp'

export class ProductImageError extends Error {
  readonly code: 'UNSUPPORTED' | 'TOO_LARGE' | 'CORRUPT'
  constructor(code: 'UNSUPPORTED' | 'TOO_LARGE' | 'CORRUPT') {
    super(code)
    this.name = 'ProductImageError'
    this.code = code
  }
}

/** 내용으로 형식을 정하고 머리글의 가로·세로를 읽는다. 머리글을 읽지 못하면 CORRUPT */
export function readImageHeader(bytes: Uint8Array): { type: SourceImageType; width: number; height: number } {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    if (b.toString('latin1', 12, 16) !== 'IHDR') throw new ProductImageError('CORRUPT')
    return { type: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let i = 2
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) throw new ProductImageError('CORRUPT')
      const marker = b[i + 1]!
      if (marker === 0xff) { i++; continue }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
      const length = b.readUInt16BE(i + 2)
      if (length < 2) throw new ProductImageError('CORRUPT')
      // SOF0~SOF15(DHT C4, JPG C8, DAC CC 제외)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (i + 9 > b.length) throw new ProductImageError('CORRUPT')
        return { type: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) }
      }
      if (marker === 0xda || marker === 0xd9) break
      i += 2 + length
    }
    throw new ProductImageError('CORRUPT')
  }
  if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = b.toString('latin1', 12, 16)
    if (chunk === 'VP8X') return { type: 'image/webp', width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) }
    if (chunk === 'VP8L') {
      if (b[20] !== 0x2f) throw new ProductImageError('CORRUPT')
      const bits = b.readUInt32LE(21)
      return { type: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    if (chunk === 'VP8 ') {
      if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) throw new ProductImageError('CORRUPT')
      return { type: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
    }
    throw new ProductImageError('CORRUPT')
  }
  throw new ProductImageError('UNSUPPORTED')
}

let canvasModule: Promise<typeof import('@napi-rs/canvas')> | null = null
const loadCanvas = () => (canvasModule ??= import('@napi-rs/canvas'))

/** 이미지 풀기는 서버 전체에서 하나씩 한다(메모리). */
let queue: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const result = queue.then(fn, fn)
  queue = result.catch(() => {})
  return result
}

export interface ReencodedImage {
  bytes: Buffer
  image: InspectedImage
}

type Loaded = Awaited<ReturnType<typeof import('@napi-rs/canvas').loadImage>>

export interface ReencodeOptions {
  /**
   * 시험 전용: 풀기를 바꾼다. 실제 디코더는 머리글을 속인 파일을 거절해, 머리글과 푼 크기의 대조를 시험하려면 다른 크기를 돌려주는 풀기가 필요하다.
   */
  load?: (bytes: Buffer) => Promise<Loaded>
}

/** 받은 이미지를 다시 인코딩한다. 실패하면 ProductImageError */
export function reencodeProductImage(bytes: Uint8Array, options: ReencodeOptions = {}): Promise<ReencodedImage> {
  const header = readImageHeader(bytes)
  if (header.width < 1 || header.height < 1) throw new ProductImageError('CORRUPT')
  if (header.width > MAX_DECODE_SIDE || header.height > MAX_DECODE_SIDE || header.width * header.height > MAX_DECODE_PIXELS) {
    throw new ProductImageError('TOO_LARGE')
  }
  return oneAtATime(async () => {
    const { createCanvas, loadImage } = await loadCanvas()
    let decoded
    try {
      // 바이트만 넘긴다. 문자열을 넘기면 파일이나 주소를 읽는다.
      decoded = await (options.load ?? loadImage)(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    } catch {
      throw new ProductImageError('CORRUPT')
    }
    // 머리글과 실제로 푼 크기가 다르면(조작된 파일) 쓰지 않는다.
    if (decoded.width !== header.width || decoded.height !== header.height) throw new ProductImageError('CORRUPT')
    const scale = Math.min(1, LIBRARY_IMAGE_LIMITS.maxSide / Math.max(header.width, header.height))
    const fit = { width: Math.max(1, Math.round(header.width * scale)), height: Math.max(1, Math.round(header.height * scale)) }
    const canvas = createCanvas(fit.width, fit.height)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, fit.width, fit.height)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(decoded, 0, 0, fit.width, fit.height)
    const out = await canvas.encode('jpeg', 88)
    // 서버 이미지와 같은 검사(형식, 메타데이터 없음, 긴 변 2048).
    let image: InspectedImage
    try {
      image = inspectImage(out, LIBRARY_IMAGE_LIMITS)
    } catch {
      throw new ProductImageError('CORRUPT')
    }
    return { bytes: out, image }
  })
}
