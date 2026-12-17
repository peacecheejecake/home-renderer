import { FloorplanImageError } from './errors.ts'
import { MAX_INPUT_PIXELS } from './limits.ts'

export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'heic' | 'pdf'

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length))

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const HEVC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs'])
const HEIF_BRANDS = new Set(['mif1', 'msf1'])

/** 확장자와 MIME은 틀리거나 비어 있을 때가 많아 (특히 HEIC) 내용으로만 판단한다. */
export function detectFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png'
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'webp'
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const end = Math.min(viewOf(bytes).getUint32(0), bytes.length, 256)
    const brands = [ascii(bytes, 8, 4)]
    for (let at = 16; at + 4 <= end; at += 4) brands.push(ascii(bytes, at, 4))
    if (brands.some((brand) => HEVC_BRANDS.has(brand))) return 'heic'
    // mif1은 HEIC와 AVIF가 함께 쓰는 브랜드다
    const avif = brands.some((brand) => brand.startsWith('avi'))
    return !avif && brands.some((brand) => HEIF_BRANDS.has(brand)) ? 'heic' : null
  }
  // PDF 규격은 머리말 앞에 1024바이트까지 다른 내용을 허용한다
  return ascii(bytes, 0, 1024 + 5).includes('%PDF-') ? 'pdf' : null
}

interface Size { width: number; height: number }

/** 잘린 파일이면 null */
type Inspect = (bytes: Uint8Array) => Size | null

const inspectJpeg: Inspect = (bytes) => {
  const view = viewOf(bytes)
  let size: Size | null = null
  let at = 2
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) {
      // 압축 데이터나 구간 사이의 여분이다. 다음 표식까지 건너뛴다.
      at = bytes.indexOf(0xff, at)
      if (at < 0) return null
      continue
    }
    const marker = bytes[at + 1]!
    if (marker === 0xff) { at += 1; continue }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue }
    if (marker === 0xd9) return size
    if (at + 4 > bytes.length) return null
    const length = view.getUint16(at + 2)
    if (length < 2) return null
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isFrame && at + 9 <= bytes.length) {
      size = { width: view.getUint16(at + 7), height: view.getUint16(at + 5) }
    }
    at += 2 + length
  }
  return null
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const inspectPng: Inspect = (bytes) => {
  const view = viewOf(bytes)
  let size: Size | null = null
  let at = 8
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at)
    const end = at + 12 + length
    if (end > bytes.length) return null
    const type = ascii(bytes, at + 4, 4)
    // 대문자로 시작하는 구간은 그림에 꼭 필요하다. 나머지(설명, 시각 등)의 오류는 그림에 영향이 없다.
    if (/^[A-Z]/.test(type) && crc32(bytes.subarray(at + 4, end - 4)) !== view.getUint32(end - 4)) return null
    if (type === 'IHDR' && length >= 8) size = { width: view.getUint32(at + 8), height: view.getUint32(at + 12) }
    if (type === 'IEND') return size
    at = end
  }
  return null
}

const inspectWebp: Inspect = (bytes) => {
  if (bytes.length < 30) return null
  const view = viewOf(bytes)
  if (view.getUint32(4, true) + 8 > bytes.length) return null
  switch (ascii(bytes, 12, 4)) {
    case 'VP8X':
      return {
        width: 1 + (view.getUint32(24, true) & 0xffffff),
        height: 1 + (view.getUint32(26, true) >>> 8),
      }
    case 'VP8L': {
      const bits = view.getUint32(21, true)
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
    }
    case 'VP8 ':
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
    default:
      return null
  }
}

/**
 * WebP의 EXIF에 적힌 촬영 방향과 그 값의 위치. 없으면 null이다.
 * WebP의 방향은 반영하는 브라우저와 하지 않는 브라우저가 있어 직접 처리한다.
 */
export function findWebpOrientation(bytes: Uint8Array): { value: number; at: number; littleEndian: boolean } | null {
  const view = viewOf(bytes)
  for (let at = 12; at + 8 <= bytes.length;) {
    const length = view.getUint32(at + 4, true)
    const end = Math.min(bytes.length, at + 8 + length)
    if (ascii(bytes, at, 4) !== 'EXIF') {
      at += 8 + length + (length % 2)
      continue
    }
    let start = at + 8
    if (ascii(bytes, start, 6) === 'Exif\0\0') start += 6
    const littleEndian = ascii(bytes, start, 2) === 'II'
    if (start + 8 > end || (!littleEndian && ascii(bytes, start, 2) !== 'MM')) return null
    const directory = start + view.getUint32(start + 4, littleEndian)
    if (directory + 2 > end) return null
    const count = view.getUint16(directory, littleEndian)
    for (let i = 0; i < count; i++) {
      const entry = directory + 2 + i * 12
      if (entry + 12 > end) return null
      if (view.getUint16(entry, littleEndian) !== 0x0112) continue
      const value = view.getUint16(entry + 8, littleEndian)
      return value >= 1 && value <= 8 ? { value, at: entry + 8, littleEndian } : null
    }
    return null
  }
  return null
}

/** 안쪽 구조를 따라가지 않고 이름으로 상자를 찾아 내용만 돌려준다. */
function findBoxes(bytes: Uint8Array, type: string): Uint8Array[] {
  const view = viewOf(bytes)
  const found: Uint8Array[] = []
  const first = type.charCodeAt(0)
  for (let i = bytes.indexOf(first); i >= 0; i = bytes.indexOf(first, i + 1)) {
    if (i < 4 || ascii(bytes, i, 4) !== type) continue
    const length = view.getUint32(i - 4)
    if (length >= 8 && i - 4 + length <= bytes.length) found.push(bytes.subarray(i + 4, i - 4 + length))
  }
  return found
}

/** ICC 프로필의 빨강과 초록이 Display P3(D50 기준 XYZ)와 같은지 본다. */
function isDisplayP3Profile(profile: Uint8Array): boolean {
  if (profile.length < 132) return false
  const view = viewOf(profile)
  const matches = (tag: string, expected: readonly number[]) => {
    const count = Math.min(view.getUint32(128), 100)
    for (let at = 132; at < 132 + count * 12 && at + 12 <= profile.length; at += 12) {
      if (ascii(profile, at, 4) !== tag) continue
      const offset = view.getUint32(at + 4)
      return offset + 20 <= profile.length
        && expected.every((value, i) => Math.abs(view.getInt32(offset + 8 + i * 4) / 65536 - value) < 0.01)
    }
    return false
  }
  return matches('rXYZ', [0.5151, 0.2412, -0.0011]) && matches('gXYZ', [0.292, 0.6922, 0.0419])
}

/**
 * HEIC의 색이 Display P3인지 본다. 아이폰 사진은 대부분 그렇고, 처리기는 색 공간을 알려주지 않는다.
 * 다른 색 공간은 sRGB로 본다.
 */
export function isDisplayP3Heic(bytes: Uint8Array): boolean {
  const view = viewOf(bytes)
  for (let at = 0; at + 8 <= bytes.length;) {
    const length = view.getUint32(at)
    if (ascii(bytes, at + 4, 4) === 'meta') {
      return findBoxes(bytes.subarray(at, at + length), 'colr').some((box) => {
        const kind = ascii(box, 0, 4)
        if (kind === 'nclx') return box.length >= 6 && viewOf(box).getUint16(4) === 12
        return (kind === 'prof' || kind === 'rICC') && isDisplayP3Profile(box.subarray(4))
      })
    }
    if (length < 8) return false
    at += length
  }
  return false
}

const inspectHeic: Inspect = (bytes) => {
  const view = viewOf(bytes)
  let size: Size | null = null
  let at = 0
  while (at < bytes.length) {
    if (at + 8 > bytes.length) return null
    let length = view.getUint32(at)
    if (length === 1) {
      if (at + 16 > bytes.length) return null
      length = Number(view.getBigUint64(at + 8))
    } else if (length === 0) {
      length = bytes.length - at
    }
    if (length < 8 || at + length > bytes.length) return null
    if (ascii(bytes, at + 4, 4) === 'meta') {
      // 크기(ispe)는 조각, 미리보기, 전체 이미지마다 있다. 가장 큰 것이 전체 이미지다.
      for (let i = at + 8; i + 16 <= at + length; i++) {
        if (bytes[i] !== 0x69 || ascii(bytes, i, 4) !== 'ispe') continue
        const found = { width: view.getUint32(i + 8), height: view.getUint32(i + 12) }
        if (!size || found.width * found.height > size.width * size.height) size = found
      }
    }
    at += length
  }
  return size
}

function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    result.set(part, at)
    at += part.length
  }
  return result
}

/** 그림을 해석하는 데 필요한 보조 구간. 색상 정보와 투명도뿐이다. */
const KEPT_PNG_CHUNKS = new Set(['tRNS', 'sRGB', 'gAMA', 'cHRM', 'iCCP', 'cICP'])

/**
 * 브라우저가 만든 JPEG나 PNG에서 그림과 색상 정보만 남긴다.
 * Safari는 캔버스를 JPEG로 저장할 때 EXIF 구간을 새로 만들어 넣는다.
 */
export function stripMetadata(bytes: Uint8Array, format: 'jpeg' | 'png'): Uint8Array<ArrayBuffer> {
  const view = viewOf(bytes)
  if (format === 'png') {
    const parts = [bytes.subarray(0, 8)]
    for (let at = 8; at + 12 <= bytes.length;) {
      const end = at + 12 + view.getUint32(at)
      const type = ascii(bytes, at + 4, 4)
      if (/^[A-Z]/.test(type) || KEPT_PNG_CHUNKS.has(type)) parts.push(bytes.subarray(at, end))
      at = end
    }
    return concat(parts)
  }
  const parts = [bytes.subarray(0, 2)]
  let at = 2
  while (at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda) {
    const marker = bytes[at + 1]!
    const end = at + 2 + view.getUint16(at + 2)
    // APP0(JFIF), APP2의 색상 프로필, APP14(색 변환 방식) 말고는 APPn과 설명(COM)을 모두 뺀다
    const isExtra = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe
    const isNeeded = marker === 0xe0 || marker === 0xee
      || (marker === 0xe2 && ascii(bytes, at + 4, 11) === 'ICC_PROFILE')
    if (!isExtra || isNeeded) parts.push(bytes.subarray(at, end))
    at = end
  }
  return concat([...parts, bytes.subarray(at)])
}

/**
 * 브라우저는 잘린 이미지를 오류 없이 일부만 그린다. 손상된 파일을 구분하려면 끝까지 온전한지 직접 확인해야 한다.
 * 크기도 여기서 읽어, 너무 큰 이미지는 메모리를 쓰기 전에 거절한다.
 * 압축 데이터 안쪽이 바뀌거나 빠진 JPEG와 WebP는 찾지 못한다. 전체를 직접 풀어야 알 수 있다.
 * 끝 표식만 없는 JPEG도 거절한다. 아래쪽이 잘린 파일과 구분할 수 없고, 일부가 빠진 도면을 받는 쪽이 더 위험하다.
 */
export function verifyFile(bytes: Uint8Array, format: ImageFormat): void {
  if (format === 'pdf') {
    // 처리기는 잘린 PDF도 남은 쪽만으로 열기 때문에 끝 표시를 따로 확인한다
    if (!ascii(bytes, Math.max(0, bytes.length - 4096), 4096).includes('%%EOF')) throw new FloorplanImageError('CORRUPT')
    return
  }
  const inspect = { jpeg: inspectJpeg, png: inspectPng, webp: inspectWebp, heic: inspectHeic }[format]
  const size = inspect(bytes)
  if (!size || size.width === 0 || size.height === 0) throw new FloorplanImageError('CORRUPT')
  if (size.width * size.height > MAX_INPUT_PIXELS) throw new FloorplanImageError('TOO_LARGE')
}
