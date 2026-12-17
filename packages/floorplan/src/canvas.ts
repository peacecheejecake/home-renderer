import { planRender, type ImageEdit, type Size } from './edit.ts'
import { FloorplanImageError } from './errors.ts'
import { stripMetadata, type ImageFormat } from './format.ts'
import { MAX_SIDE } from './limits.ts'
import { compose, invert, scaling } from './matrix.ts'
import { warpRows } from './warp.ts'

/**
 * 흰색으로 칠한 캔버스를 만든다. 투명한 도면의 검은 선이 어두운 배경에서 사라지지 않게 흰색을 깐다.
 * iOS는 캔버스 메모리가 부족하면 오류 없이 아무것도 그리지 않으므로, 칠한 값을 읽어 확인한다.
 */
export function createCanvas({ width, height }: Size) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (context) {
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
    context.imageSmoothingQuality = 'high'
  }
  if (context?.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) {
    releaseCanvas(canvas)
    throw new FloorplanImageError('MEMORY')
  }
  return { canvas, context }
}

/** Safari는 쓰지 않는 캔버스의 메모리를 늦게 돌려주므로 크기를 0으로 만들어 바로 비운다. */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0
  canvas.height = 0
}

/** 화면에 보일 만큼 줄인 사본 */
export function shrinkCanvas(source: HTMLCanvasElement, size: Size): HTMLCanvasElement {
  const { canvas, context } = createCanvas(size)
  context.drawImage(source, 0, 0, size.width, size.height)
  return canvas
}

const ROWS_PER_STEP = 128

interface RenderOptions { maxSide?: number; signal?: AbortSignal | undefined }

/**
 * 보정을 적용한 새 캔버스를 만든다. size는 보정값이 기준으로 삼은 원본 크기다.
 * source는 같은 이미지를 줄인 것이어도 된다(미리보기).
 */
export async function renderEdit(
  source: HTMLCanvasElement, size: Size, edit: ImageEdit, { maxSide = MAX_SIDE, signal }: RenderOptions = {},
): Promise<HTMLCanvasElement> {
  const target = planRender(size, edit, maxSide)
  // 원근 보정은 픽셀 사이를 이을 뿐 여러 픽셀을 합치지 않아, 크게 줄이면 가는 선이 사라진다.
  // 원본의 크기에 맞춰 편 다음 브라우저의 축소로 줄인다.
  const plan = edit.corners
    ? planRender(size, edit, Math.max(maxSide, Math.ceil(MAX_SIDE * Math.min(1, source.width / size.width))))
    : target
  const toSource = compose(scaling(source.width / size.width, source.height / size.height), plan.toSource)
  const { canvas, context } = createCanvas(plan)
  if (!edit.corners) {
    const [a, c, e, b, d, f] = invert(toSource)
    context.setTransform(a, b, c, d, e, f)
    context.drawImage(source, 0, 0)
    return canvas
  }
  try {
    const pixels = source.getContext('2d')!.getImageData(0, 0, source.width, source.height)
    for (let row = 0; row < plan.height; row += ROWS_PER_STEP) {
      if (row > 0) await new Promise((resolve) => setTimeout(resolve))
      signal?.throwIfAborted()
      const strip = context.createImageData(plan.width, Math.min(ROWS_PER_STEP, plan.height - row))
      warpRows(pixels, strip, toSource, row, plan.toUnit)
      context.putImageData(strip, 0, row)
    }
    if (plan.width === target.width && plan.height === target.height) return canvas
    const shrunk = shrinkCanvas(canvas, { width: target.width, height: target.height })
    releaseCanvas(canvas)
    return shrunk
  } catch (error) {
    releaseCanvas(canvas)
    throw error instanceof RangeError ? new FloorplanImageError('MEMORY', error) : error
  }
}

/** 이미지 데이터와 픽셀 크기. 위치 등 부가 정보가 없다. */
export interface ImageResult extends Size {
  /** image/png 또는 image/jpeg */
  blob: Blob
}

const PNG_LIMIT = 8 * 1024 * 1024

/**
 * 캔버스를 새로 저장하므로 원본의 부가 정보가 따라오지 않고, 브라우저가 새로 넣은 것도 지운다.
 * 도면으로 만든 PNG와 PDF는 선이 번지지 않게 PNG로 남기되, 사진이 들어 있어 너무 커지면 JPEG로 바꾼다.
 */
export async function encodeCanvas(canvas: HTMLCanvasElement, format: ImageFormat): Promise<ImageResult> {
  const { width, height } = canvas
  const toBlob = (type: string) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92))
  let blob = format === 'png' || format === 'pdf' ? await toBlob('image/png') : null
  if (!blob || blob.size > PNG_LIMIT) blob = await toBlob('image/jpeg')
  if (!blob) throw new FloorplanImageError('MEMORY')
  const clean = stripMetadata(new Uint8Array(await blob.arrayBuffer()), blob.type === 'image/png' ? 'png' : 'jpeg')
  return { blob: new Blob([clean], { type: blob.type }), width, height }
}
