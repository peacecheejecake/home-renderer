import type { PixelImage } from '@home-renderer/photo-analysis'

/**
 * 이미지 주소의 RGBA 픽셀. 긴 변이 maxSide를 넘으면 줄인 사본이다(사진 색, M4-9). 브라우저 전용.
 * 같은 출처(이 기기의 blob 주소, 서버 이미지 경로)라 캔버스가 막히지 않는다.
 */
export async function imagePixels(url: string, maxSide: number): Promise<PixelImage> {
  const image = new Image()
  image.src = url
  await image.decode()
  const { naturalWidth: w, naturalHeight: h } = image
  if (!(w > 0 && h > 0)) throw new Error('이미지를 읽지 못했습니다.')
  const scale = Math.min(1, maxSide / Math.max(w, h))
  const width = Math.max(1, Math.round(w * scale))
  const height = Math.max(1, Math.round(h * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('이미지를 읽지 못했습니다.')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, width, height)
  const { data } = context.getImageData(0, 0, width, height)
  return { data, width, height }
}
