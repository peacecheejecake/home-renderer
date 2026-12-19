import { createCanvas, loadImage } from '@napi-rs/canvas'
import { describe, expect, it } from 'vitest'
import { MAX_DECODE_PIXELS, ProductImageError, readImageHeader, reencodeProductImage } from '../../src/fetch/images.ts'
import { inspectImage, LIBRARY_IMAGE_LIMITS } from '../../src/images/format.ts'
import { exifWithGps, jpeg, png, pngChunk } from '../image-fixtures.ts'

/** 받은 이미지 다시 인코딩(M4-12 기준 5) */
async function encoded(format: 'png' | 'jpeg' | 'webp', width: number, height: number): Promise<Buffer> {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'rgba(200, 50, 50, 0.5)'
  ctx.fillRect(0, 0, width, height)
  return format === 'jpeg' ? canvas.encode('jpeg') : format === 'png' ? canvas.encode('png') : canvas.encode('webp')
}

const code = async (promise: () => Promise<unknown>) => {
  try {
    await promise()
  } catch (error) {
    if (error instanceof ProductImageError) return error.code
    throw error
  }
  return 'OK'
}

describe('이미지 머리글', () => {
  it.each(['png', 'jpeg', 'webp'] as const)('%s의 가로·세로를 읽는다', async (format) => {
    expect(readImageHeader(await encoded(format, 37, 21))).toMatchObject({ width: 37, height: 21 })
  })
  it('VP8L(무손실 WebP)', async () => {
    const canvas = createCanvas(30, 17)
    const bytes = await canvas.encode('webp', 100)
    expect(readImageHeader(bytes)).toMatchObject({ type: 'image/webp', width: 30, height: 17 })
  })
  it('다른 형식은 UNSUPPORTED', async () => {
    for (const bytes of [Buffer.from('GIF89a......'), Buffer.from('<svg/>'), Buffer.alloc(0), Buffer.from('BM')]) {
      expect(await code(async () => readImageHeader(bytes))).toBe('UNSUPPORTED')
    }
  })
})

describe('다시 인코딩', () => {
  it('EXIF·글 구간을 지우고 긴 변을 2048로 줄인다', async () => {
    const plain = await encoded('jpeg', 2500, 4000)
    const withExif = Buffer.concat([plain.subarray(0, 2), exifWithGps(), plain.subarray(2)])
    const { bytes, image } = await reencodeProductImage(withExif)
    expect(image).toMatchObject({ type: 'image/jpeg', width: 1280, height: 2048 })
    expect(bytes.includes(Buffer.from('Exif'))).toBe(false)
    expect(() => inspectImage(bytes, LIBRARY_IMAGE_LIMITS)).not.toThrow()

    const tagged = png({ width: 10, height: 10, extra: [pngChunk('tEXt', Buffer.from('Author\0me', 'latin1'))] })
    const again = await reencodeProductImage(tagged)
    expect(again.bytes.includes(Buffer.from('Author'))).toBe(false)
    expect(again.image).toMatchObject({ width: 10, height: 10 })
  })

  it('WebP도 JPEG로 바꾼다', async () => {
    expect((await reencodeProductImage(await encoded('webp', 50, 40))).image).toMatchObject({ type: 'image/jpeg', width: 50, height: 40 })
  })

  it('풀기 전에 픽셀 수를 막는다(압축 폭탄)', async () => {
    const side = Math.ceil(Math.sqrt(MAX_DECODE_PIXELS)) + 1
    const huge = png({ width: 1, height: 1 })
    huge.writeUInt32BE(side, 16)
    huge.writeUInt32BE(side, 20)
    expect(await code(() => reencodeProductImage(huge))).toBe('TOO_LARGE')
    expect(await code(() => reencodeProductImage(jpeg({ width: 20000, height: 10 })))).toBe('TOO_LARGE')
  })

  it('머리글과 푼 크기가 다르면 그리지 않는다(CORRUPT)', async () => {
    const header20 = await encoded('png', 20, 20)
    const other = await loadImage(await encoded('png', 3000, 3000))
    expect(await code(() => reencodeProductImage(header20, { load: async () => other }))).toBe('CORRUPT')
    const same = await loadImage(header20)
    expect(await code(() => reencodeProductImage(header20, { load: async () => same }))).toBe('OK')
  })

  it('머리글과 실제 크기가 다르거나 깨진 그림은 CORRUPT', async () => {
    const real = await encoded('png', 20, 20)
    const lied = Buffer.from(real)
    lied.writeUInt32BE(10, 16)
    expect(await code(() => reencodeProductImage(lied))).toBe('CORRUPT')
    expect(await code(() => reencodeProductImage(real.subarray(0, 40)))).toBe('CORRUPT')
  })
})
