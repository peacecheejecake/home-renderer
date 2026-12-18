import type { Point } from '@home-renderer/scene-core'
import { dimensionLines, type Bounds, type Drawing, type Shape, type Stroke, type TextShape } from './shapes.ts'

/**
 * 도형 목록을 캔버스에 그리는 얇은 층. 도형을 만드는 일은 하지 않는다.
 * 이 파일만 브라우저의 캔버스를 쓴다.
 */
export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export const FONT_FAMILY = 'system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'

/**
 * 글자 하나를 그리는 함수. ctx는 실제 mm 좌표로 맞춰져 있다(1단위 = 1mm).
 * 한글 글꼴을 직접 넣어야 하는 쪽(예: PDF와 같은 모양의 PNG)은 이것을 바꿔 끼운다.
 * text.width를 넘지 않게 그려야 배치할 때 정한 대로 겹치지 않는다.
 */
export type TextPainter = (ctx: Context2D, text: TextShape) => void

export const paintText: TextPainter = (ctx, text) => {
  ctx.save()
  ctx.translate(text.at.x, text.at.y)
  ctx.rotate((text.angle * Math.PI) / 180)
  ctx.font = `${text.size}px ${FONT_FAMILY}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  // 선 위에 올라간 글자도 읽히게 흰 테두리를 먼저 그린다.
  ctx.lineJoin = 'round'
  ctx.lineWidth = text.size * 0.25
  ctx.strokeStyle = '#ffffff'
  ctx.strokeText(text.text, 0, 0, text.width)
  ctx.fillStyle = text.color
  ctx.fillText(text.text, 0, 0, text.width)
  ctx.restore()
}

export interface DrawOptions {
  /** 실제 1mm가 몇 픽셀인지 */
  pxPerMm: number
  /** 캔버스 왼쪽 위에 올 도면 좌표 */
  origin: Point
  /** 없으면 투명하게 둔다. */
  background?: string
  textPainter?: TextPainter
}

function path(ctx: Context2D, points: readonly Point[], close: boolean) {
  points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
  if (close) ctx.closePath()
}

function applyStroke(ctx: Context2D, stroke: Stroke, pxPerMm: number) {
  ctx.strokeStyle = stroke.color
  // 아주 얇은 선이 작은 그림에서 사라지지 않게 최소 0.5px로 그린다.
  ctx.lineWidth = Math.max(stroke.width, 0.5 / pxPerMm)
  ctx.setLineDash(stroke.dash ?? [])
}

function drawShape(ctx: Context2D, shape: Shape, pxPerMm: number, paint: TextPainter) {
  switch (shape.type) {
    case 'polygon': {
      ctx.beginPath()
      path(ctx, shape.outline, true)
      for (const hole of shape.holes) path(ctx, hole, true)
      if (shape.fill) {
        ctx.fillStyle = shape.fill
        ctx.fill('evenodd')
      }
      if (shape.stroke) {
        applyStroke(ctx, shape.stroke, pxPerMm)
        ctx.stroke()
      }
      return
    }
    case 'line':
      ctx.beginPath()
      path(ctx, shape.points, false)
      applyStroke(ctx, shape.stroke, pxPerMm)
      ctx.stroke()
      return
    case 'arc': {
      const angle = (p: Point) => Math.atan2(p.y - shape.center.y, p.x - shape.center.x)
      ctx.beginPath()
      ctx.arc(shape.center.x, shape.center.y, shape.radius, angle(shape.from), angle(shape.to), !shape.clockwise)
      applyStroke(ctx, shape.stroke, pxPerMm)
      ctx.stroke()
      return
    }
    case 'text':
      if (shape.leader) {
        ctx.beginPath()
        path(ctx, shape.leader, false)
        applyStroke(ctx, { color: shape.color, width: shape.size * 0.05 }, pxPerMm)
        ctx.stroke()
      }
      paint(ctx, shape)
      return
    case 'dimension':
      applyStroke(ctx, shape.stroke, pxPerMm)
      ctx.beginPath()
      for (const line of dimensionLines(shape)) path(ctx, line, false)
      ctx.stroke()
      drawShape(ctx, shape.text, pxPerMm, paint)
      return
  }
}

/** 도면을 캔버스에 그린다. 캔버스의 크기와 변환은 호출한 쪽이 정하고, 그린 뒤 원래대로 돌려 놓는다. */
export function drawDrawing(ctx: Context2D, drawing: Drawing, options: DrawOptions) {
  const { pxPerMm, origin } = options
  const paint = options.textPainter ?? paintText
  ctx.save()
  if (options.background) {
    ctx.fillStyle = options.background
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  }
  ctx.setTransform(pxPerMm, 0, 0, pxPerMm, -origin.x * pxPerMm, -origin.y * pxPerMm)
  ctx.lineCap = 'butt'
  for (const shape of drawing.shapes) drawShape(ctx, shape, pxPerMm, paint)
  ctx.restore()
}

/**
 * 캔버스 한도. iOS Safari는 넓이가 16,777,216픽셀(4096×4096)을 넘는 캔버스를 그리지 않는다.
 * 한 변의 길이는 기기마다 다르므로 넓이 한도와 같은 4096으로 보수적으로 잡는다. [가정: 실기기 미확인]
 */
export const CANVAS_LIMIT = { pixels: 16_777_216, side: 4096 } as const

export interface CanvasFit {
  width: number
  height: number
  pxPerMm: number
  origin: Point
  /** 한도 때문에 요청한 해상도보다 줄였는지 */
  reduced: boolean
}

/** 도면이 여백과 함께 들어가는 캔버스 크기. 한도를 넘으면 해상도를 줄인다. */
export function fitCanvas(bounds: Bounds, pxPerMm: number, margin = 0): CanvasFit {
  if (!(pxPerMm > 0)) throw new RangeError('해상도는 0보다 커야 합니다')
  const w = bounds.maxX - bounds.minX + 2 * margin
  const h = bounds.maxY - bounds.minY + 2 * margin
  const limit = Math.min(
    CANVAS_LIMIT.side / Math.max(w, 1e-9),
    CANVAS_LIMIT.side / Math.max(h, 1e-9),
    Math.sqrt(CANVAS_LIMIT.pixels / Math.max(w * h, 1e-9)),
  )
  // 올림한 크기가 한도를 넘지 않도록 조금 덜 쓴다.
  const scale = pxPerMm <= limit ? pxPerMm : limit * 0.999
  return {
    width: Math.max(1, Math.min(CANVAS_LIMIT.side, Math.ceil(w * scale))),
    height: Math.max(1, Math.min(CANVAS_LIMIT.side, Math.ceil(h * scale))),
    pxPerMm: scale,
    origin: { x: bounds.minX - margin, y: bounds.minY - margin },
    reduced: scale < pxPerMm,
  }
}

export interface PngOptions {
  /** 실제 1mm가 몇 픽셀인지. 기본 0.2(1:50 도면에서 종이 1mm가 10픽셀) */
  pxPerMm?: number
  /** 도면 둘레의 여백(실제 mm). 기본은 종이 위 5mm */
  margin?: number
  background?: string
  textPainter?: TextPainter
}

export interface PngResult extends CanvasFit {
  blob: Blob
}

/** 도면을 PNG로 만든다. 브라우저에서만 쓴다. 그릴 도형이 없으면 오류다. */
export async function drawingToPng(drawing: Drawing, options: PngOptions = {}): Promise<PngResult> {
  if (!drawing.bounds) throw new Error(drawing.notices[0]?.message ?? '그릴 것이 없습니다')
  const fit = fitCanvas(drawing.bounds, options.pxPerMm ?? 0.2, options.margin ?? 5 * drawing.scale)
  const canvas: HTMLCanvasElement | OffscreenCanvas = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(fit.width, fit.height)
    : Object.assign(document.createElement('canvas'), { width: fit.width, height: fit.height })
  const ctx = canvas.getContext('2d') as Context2D | null
  if (!ctx) throw new Error('캔버스를 만들 수 없습니다')
  drawDrawing(ctx, drawing, {
    pxPerMm: fit.pxPerMm, origin: fit.origin, background: options.background ?? '#ffffff',
    ...(options.textPainter && { textPainter: options.textPainter }),
  })
  const blob = 'convertToBlob' in canvas
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG를 만들 수 없습니다'))), 'image/png'))
  // 다 쓴 캔버스의 메모리를 바로 돌려준다. iOS는 캔버스 메모리 합계에도 한도가 있다.
  canvas.width = 0
  canvas.height = 0
  return { ...fit, blob }
}
