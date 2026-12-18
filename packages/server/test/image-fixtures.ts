import { deflateSync } from 'node:zlib'

const text = (value: string) => Buffer.from(value, 'latin1')
const u32 = (value: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(value >>> 0)
  return b
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export const pngChunk = (type: string, body: Uint8Array = Buffer.alloc(0)) => {
  const content = Buffer.concat([text(type), body])
  return Buffer.concat([u32(body.length), content, u32(crc32(content))])
}

/**
 * 실제로 그릴 수 있는 RGB PNG. seed로 픽셀 값을 바꿔 서로 다른 파일(다른 해시)을 만든다.
 * extra는 IDAT 앞에 넣을 구간이다.
 */
export function png(options: { width?: number; height?: number; seed?: number; extra?: Buffer[]; trailing?: Buffer } = {}): Buffer {
  const { width = 4, height = 3, seed = 0 } = options
  const rows: number[] = []
  for (let y = 0; y < height; y++) {
    rows.push(0)
    for (let x = 0; x < width; x++) rows.push((x * 40 + seed) & 255, (y * 60 + seed * 7) & 255, (seed * 13) & 255)
  }
  return Buffer.concat([
    text('\x89PNG\r\n\x1a\n'),
    pngChunk('IHDR', Buffer.from([...u32(width), ...u32(height), 8, 2, 0, 0, 0])),
    ...(options.extra ?? []),
    pngChunk('IDAT', deflateSync(Buffer.from(rows))),
    pngChunk('IEND'),
    ...(options.trailing ? [options.trailing] : []),
  ])
}

/** JPEG 구간 하나 */
export const jpegSegment = (marker: number, body: Uint8Array) =>
  Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body])

/**
 * 구조만 맞춘 JPEG(서버는 압축 데이터를 풀지 않고 구간만 본다). 압축 데이터에 채움(FF 00)과 RST 표식을 넣는다.
 * segments는 SOF 앞에 넣을 구간이다.
 */
export function jpeg(options: { width?: number; height?: number; seed?: number; segments?: Buffer[]; trailing?: Buffer } = {}): Buffer {
  const { width = 640, height = 480, seed = 0 } = options
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(0xe0, Buffer.from([...text('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0])),
    ...(options.segments ?? []),
    jpegSegment(0xdb, Buffer.from([0, ...new Array(64).fill(1)])),
    jpegSegment(0xc0, Buffer.from([8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0])),
    jpegSegment(0xc4, Buffer.from([0, ...new Array(16).fill(0)])),
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([seed & 255, 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0x78]),
    Buffer.from([0xff, 0xd9]),
    ...(options.trailing ? [options.trailing] : []),
  ])
}

/** GPS IFD를 가리키는 EXIF(APP1) */
export const exifWithGps = () => {
  const tiff = Buffer.from([
    0x4d, 0x4d, 0, 42, 0, 0, 0, 8,
    0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26,
    0, 0, 0, 0,
    0, 0,
  ])
  return jpegSegment(0xe1, Buffer.concat([text('Exif\0\0'), tiff]))
}

/** 형식만 맞춘 작은 색상 프로필(ICC). 머리글 128바이트, 태그 하나('desc') */
export function iccProfile(text = 'sRGB'): Buffer {
  const tag = Buffer.concat([Buffer.from('desc', 'latin1'), Buffer.alloc(4), Buffer.from(text, 'latin1')])
  const table = 132 + 12
  const size = table + tag.length
  const header = Buffer.alloc(128)
  header.writeUInt32BE(size, 0)
  header.write('appl', 4, 'latin1')
  header.write('mntrRGB XYZ ', 12, 'latin1')
  header.write('acsp', 36, 'latin1')
  const entries = Buffer.alloc(16)
  entries.writeUInt32BE(1, 0)
  entries.write('desc', 4, 'latin1')
  entries.writeUInt32BE(table, 8)
  entries.writeUInt32BE(tag.length, 12)
  return Buffer.concat([header, entries, tag])
}

/** JPEG APP2 ICC_PROFILE 조각들 */
export const iccSegments = (profile: Buffer, parts = 1) => {
  const size = Math.ceil(profile.length / parts)
  return Array.from({ length: parts }, (_, i) =>
    jpegSegment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0', 'latin1'), Buffer.from([i + 1, parts]), profile.subarray(i * size, (i + 1) * size)])))
}

/** PNG iCCP 구간 */
export const iccpChunk = (profile: Buffer) => pngChunk('iCCP', Buffer.concat([Buffer.from('ICC Profile\0\0', 'latin1'), deflateSync(profile)]))
