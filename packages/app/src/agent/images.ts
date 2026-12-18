import { ConnectionError, type ImageRequest } from '@home-renderer/mcp'

export type RenderedImage = { data: string; mimeType: 'image/png'; width: number; height: number }
export type ImageRenderer = (request: ImageRequest) => Promise<RenderedImage>

/**
 * 에이전트가 볼 평면도, 입면도, 3D 이미지를 만든다(M2-14의 7).
 * 3D는 화면 밖에서 그리므로 3D 화면을 열지 않았거나 탭이 뒤에 있어도 된다(requestAnimationFrame을 쓰지 않는다).
 * 공간 사진과 평면도 원본 그림은 drawing과 renderer-3d가 그리지 않으므로 이미지에 들어가지 않는다.
 * 그리는 코드는 쓸 때만 불러온다. 앱을 처음 여는 데 필요하지 않다.
 */
export const renderImage: ImageRenderer = async (request) => {
  try {
    const blob = request.view === '3d' ? await capture(request) : await draw(request)
    return { data: await base64(blob.blob), mimeType: 'image/png', width: blob.width, height: blob.height }
  } catch (error) {
    if (error instanceof ConnectionError) throw error
    // 3D를 그리지 못한 이유(CaptureError)는 정해진 문장이다. 그 밖의 오류 문장은 알 수 없으므로 보내지 않는다.
    const reason = error instanceof Error && error.name === 'CaptureError' ? error.message : undefined
    throw new ConnectionError('IMAGE_UNAVAILABLE', undefined, reason)
  }
}

async function draw(request: Extract<ImageRequest, { view: 'plan' | 'elevation' }>) {
  const { planDrawing, elevationDrawing, drawingToPng } = await import('@home-renderer/drawing')
  const common = { names: request.names, dimensions: request.dimensions }
  const drawing = request.view === 'plan'
    ? planDrawing(request.scene, { ...common, levelId: request.levelId, ...(request.roomId !== undefined && { roomId: request.roomId }) })
    : elevationDrawing(request.scene, { ...common, roomId: request.roomId, wallId: request.wallId, ...(request.at && { at: request.at }) })
  // 알림 문장에는 방 이름이 들어 있다. 이름은 집에 적힌 자료라 이유에는 코드만 쓴다.
  if (!drawing.bounds) throw new ConnectionError('IMAGE_UNAVAILABLE', undefined, `그릴 것이 없습니다(${drawing.notices.map((n) => n.code).join(', ') || 'EMPTY'})`)
  // 긴 변이 maxSide가 되는 해상도. 글자를 읽을 수 있도록 너무 작게 줄이지 않는다.
  const long = Math.max(drawing.bounds.maxX - drawing.bounds.minX, drawing.bounds.maxY - drawing.bounds.minY, 1)
  const margin = 5 * drawing.scale
  const pxPerMm = request.maxSide / (long + 2 * margin)
  const png = await drawingToPng(drawing, { pxPerMm, margin })
  return { blob: png.blob, width: png.width, height: png.height }
}

async function capture(request: Extract<ImageRequest, { view: '3d' }>) {
  const { captureScene } = await import('@home-renderer/renderer-3d')
  const blob = await captureScene({
    scene: request.scene, levelId: request.levelId, mode: 'orbit', viewpoint: request.viewpoint, width: request.width, height: request.height,
  })
  return { blob, width: request.width, height: request.height }
}

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let text = ''
  // 한 번에 넘기면 인자 수 한도를 넘는다.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
