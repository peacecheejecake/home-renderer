import { UserError } from './errors.ts'
import { readImageHeader } from './image-header.ts'

/**
 * 이미지를 담는 파일(집 백업, 라이브러리 내보내기)의 공통 모양:
 * 표식 8바이트, 머리말 길이와 CRC-32(각각 4바이트, little endian), 머리말 JSON, 이미지들을 이어 붙인 것.
 * 압축하지 않는다. 이미지는 이미 압축되어 있고, 압축을 풀며 커지는 파일을 걱정하지 않아도 된다.
 * 이미지를 하나씩 잘라 읽으므로 큰 파일도 한꺼번에 메모리에 올리지 않는다.
 * 머리말의 images에 이미지마다 id, 형식, 바이트 수, CRC-32를 적는다.
 */

/** 남이 만든 파일도 열 수 있으므로 멈추거나 메모리를 다 쓰지 않을 만큼만 받는다. 한 변의 한도는 floorplan이 만드는 이미지의 최댓값과 같다. */
export const FILE_LIMITS = {
  fileBytes: 500 * 1024 * 1024, headerBytes: 10 * 1024 * 1024, images: 500, imageBytes: 32 * 1024 * 1024, imageSide: 4096,
}

export interface ImageEntry { id: string; type: string; size: number; crc: number }

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const byte of bytes) c = TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const preambleLength = (magic: string) => magic.length + 8

/** 저장소에서 이미지를 읽어 모은다. 찾지 못한 id는 missing에 넣고 뺀다. */
export async function collectImages(ids: Iterable<string>, getImage: (id: string) => Promise<Blob | undefined>) {
  const entries: ImageEntry[] = []
  const blobs: Blob[] = []
  const missing = new Set<string>()
  for (const id of new Set(ids)) {
    const blob = await getImage(id)
    if (!blob) {
      missing.add(id)
      continue
    }
    entries.push({ id, type: blob.type, size: blob.size, crc: crc32(new Uint8Array(await blob.arrayBuffer())) })
    blobs.push(blob)
  }
  return { entries, blobs, missing }
}

/** 파일을 만든다. 다시 열 수 없는 크기면 tooBig을 던진다. */
export function writeContainer(magic: string, header: object, images: { entries: ImageEntry[]; blobs: Blob[] }, tooBig: string): Blob {
  const bytes = new TextEncoder().encode(JSON.stringify({ ...header, images: images.entries }))
  const preamble = new Uint8Array(preambleLength(magic))
  preamble.set(new TextEncoder().encode(magic))
  const view = new DataView(preamble.buffer)
  view.setUint32(magic.length, bytes.length, true)
  view.setUint32(magic.length + 4, crc32(bytes), true)
  const file = new Blob([preamble, bytes, ...images.blobs], { type: 'application/octet-stream' })
  if (file.size > FILE_LIMITS.fileBytes || bytes.length > FILE_LIMITS.headerBytes || images.entries.length > FILE_LIMITS.images) {
    throw new UserError(tooBig)
  }
  return file
}

export const damagedFile = (cause?: unknown) => new UserError('파일이 손상되었거나 이 앱의 파일이 아닙니다.', { cause })
const isCount = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max

/** 표식과 머리말을 읽고 검사한다. 맞지 않으면 UserError를 던진다. */
export async function readContainerHeader(file: Blob, magic: string, damaged = damagedFile): Promise<Record<string, unknown>> {
  if (file.size > FILE_LIMITS.fileBytes) throw new UserError('파일이 너무 큽니다.')
  const length = preambleLength(magic)
  let preamble: Uint8Array
  try {
    preamble = new Uint8Array(await file.slice(0, length).arrayBuffer())
  } catch (cause) {
    throw new UserError('파일을 읽지 못했습니다. 다시 골라 주세요.', { cause })
  }
  if (preamble.length < length || new TextDecoder().decode(preamble.subarray(0, magic.length)) !== magic) throw damaged()
  const view = new DataView(preamble.buffer)
  const headerLength = view.getUint32(magic.length, true)
  if (headerLength > FILE_LIMITS.headerBytes || length + headerLength > file.size) throw damaged()
  const headerBytes = new Uint8Array(await file.slice(length, length + headerLength).arrayBuffer())
  if (crc32(headerBytes) !== view.getUint32(magic.length + 4, true)) throw damaged()
  let header: unknown
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(headerBytes))
  } catch (cause) {
    throw damaged(cause)
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header) || !Array.isArray((header as { images?: unknown }).images)) {
    throw damaged()
  }
  return header as Record<string, unknown>
}

/**
 * 머리말 뒤의 이미지를 하나씩 읽어 검사한다. used는 내용이 가리키는 이미지와 적힌 픽셀 크기다.
 * 가리키지 않는 이미지, 빠진 이미지, 크기가 다른 이미지, 남는 바이트가 있으면 UserError를 던진다.
 * decode는 이미지를 실제로 풀어 픽셀 크기를 돌려주고, 풀 수 없으면 예외를 던진다.
 */
export async function readContainerImages(
  file: Blob, magic: string, header: Record<string, unknown>, used: ReadonlyMap<string, readonly { width: number; height: number }[]>,
  decode: (image: Blob) => Promise<{ width: number; height: number }>, damaged = damagedFile,
): Promise<Map<string, Blob>> {
  const list = header.images as Partial<ImageEntry>[]
  if (list.length > FILE_LIMITS.images) throw damaged()
  const headerLength = new DataView(new Uint8Array(await file.slice(0, preambleLength(magic)).arrayBuffer()).buffer).getUint32(magic.length, true)
  const images = new Map<string, Blob>()
  let at = preambleLength(magic) + headerLength
  for (const entry of list) {
    const { id, type, size, crc } = entry ?? {}
    if (typeof id !== 'string' || images.has(id) || !used.has(id) || !isCount(size, FILE_LIMITS.imageBytes) || at + size > file.size) throw damaged()
    const bytes = new Uint8Array(await file.slice(at, at + size).arrayBuffer())
    at += size
    const found = readImageHeader(bytes)
    if (!found || found.type !== type || crc32(bytes) !== crc) throw damaged()
    if (found.width > FILE_LIMITS.imageSide || found.height > FILE_LIMITS.imageSide) throw damaged()
    const blob = new Blob([bytes], { type: found.type })
    const real = await decode(blob).catch((cause: unknown) => { throw damaged(cause) })
    // 크기가 다르면 평면도 그림이 벽과 어긋난 자리에 깔리고, 사진을 자른 자리가 어긋난다.
    if (used.get(id)!.some(({ width, height }) => width !== real.width || height !== real.height)) throw damaged()
    images.set(id, blob)
  }
  if (at !== file.size || images.size !== used.size) throw damaged()
  return images
}

/** 이미지 id마다 적힌 픽셀 크기를 모은다. */
export function usedSizes(list: Iterable<{ imageId: string; width: number; height: number }>) {
  const used = new Map<string, { width: number; height: number }[]>()
  for (const { imageId, width, height } of list) used.set(imageId, [...used.get(imageId) ?? [], { width, height }])
  return used
}
