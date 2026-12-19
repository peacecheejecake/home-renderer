import { fitImageSize, scaleBack, type AiImageInput, type ImageLimits, type ImageSize } from '@home-renderer/ai'
import type { ImageType } from '../images/format.ts'

/**
 * 보낼 이미지 준비(계획 2.4). 모델 한도 크기(fitImageSize)로 서버에서 미리 줄여, 응답 좌표가 보낸 이미지와 1:1로 맞게 한다.
 * 줄인 배율은 작업 결과의 좌표를 되돌릴 때 쓴다. 이미지 한 장을 풀면 4096×4096에서 약 64MB라 서버 전체에서
 * 한 번에 하나만 준비한다(service의 대기열).
 */

/** base64 10MB 한도(ai 패키지) 안에 넉넉히 들도록, 줄이지 않아도 이보다 큰 파일은 JPEG로 다시 쓴다. */
const MAX_SEND_BYTES = 7_000_000

export interface PreparedImage {
  readonly input: AiImageInput
  readonly original: ImageSize
  readonly sent: ImageSize
  readonly scale: { readonly x: number; readonly y: number }
}

let canvasModule: Promise<typeof import('@napi-rs/canvas')> | null = null
const loadCanvas = () => (canvasModule ??= import('@napi-rs/canvas'))

export async function prepareImage(bytes: Uint8Array, type: ImageType, original: ImageSize, limits: ImageLimits): Promise<PreparedImage> {
  const fit = fitImageSize(original.width, original.height, limits)
  const same = fit.width === original.width && fit.height === original.height
  if (same && bytes.length <= MAX_SEND_BYTES) {
    return { input: { mediaType: type, data: bytes }, original, sent: fit, scale: { x: 1, y: 1 } }
  }
  const { createCanvas, loadImage } = await loadCanvas()
  // 바이트만 넘긴다. 문자열을 넘기면 파일이나 주소를 읽는다.
  const image = await loadImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  const canvas = createCanvas(fit.width, fit.height)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, fit.width, fit.height)
  let mediaType: ImageType = type
  let data: Buffer = type === 'image/png' ? await canvas.encode('png') : await canvas.encode('jpeg', 92)
  if (data.length > MAX_SEND_BYTES) {
    // JPEG에는 투명이 없어 투명한 곳이 검게 나간다(투명 바탕의 선 평면도가 통째로 검게 된다). 흰 바탕을 뒤에 깐다.
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, fit.width, fit.height)
    mediaType = 'image/jpeg'
    data = await canvas.encode('jpeg', 85)
  }
  return { input: { mediaType, data }, original, sent: fit, scale: scaleBack(fit, original) }
}
