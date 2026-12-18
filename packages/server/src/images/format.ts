import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'

/**
 * 서버가 받는 이미지 형식. 앱은 평면도와 사진을 모두 PNG나 JPEG로 다시 그려 저장하므로(app의 StoredImageType) 이 둘만 받는다.
 * SVG, HTML, WebP, GIF 같은 다른 형식은 받지 않는다.
 */
export type ImageType = 'image/png' | 'image/jpeg'

export const IMAGE_TYPES: readonly ImageType[] = ['image/png', 'image/jpeg']

export interface ImageLimits {
  /** 파일 하나의 최대 크기(byte) */
  maxBytes: number
  /** 긴 변의 최대 픽셀 수 */
  maxSide: number
}

/**
 * 공간 이미지의 한도. 평면도 배경은 긴 변 4096(floorplan MAX_SIDE)까지 저장한다.
 * PNG는 앱이 8MB를 넘으면 JPEG로 바꾸지만 잘라 낸 사진은 PNG로 남을 수 있어 넉넉히 둔다.
 */
export const SPACE_IMAGE_LIMITS: ImageLimits = { maxBytes: 20 * 1024 * 1024, maxSide: 4096 }

/** 라이브러리 사진의 한도. 앱(LibraryPhotos)이 긴 변 2048로 줄여 저장한다. */
export const LIBRARY_IMAGE_LIMITS: ImageLimits = { maxBytes: 20 * 1024 * 1024, maxSide: 2048 }

export type ImageRejection =
  /** PNG나 JPEG가 아니다(SVG, HTML, 다른 형식, 알 수 없는 내용) */
  | 'UNSUPPORTED_TYPE'
  /** 요청이 밝힌 종류와 내용이 다르다 */
  | 'TYPE_MISMATCH'
  /** 구조가 깨졌거나 잘렸거나, 그림 뒤에 다른 내용이 붙어 있다 */
  | 'CORRUPT'
  /** 위치정보 같은 부가 정보(EXIF, XMP, IPTC, 설명)가 있다 */
  | 'METADATA'
  /** 크기나 픽셀 수가 한도를 넘는다 */
  | 'TOO_LARGE'
  /** 요청이 밝힌 해시와 내용의 해시가 다르다 */
  | 'HASH_MISMATCH'
  /** 이 공간의 소유자가 완전히 지운 사진이다. 그 공간 구성원에게만 나오며, 소유자가 삭제 표시를 풀어야 다시 올릴 수 있다 */
  | 'PHOTO_DELETED'

export class ImageError extends Error {
  readonly code: ImageRejection
  constructor(code: ImageRejection, message: string = code) {
    super(message)
    this.name = 'ImageError'
    this.code = code
  }
}

export interface InspectedImage {
  /** 내용의 SHA-256(소문자 16진수 64자) */
  hash: string
  type: ImageType
  /** byte */
  size: number
  width: number
  height: number
  /** 앱의 이미지 id와 같은 형식: `<SHA-256>:<미디어 타입>`(platform createAssetStore) */
  id: string
}

export const HASH = /^[0-9a-f]{64}$/

/** 앱의 이미지 id(`<해시>` 또는 `<해시>:<미디어 타입>`)에서 해시를 꺼낸다. 형식이 틀리면 null */
export function hashOfId(id: string): string | null {
  if (typeof id !== 'string') return null
  const separator = id.indexOf(':')
  const hash = separator < 0 ? id : id.slice(0, separator)
  return HASH.test(hash) ? hash : null
}

export const imageId = (hash: string, type: ImageType) => `${hash}:${type}`

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length))
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** 내용의 앞부분으로 종류를 정한다. 확장자와 요청 머리글은 믿지 않는다. */
export function detectType(bytes: Uint8Array): ImageType | null {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  return null
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** 그림에 꼭 필요한 PNG 구간. 이름이 대문자로 시작하는 다른 구간은 모르는 필수 구간이라 거절한다. */
const PNG_CRITICAL = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND'])
/** 색 정보 구간. 앱의 stripMetadata(floorplan format.ts)가 남기는 것과 같다. 나머지 부가 구간은 위치정보, 설명, 시각을 담을 수 있다. */
const PNG_KEPT = new Set(['tRNS', 'sRGB', 'gAMA', 'cHRM', 'iCCP', 'cICP'])

/** 색상 프로필을 풀었을 때의 최대 크기. 실제 프로필은 수 KB~수백 KB다. */
const MAX_ICC_BYTES = 4 * 1024 * 1024

/**
 * 색상 프로필(ICC)의 겉모양을 본다: 머리글의 크기가 실제 크기와 같고, 'acsp' 표식이 있고, 태그 표의 항목이 모두 프로필 안이다.
 * 색 정보 구간에 위치정보 같은 다른 자료를 통째로 넣는 것을 막는다. 태그 내용까지는 보지 않는다(그림 픽셀에도 자료는 숨길 수 있다).
 */
function isIccProfile(profile: Uint8Array): boolean {
  if (profile.length < 132 || profile.length > MAX_ICC_BYTES) return false
  const view = viewOf(profile)
  if (view.getUint32(0) !== profile.length || ascii(profile, 36, 4) !== 'acsp') return false
  const count = view.getUint32(128)
  const table = 132 + count * 12
  if (count > 1000 || table > profile.length) return false
  for (let i = 0; i < count; i++) {
    const offset = view.getUint32(132 + i * 12 + 4)
    const size = view.getUint32(132 + i * 12 + 8)
    if (offset < table || offset + size > profile.length) return false
  }
  return true
}

/** PNG iCCP: 이름(1~79바이트), 0, 압축 방식 0, zlib로 압축한 ICC 프로필 */
function isPngIccp(body: Uint8Array): boolean {
  const end = body.indexOf(0)
  if (end < 1 || end > 79 || body[end + 1] !== 0) return false
  let profile: Uint8Array
  try {
    profile = inflateSync(body.subarray(end + 2), { maxOutputLength: MAX_ICC_BYTES })
  } catch {
    return false
  }
  return isIccProfile(profile)
}

function inspectPng(bytes: Uint8Array): { width: number; height: number } {
  const view = viewOf(bytes)
  let at = 8
  let size: { width: number; height: number } | null = null
  let first = true
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at)
    const end = at + 12 + length
    if (length > 0x7fffffff || end > bytes.length) throw new ImageError('CORRUPT')
    const type = ascii(bytes, at + 4, 4)
    if (!/^[A-Za-z]{4}$/.test(type)) throw new ImageError('CORRUPT')
    if (crc32(bytes.subarray(at + 4, end - 4)) !== view.getUint32(end - 4)) throw new ImageError('CORRUPT')
    if (first && type !== 'IHDR') throw new ImageError('CORRUPT')
    first = false
    if (/^[A-Z]/.test(type)) {
      if (!PNG_CRITICAL.has(type)) throw new ImageError('UNSUPPORTED_TYPE')
    } else if (!PNG_KEPT.has(type)) {
      throw new ImageError('METADATA', `PNG 부가 구간 ${type}`)
    } else if (type === 'iCCP' && !isPngIccp(bytes.subarray(at + 8, end - 4))) {
      throw new ImageError('METADATA', 'PNG iCCP가 색상 프로필이 아니다')
    }
    if (type === 'IHDR') {
      if (length !== 13 || size) throw new ImageError('CORRUPT')
      size = { width: view.getUint32(at + 8), height: view.getUint32(at + 12) }
    }
    if (type === 'IEND') {
      // 그림 뒤에 붙인 내용(HTML, 압축 파일)은 다른 프로그램이 다른 파일로 읽을 수 있다.
      if (end !== bytes.length || !size) throw new ImageError('CORRUPT')
      return size
    }
    at = end
  }
  throw new ImageError('CORRUPT')
}

/**
 * 앱의 stripMetadata(floorplan format.ts)가 남기는 JPEG 구간: APP0(JFIF), APP2의 색상 프로필, APP14(색 변환 방식).
 * 그 밖의 APPn(EXIF, XMP, IPTC)과 설명(COM)은 위치정보를 담을 수 있다.
 * 남기는 구간도 형식을 본다. 표식만 맞추고 다른 자료(EXIF 등)를 넣어 숨기는 것을 막는다.
 * - APP0: JFIF(작은 그림 크기와 길이가 맞아야 한다) 또는 JFXX(작은 그림이 JPEG이면 그것도 같은 규칙으로 본다)
 * - APP14: Adobe의 12바이트 구간
 * - APP2: ICC_PROFILE 조각. 조각을 모아 색상 프로필 형식인지 끝에서 본다
 */
function checkApp(bytes: Uint8Array, at: number, marker: number, length: number, nested: boolean, icc: Map<number, { count: number; data: Uint8Array }>): boolean {
  const body = bytes.subarray(at + 4, at + 2 + length)
  if (marker === 0xe0) {
    const id = ascii(body, 0, 5)
    if (id === 'JFIF\0') return body.length >= 14 && body.length === 14 + 3 * body[12]! * body[13]!
    if (id !== 'JFXX\0' || nested || body.length < 6) return false
    const code = body[5]
    if (code === 0x10) {
      try {
        inspectJpeg(body.subarray(6), true)
        return true
      } catch {
        return false
      }
    }
    if (code === 0x11) return body.length >= 8 && body.length === 8 + 768 + body[6]! * body[7]!
    if (code === 0x13) return body.length >= 8 && body.length === 8 + 3 * body[6]! * body[7]!
    return false
  }
  if (marker === 0xee) return length === 14 && ascii(body, 0, 5) === 'Adobe'
  if (marker === 0xe2 && ascii(body, 0, 12) === 'ICC_PROFILE\0' && body.length > 14) {
    const seq = body[12]!
    const count = body[13]!
    if (seq < 1 || seq > count || icc.has(seq)) return false
    for (const chunk of icc.values()) if (chunk.count !== count) return false
    icc.set(seq, { count, data: body.subarray(14) })
    return true
  }
  return false
}

/** APP2 조각이 1부터 빠짐없이 모였고, 이으면 색상 프로필인지 */
function iccComplete(icc: Map<number, { count: number; data: Uint8Array }>): boolean {
  if (icc.size === 0) return true
  const count = icc.values().next().value!.count
  if (icc.size !== count) return false
  const parts: Uint8Array[] = []
  for (let seq = 1; seq <= count; seq++) parts.push(icc.get(seq)!.data)
  return isIccProfile(Buffer.concat(parts))
}

/** nested는 JFXX 안의 작은 JPEG 그림이다. 그 안에는 다시 JFXX를 두지 않는다. */
function inspectJpeg(bytes: Uint8Array, nested = false): { width: number; height: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new ImageError('CORRUPT')
  const icc = new Map<number, { count: number; data: Uint8Array }>()
  const view = viewOf(bytes)
  let size: { width: number; height: number } | null = null
  let scanned = false
  let at = 2
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) {
      // 압축 데이터 안. 0xFF 뒤에 0x00(채움)이나 RSTn이 아닌 것이 오면 다음 구간이다.
      if (!scanned) throw new ImageError('CORRUPT')
      const next = bytes.indexOf(0xff, at)
      if (next < 0) throw new ImageError('CORRUPT')
      at = next
      continue
    }
    const marker = bytes[at + 1]!
    if (marker === 0xff) { at += 1; continue }
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      if (!scanned) throw new ImageError('CORRUPT')
      at += 2
      continue
    }
    if (marker === 0xd9) {
      if (!size || !scanned) throw new ImageError('CORRUPT')
      if (at + 2 !== bytes.length) throw new ImageError('CORRUPT')
      if (!iccComplete(icc)) throw new ImageError('METADATA', 'JPEG APP2가 색상 프로필이 아니다')
      return size
    }
    if (marker === 0xd8 || marker === 0x01) throw new ImageError('CORRUPT')
    if (at + 4 > bytes.length) throw new ImageError('CORRUPT')
    const length = view.getUint16(at + 2)
    if (length < 2 || at + 2 + length > bytes.length) throw new ImageError('CORRUPT')
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      if (!checkApp(bytes, at, marker, length, nested, icc)) throw new ImageError('METADATA', `JPEG 구간 ${marker.toString(16)}`)
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isFrame) {
      if (length < 8 || size) throw new ImageError('CORRUPT')
      size = { width: view.getUint16(at + 7), height: view.getUint16(at + 5) }
    }
    if (marker === 0xda) {
      if (!size) throw new ImageError('CORRUPT')
      scanned = true
    }
    at += 2 + length
  }
  throw new ImageError('CORRUPT')
}

/**
 * 받은 파일을 직접 확인한다(M3-6 기준 1). 해시, 종류, 크기, 픽셀 크기를 내용에서 다시 구하고,
 * 형식이 아니거나 깨졌거나 부가 정보가 있거나 한도를 넘으면 ImageError를 던진다.
 *
 * declaredType은 요청의 Content-Type이다. 이미지 종류를 밝혔는데 내용과 다르면 위장한 파일로 보고 거절한다.
 * declaredHash가 있으면 내용의 해시와 같아야 한다(보내는 쪽이 앱의 id를 그대로 보낸다).
 */
export function inspectImage(bytes: Uint8Array, limits: ImageLimits, declared: { type?: string; hash?: string } = {}): InspectedImage {
  if (bytes.length > limits.maxBytes) throw new ImageError('TOO_LARGE')
  const type = detectType(bytes)
  if (!type) throw new ImageError('UNSUPPORTED_TYPE')
  const claimed = declared.type?.split(';')[0]?.trim().toLowerCase()
  if (claimed && claimed !== 'application/octet-stream' && claimed !== type) throw new ImageError('TYPE_MISMATCH')
  const { width, height } = type === 'image/png' ? inspectPng(bytes) : inspectJpeg(bytes)
  if (width < 1 || height < 1) throw new ImageError('CORRUPT')
  if (Math.max(width, height) > limits.maxSide) throw new ImageError('TOO_LARGE')
  const hash = sha256Hex(bytes)
  if (declared.hash !== undefined && declared.hash.toLowerCase() !== hash) throw new ImageError('HASH_MISMATCH')
  return { hash, type, size: bytes.length, width, height, id: imageId(hash, type) }
}
