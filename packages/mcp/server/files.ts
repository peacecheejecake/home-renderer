import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { PhotoFile } from '../src/library.ts'

/**
 * 에이전트가 경로로 준 상품 사진을 읽는다(확정 결정: 이미지 파일만, 쓰기 연결에서만).
 * 파일 내용은 앱으로만 보내고, 에이전트에게 돌려주는 글에는 넣지 않는다.
 */

/** 사진 한 장의 상한(바이트). base64로 늘어난 뒤에도 앱과의 메시지 상한(MAX_MESSAGE) 안에 든다. */
export const MAX_PHOTO = 10 * 1024 * 1024

/** 첫 바이트들로 이미지 형식을 알아본다. 확장자는 믿지 않는다. */
export function imageType(head: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to))
  if (head.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => head[i] === b)) return 'image/png'
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (head.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif'
  if (head.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (head.length >= 12 && ascii(4, 8) === 'ftyp' && ['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1'].includes(ascii(8, 12))) return 'image/heic'
  return null
}

export type PhotoRead = { ok: true; file: PhotoFile } | { ok: false; reason: string }

export async function readPhoto(path: string, max = MAX_PHOTO): Promise<PhotoRead> {
  const fail = (reason: string): PhotoRead => ({ ok: false, reason })
  if (!isAbsolute(path)) return fail('path는 절대 경로로 적습니다(예: /Users/이름/Downloads/sofa.png). ~는 쓸 수 없습니다.')
  // 먼저 열고, 연 것을 보고 판정한다. 확인한 뒤에 여는 사이 파일이 FIFO 같은 것으로 바뀌면 열기가 막힐 수 있다.
  // O_NONBLOCK이면 FIFO나 장치를 열어도 막히지 않는다.
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return fail(code === 'ENOENT' || code === 'ENOTDIR' ? '그런 파일이 없습니다.' : code === 'EACCES' ? '그 파일을 읽을 권한이 없습니다.'
      : code === 'EISDIR' ? '폴더는 받지 않습니다. 이미지 파일 하나의 경로를 적습니다.' : '그 파일을 읽지 못했습니다.')
  }
  try {
    const info = await handle.stat()
    if (info.isDirectory()) return fail('폴더는 받지 않습니다. 이미지 파일 하나의 경로를 적습니다.')
    if (!info.isFile()) return fail('보통 파일이 아닙니다. 이미지 파일 하나의 경로를 적습니다.')
    if (info.size === 0) return fail('빈 파일입니다.')
    if (info.size > max) return fail(`파일이 너무 큽니다(${Math.ceil(max / 1024 / 1024)}MB까지). 사진을 줄이거나 필요한 부분만 잘라 저장한 파일을 줍니다.`)
    // 확인한 뒤에 파일이 커졌을 수 있으므로 상한보다 한 바이트 더 읽어 본다.
    const buffer = Buffer.alloc(max + 1)
    let length = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0) break
      length += bytesRead
      if (length > max) return fail(`파일이 너무 큽니다(${Math.ceil(max / 1024 / 1024)}MB까지).`)
    }
    const bytes = buffer.subarray(0, length)
    const type = imageType(bytes.subarray(0, 16))
    if (!type) return fail('이미지 파일이 아닙니다. PNG, JPEG, WebP, GIF, HEIC만 받습니다.')
    return { ok: true, file: { data: bytes.toString('base64'), type, bytes: length } }
  } catch {
    return fail('그 파일을 읽지 못했습니다.')
  } finally {
    await handle.close()
  }
}
