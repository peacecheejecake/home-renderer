// 시험용 이미지 바이트. 머리 부분만 맞게 만든다(크기와 형식 읽기에 필요한 만큼).
import { z } from 'zod'
import type { AiRequest } from '../src/index.ts'

export function pngBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33)
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(out.buffer)
  view.setUint32(8, 13)
  out.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  out.set([8, 6, 0, 0, 0], 24)
  return out
}

export function jpegBytes(width: number, height: number): Uint8Array {
  // SOI, APP0(JFIF, 길이 16), SOF0(길이 17), EOI
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9])
}

export const pointSchema = z.object({
  points: z.array(z.object({ x: z.number(), y: z.number(), label: z.string() })),
})
export type Points = z.infer<typeof pointSchema>

/** 픽셀 좌표가 첫 이미지 안인지 보는 요청 */
export function pointRequest(overrides: Partial<AiRequest<Points>> = {}): AiRequest<Points> {
  return {
    feature: 'TEST',
    system: '시험 지시문',
    text: '점을 찾아라',
    images: [{ mediaType: 'image/png', data: pngBytes(800, 600) }],
    schema: pointSchema,
    check: (value, { images }) => {
      const size = images[0]!
      return value.points
        .filter((p) => p.x < 0 || p.y < 0 || p.x > size.width || p.y > size.height)
        .map((p) => `${p.label}: 이미지 밖 (${p.x}, ${p.y})`)
    },
    maxOutputTokens: 4000,
    ...overrides,
  }
}
