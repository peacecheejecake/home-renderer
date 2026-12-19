import { createCanvas, loadImage } from '@napi-rs/canvas'
import { HIGH_RES_LIMITS } from '@home-renderer/ai'
import { describe, expect, it } from 'vitest'
import { prepareImage } from '../../src/ai/prepare.ts'

describe('보낼 이미지 준비(계획 2.4)', () => {
  it('줄인 PNG가 너무 커 JPEG로 바꾸면 투명한 곳은 흰색이다', async () => {
    const width = 2800
    const height = 2000
    const canvas = createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    const image = ctx.createImageData(width, height)
    // 위쪽 40줄은 투명하고 나머지는 압축되지 않는 잡음이다.
    for (let p = width * 40; p < width * height; p++) {
      image.data[p * 4] = Math.random() * 255
      image.data[p * 4 + 1] = Math.random() * 255
      image.data[p * 4 + 2] = Math.random() * 255
      image.data[p * 4 + 3] = 255
    }
    ctx.putImageData(image, 0, 0)
    const png = await canvas.encode('png')
    const prepared = await prepareImage(png, 'image/png', { width, height }, HIGH_RES_LIMITS)
    expect(prepared.input.mediaType).toBe('image/jpeg')
    expect(Math.max(prepared.sent.width, prepared.sent.height)).toBeLessThanOrEqual(HIGH_RES_LIMITS.maxEdge)
    expect(prepared.scale.x).toBeCloseTo(width / prepared.sent.width, 9)
    const out = await loadImage(Buffer.from(prepared.input.data))
    const check = createCanvas(out.width, out.height)
    const c = check.getContext('2d')
    c.drawImage(out, 0, 0)
    expect(Array.from(c.getImageData(5, 2, 1, 1).data)).toEqual([255, 255, 255, 255])
  }, 30_000)

  it('한도 안의 작은 이미지는 다시 쓰지 않고 그대로 보낸다', async () => {
    const png = await createCanvas(100, 50).encode('png')
    const prepared = await prepareImage(png, 'image/png', { width: 100, height: 50 }, HIGH_RES_LIMITS)
    expect(prepared.input.data).toBe(png)
    expect(prepared.scale).toEqual({ x: 1, y: 1 })
  })
})
