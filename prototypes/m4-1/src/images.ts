import { createHash } from 'node:crypto'
import { loadCanvas, readImageInfo, type ImageSize } from './product.ts'

/** 이미지 파일 하나를 읽은 것. bytes는 메타데이터를 지우려고 다시 인코딩한 PNG다. */
export interface SourceImage {
  /** 기록에 남기는 이름(파일 이름, 자른 영역). 경로는 남기지 않는다 */
  readonly name: string
  readonly bytes: Uint8Array
  readonly size: ImageSize
  /** 다시 인코딩한 바이트의 sha256 */
  readonly hash: string
}

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

export const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')

/**
 * 파일 바이트를 (잘라서) PNG로 다시 인코딩한다. 앱은 보내기 전에 브라우저에서 다시 인코딩해 메타데이터를 지우고,
 * 서버는 메타데이터가 있는 이미지를 받지 않는다(M3-6). 실측도 같은 조건이 되게 늘 다시 인코딩한다.
 * 같은 입력이면 같은 바이트가 나와 요청 해시가 안정적이다(같은 캔버스 판에서).
 */
// 한 프로세스 안에서 같은 파일·영역을 다시 인코딩하지 않는다(계획·실행·채점이 같은 이미지를 여러 번 만든다).
const encoded = new Map<string, Promise<SourceImage>>()

export function encodeImage(name: string, file: Uint8Array, crop?: Box, scale = 1): Promise<SourceImage> {
  const key = JSON.stringify([name, sha256(file), crop ?? null, scale])
  let hit = encoded.get(key)
  if (!hit) {
    hit = encodeUncached(name, file, crop, scale)
    encoded.set(key, hit)
    hit.catch(() => encoded.delete(key))
  }
  return hit
}

async function encodeUncached(name: string, file: Uint8Array, crop: Box | undefined, scale: number): Promise<SourceImage> {
  const info = readImageInfo(file)
  if (!info) throw new Error(`${name}: PNG나 JPEG가 아니다`)
  const { createCanvas, loadImage } = loadCanvas()
  const image = await loadImage(Buffer.from(file.buffer, file.byteOffset, file.byteLength))
  const box = crop ?? { x: 0, y: 0, width: info.width, height: info.height }
  if (box.x < 0 || box.y < 0 || box.width < 1 || box.height < 1 || box.x + box.width > info.width || box.y + box.height > info.height) {
    throw new Error(`${name}: 자를 영역이 이미지(${info.width}×${info.height}) 밖이다`)
  }
  const width = Math.max(1, Math.round(box.width * scale))
  const height = Math.max(1, Math.round(box.height * scale))
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  // 투명한 곳이 검게 보이지 않게 흰 바탕을 먼저 깐다(평면도 PNG가 투명 바탕일 수 있다).
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(image, box.x, box.y, box.width, box.height, 0, 0, width, height)
  const bytes = new Uint8Array(await canvas.encode('png'))
  const label = crop ? `${name}[${box.x},${box.y},${box.width}x${box.height}]` : name
  return { name: scale === 1 ? label : `${label}x${scale}`, bytes, size: { width, height }, hash: sha256(bytes) }
}

/** RGBA 픽셀(photo-analysis의 PixelImage 모양) */
export async function decodePixels(bytes: Uint8Array): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const { createCanvas, loadImage } = loadCanvas()
  const image = await loadImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  const canvas = createCanvas(image.width, image.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0)
  const data = ctx.getImageData(0, 0, image.width, image.height)
  return { data: new Uint8ClampedArray(data.data), width: image.width, height: image.height }
}

/**
 * 겹쳐 자른 조각(계획 2.4의 '조각 추가' 방식). cols × rows로 나누고 이웃 조각과 overlap 비율만큼 겹친다.
 * 조각 좌표는 원래 이미지 픽셀이다.
 */
export function tileBoxes(size: ImageSize, cols: number, rows: number, overlap: number): Box[] {
  if (!(Number.isInteger(cols) && Number.isInteger(rows) && cols >= 1 && rows >= 1 && overlap >= 0 && overlap < 0.5)) {
    throw new Error('조각 설정이 잘못되었다')
  }
  const boxes: Box[] = []
  const span = (total: number, n: number, i: number) => {
    const base = total / n
    const pad = base * overlap
    const start = Math.max(0, Math.floor(i * base - pad))
    const end = Math.min(total, Math.ceil((i + 1) * base + pad))
    return [start, end - start] as const
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const [x, width] = span(size.width, cols, c)
      const [y, height] = span(size.height, rows, r)
      boxes.push({ x, y, width, height })
    }
  }
  return boxes
}
