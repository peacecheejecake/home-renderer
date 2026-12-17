import type { Page } from '@playwright/test'
import type * as floorplan from '../src/index.ts'
import type { renderEdit } from '../src/canvas.ts'
import type { INITIAL_EDIT } from '../src/edit.ts'
import type * as samples from '../demo/samples.ts'

declare global {
  interface Window { floorplan: typeof floorplan; samples: typeof samples; internals: { renderEdit: typeof renderEdit; INITIAL_EDIT: typeof INITIAL_EDIT } }
}

/** 사분면마다 색이 다른 640 x 400 이미지. 왼쪽 위부터 시계 방향으로 빨강, 초록, 흰색, 파랑이다. */
export const makeQuadrants = (page: Page, type: string, width = 640, height = 400): Promise<number[]> =>
  page.evaluate(async ([mime, w, h]) => {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const c = canvas.getContext('2d')!
    for (const [color, x, y] of [['#f00', 0, 0], ['#0f0', w / 2, 0], ['#00f', 0, h / 2], ['#fff', w / 2, h / 2]] as const) {
      c.fillStyle = color
      c.fillRect(x, y, w / 2, h / 2)
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.95))
    return [...new Uint8Array(await blob!.arrayBuffer())]
  }, [type, width, height] as const)

/** 촬영 방향과 위치(37.5, 127)가 든 EXIF 구간을 JPEG에 넣는다. */
export function withExif(jpeg: readonly number[], orientation: number): number[] {
  const u16 = (v: number) => [v >> 8, v & 255]
  const u32 = (v: number) => [0, 0, v >> 8, v & 255]
  const entry = (tag: number, type: number, count: number, value: number[]) => [...u16(tag), ...u16(type), ...u32(count), ...value]
  const degrees = (d: number, m: number) => [...u32(d), ...u32(1), ...u32(m), ...u32(1), ...u32(0), ...u32(1)]
  const gpsAt = 8 + 2 + 2 * 12 + 4
  const dataAt = gpsAt + 2 + 4 * 12 + 4
  const tiff = [
    0x4d, 0x4d, 0, 42, ...u32(8),
    ...u16(2), ...entry(0x0112, 3, 1, [...u16(orientation), 0, 0]), ...entry(0x8825, 4, 1, u32(gpsAt)), ...u32(0),
    ...u16(4),
    ...entry(1, 2, 2, [0x4e, 0, 0, 0]), ...entry(2, 5, 3, u32(dataAt)),
    ...entry(3, 2, 2, [0x45, 0, 0, 0]), ...entry(4, 5, 3, u32(dataAt + 24)), ...u32(0),
    ...degrees(37, 30), ...degrees(127, 0),
  ]
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
  return [0xff, 0xd8, 0xff, 0xe1, ...u16(body.length + 2), ...body, ...jpeg.slice(2)]
}

/** 촬영 방향이 든 EXIF 구간을 WebP에 넣는다. Chromium의 캔버스가 만든, 확장 머리말(VP8X)이 있는 파일이어야 한다. */
export function withWebpExif(webp: readonly number[], orientation: number): number[] {
  const exif = [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0]
  if (webp[15] !== 0x58) throw new Error('확장 머리말이 없는 WebP입니다')
  const body = [...webp.slice(8), 0x45, 0x58, 0x49, 0x46, exif.length, 0, 0, 0, ...exif]
  body[12]! |= 8
  return [0x52, 0x49, 0x46, 0x46, body.length & 255, (body.length >> 8) & 255, body.length >> 16, 0, ...body]
}

export interface Converted {
  error?: string
  type: string
  width: number
  height: number
  /** 사분면 가운데의 색. 왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래 순서 */
  colors: string[]
  bytes: number[]
}

/** 공개 함수로 변환하고 결과를 다시 읽는다. 실패하면 error에 오류 코드가 들어간다. */
export const convert = (page: Page, file: readonly number[] | 'pdf', options: { page?: number; maxSide?: number } = {}) =>
  page.evaluate(async ([data, opts]): Promise<Converted> => {
    const blob = data === 'pdf' ? window.samples.samplePdf() : new Blob([new Uint8Array(data)])
    try {
      const result = await window.floorplan.convertImageFile(blob, opts)
      const bitmap = await createImageBitmap(result.blob)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const c = canvas.getContext('2d')!
      c.drawImage(bitmap, 0, 0)
      const at = (x: number, y: number) => {
        const [r, g, b] = c.getImageData(bitmap.width * x, bitmap.height * y, 1, 1).data
        return [r! > 128 ? 'R' : '', g! > 128 ? 'G' : '', b! > 128 ? 'B' : ''].join('') || '-'
      }
      return {
        type: result.blob.type,
        width: result.width === bitmap.width ? result.width : NaN,
        height: result.height === bitmap.height ? result.height : NaN,
        colors: [at(0.25, 0.25), at(0.75, 0.25), at(0.75, 0.75), at(0.25, 0.75)],
        bytes: [...new Uint8Array(await result.blob.arrayBuffer())],
      }
    } catch (error) {
      const code = error instanceof window.floorplan.FloorplanImageError ? error.code : String(error)
      return { error: code, type: '', width: 0, height: 0, colors: [], bytes: [] }
    }
  }, [file, options] as const)
