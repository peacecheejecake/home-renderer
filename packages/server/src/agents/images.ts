import { drawDrawing, elevationDrawing, fitCanvas, planDrawing, type Context2D, type TextPainter } from '@home-renderer/drawing'
import { ConnectionError, type ImageRequest } from '@home-renderer/mcp'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * 서버에서 에이전트에게 줄 평면도·입면도 PNG를 만든다(M3-16, MC-9). 화면이 없으므로 앱과 같은 도형(drawing)을
 * @napi-rs/canvas로 그린다. 글꼴은 서버에 한글 글꼴이 없을 수 있어 drawing의 PDF 글꼴(Pretendard)을 등록해 쓴다.
 * 3D는 서버에 그릴 장치가 없어 만들지 않는다(계획 1장 '빼는 것').
 * 작업자 스레드(pool.ts)에서 부른다. 계산과 그리기가 주 스레드를 막지 않게 하기 위해서다.
 */

const FAMILY = 'HomeRendererServer'
let canvasModule: Promise<typeof import('@napi-rs/canvas')> | null = null

function loadCanvas() {
  canvasModule ??= import('@napi-rs/canvas').then((module) => {
    const index = fileURLToPath(import.meta.resolve('@home-renderer/drawing'))
    const font = new URL('../fonts/Pretendard-Regular.otf', `file://${index}`)
    module.GlobalFonts.register(readFileSync(font), FAMILY)
    return module
  })
  return canvasModule
}

/** drawing의 paintText와 같게 그리되 등록한 글꼴을 쓴다. */
const painter: TextPainter = (ctx, text) => {
  ctx.save()
  ctx.translate(text.at.x, text.at.y)
  ctx.rotate((text.angle * Math.PI) / 180)
  ctx.font = `${text.size}px ${FAMILY}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.lineWidth = text.size * 0.25
  ctx.strokeStyle = '#ffffff'
  ctx.strokeText(text.text, 0, 0, text.width)
  ctx.fillStyle = text.color
  ctx.fillText(text.text, 0, 0, text.width)
  ctx.restore()
}

export const THREE_D_UNAVAILABLE = '서버 연결에서는 3D 이미지를 만들 수 없습니다. view를 plan이나 elevation으로 바꿔 봅니다.'

export async function renderServerImage(request: ImageRequest): Promise<{ data: string; mimeType: 'image/png'; width: number; height: number }> {
  if (request.view === '3d') throw new ConnectionError('IMAGE_UNAVAILABLE', undefined, THREE_D_UNAVAILABLE)
  const common = { names: request.names, dimensions: request.dimensions }
  let drawing
  try {
    drawing = request.view === 'plan'
      ? planDrawing(request.scene, { ...common, levelId: request.levelId, ...(request.roomId !== undefined && { roomId: request.roomId }) })
      : elevationDrawing(request.scene, { ...common, roomId: request.roomId, wallId: request.wallId, ...(request.at && { at: request.at }) })
  } catch {
    throw new ConnectionError('IMAGE_UNAVAILABLE', undefined, '도면을 그리지 못했습니다')
  }
  // 알림 문장에는 방 이름이 들어 있다. 이름은 집에 적힌 자료라 이유에는 코드만 쓴다(앱과 같다).
  if (!drawing.bounds) throw new ConnectionError('IMAGE_UNAVAILABLE', undefined, `그릴 것이 없습니다(${drawing.notices.map((n) => n.code).join(', ') || 'EMPTY'})`)
  const long = Math.max(drawing.bounds.maxX - drawing.bounds.minX, drawing.bounds.maxY - drawing.bounds.minY, 1)
  const margin = 5 * drawing.scale
  const fit = fitCanvas(drawing.bounds, request.maxSide / (long + 2 * margin), margin)
  const { createCanvas } = await loadCanvas()
  const canvas = createCanvas(fit.width, fit.height)
  const ctx = canvas.getContext('2d') as unknown as Context2D
  drawDrawing(ctx, drawing, { pxPerMm: fit.pxPerMm, origin: fit.origin, background: '#ffffff', textPainter: painter })
  const png = await canvas.encode('png')
  return { data: Buffer.from(png).toString('base64'), mimeType: 'image/png', width: fit.width, height: fit.height }
}
