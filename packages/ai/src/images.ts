// 이미지 크기와 시각 토큰 계산. 공식 문서 "Coordinates and bounding boxes"의 참조 구현을 옮겼다.
// 이 패키지는 이미지를 줄이지 않는다(캔버스 의존을 두지 않음). 줄이는 쪽(서버)이 fitImageSize로
// 크기를 구해 줄여 보내고, 여기서는 보낼 이미지가 한도 안인지 확인만 한다.

import type { ImageLimits } from './models.ts'

export type AiImageMediaType = 'image/png' | 'image/jpeg'

export interface ImageSize {
  readonly width: number
  readonly height: number
}

/** 28×28 픽셀 한 칸이 시각 토큰 하나다. */
export function countImageTokens(width: number, height: number): number {
  return Math.ceil(width / 28) * Math.ceil(height / 28)
}

// API는 .5를 짝수 쪽으로 반올림한다. Math.round(위로)와 달라 크기가 1픽셀 어긋날 수 있다.
function roundTiesToEven(value: number): number {
  const floor = Math.floor(value)
  if (value - floor !== 0.5) return Math.round(value)
  return floor % 2 === 0 ? floor : floor + 1
}

export function fitsImageLimits(width: number, height: number, limits: ImageLimits): boolean {
  return Math.ceil(width / 28) * 28 <= limits.maxEdge
    && Math.ceil(height / 28) * 28 <= limits.maxEdge
    && countImageTokens(width, height) <= limits.maxTokens
}

/**
 * Claude가 이 이미지를 줄일 크기(덧대기 전). 이미 한도 안이면 그대로다.
 * 서버는 이 크기로 미리 줄여 보내야 응답 좌표가 보낸 이미지와 1:1로 맞는다.
 */
export function fitImageSize(width: number, height: number, limits: ImageLimits): ImageSize {
  if (!(width >= 1 && height >= 1) || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new Error('이미지 크기는 1 이상의 정수여야 한다')
  }
  if (fitsImageLimits(width, height, limits)) return { width, height }
  if (height > width) {
    const turned = fitImageSize(height, width, limits)
    return { width: turned.height, height: turned.width }
  }
  const aspect = width / height
  let lo = 1
  let hi = width
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (fitsImageLimits(mid, Math.max(roundTiesToEven(mid / aspect), 1), limits)) lo = mid
    else hi = mid
  }
  return { width: lo, height: Math.max(roundTiesToEven(lo / aspect), 1) }
}

/** 원래 이미지 좌표 = 보낸 이미지 좌표 × 배율. 줄인 이미지에서 받은 좌표를 되돌릴 때 쓴다. */
export function scaleBack(sent: ImageSize, original: ImageSize): { readonly x: number; readonly y: number } {
  return { x: original.width / sent.width, y: original.height / sent.height }
}

/**
 * PNG·JPEG 바이트에서 형식과 크기를 읽는다. 알 수 없으면 null.
 * 호출하는 쪽이 적은 크기를 믿지 않고 바이트에서 읽어, 좌표 검사의 기준이 실제 이미지와 같게 한다.
 */
export function readImageInfo(data: Uint8Array): (ImageSize & { readonly mediaType: AiImageMediaType }) | null {
  if (data.length >= 24 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) {
    // IHDR는 언제나 첫 덩어리다.
    if (String.fromCharCode(data[12]!, data[13]!, data[14]!, data[15]!) !== 'IHDR') return null
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const width = view.getUint32(16)
    const height = view.getUint32(20)
    return width > 0 && height > 0 ? { mediaType: 'image/png', width, height } : null
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    let i = 2
    while (i + 3 < data.length) {
      if (data[i] !== 0xff) return null
      const marker = data[i + 1]!
      if (marker === 0xff) { i += 1; continue }
      // 길이 없는 표지(RST, SOI, TEM)
      if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) { i += 2; continue }
      if (marker === 0xd9 || marker === 0xda) return null
      const length = (data[i + 2]! << 8) | data[i + 3]!
      if (length < 2) return null
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isSof) {
        if (i + 8 >= data.length) return null
        const height = (data[i + 5]! << 8) | data[i + 6]!
        const width = (data[i + 7]! << 8) | data[i + 8]!
        return width > 0 && height > 0 ? { mediaType: 'image/jpeg', width, height } : null
      }
      i += 2 + length
    }
    return null
  }
  return null
}
