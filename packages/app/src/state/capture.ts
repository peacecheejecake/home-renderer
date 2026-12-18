import type {
  Drawing, DrawingAt, ElevationWall, PdfLayout, PdfPage, PdfScale,
} from '@home-renderer/drawing'
import { safeFileName, type OutputFile } from '@home-renderer/platform'
import type { ViewMode } from '@home-renderer/renderer-3d'
import { findEntity, type Scene, type Viewpoint } from '@home-renderer/scene-core'

/**
 * 캡처 창이 만드는 것(CP-1~5): 3D 이미지, 평면도, 입면도를 PNG나 축척 PDF로.
 * 그리는 코드(drawing, renderer-3d)와 PDF 처리기는 쓸 때만 불러온다. 이 파일은 타입만 참조한다.
 */

export interface DrawingChoice {
  /** 방·가구 이름을 넣는지 */
  names: boolean
  /** 치수를 넣는지 */
  dimensions: boolean
}

export type CaptureTarget =
  | { view: '3d'; levelId: string; mode: ViewMode; viewpoint: Viewpoint | null; width: number; height: number }
  /** roomId가 null이면 층 전체. gaps는 방 하나일 때만 쓴다. */
  | ({ view: 'plan'; levelId: string; roomId: string | null; gaps: boolean } & DrawingChoice)
  | ({ view: 'elevation'; roomId: string; wall: ElevationWall; wallName: string } & DrawingChoice)

export type CaptureFormat = { type: 'png' } | { type: 'pdf'; page: PdfPage }

export interface CaptureInput {
  /** 만들기 시작한 때의 장면. 만드는 동안 집이 바뀌어도 이 장면으로 만든다. */
  scene: Scene
  homeTitle: string
  target: CaptureTarget
  format: CaptureFormat
  date: Date
}

export type CaptureResult =
  | {
    ok: true
    file: OutputFile
    /** 사람이 읽을 알림(빠진 것, 그림으로 바꾼 글자 등) */
    notices: string[]
    /** PNG의 픽셀 크기 */
    size?: { width: number; height: number }
    /** PDF면 미리 보기에 쓸 도면과 용지 배치 */
    pdf?: { drawing: Drawing; layout: PdfLayout }
  }
  | {
    ok: false
    reason: 'DOES_NOT_FIT' | 'EMPTY'
    message: string
    /** 들어가는 용지 조합 */
    fits: PdfPage[]
  }

/** 시험에서 바꿔 넣는다. */
export interface CaptureTools {
  drawing(): Promise<typeof import('@home-renderer/drawing')>
  renderer(): Promise<Pick<typeof import('@home-renderer/renderer-3d'), 'captureScene'>>
}

export const defaultTools: CaptureTools = {
  drawing: () => import('@home-renderer/drawing'),
  renderer: () => import('@home-renderer/renderer-3d'),
}

/** 화면과 파일 이름에 쓰는 날짜 */
export function dateText(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const roomName = (scene: Scene, roomId: string) => findEntity(scene, 'rooms', roomId)?.name.trim() || '방'

/** 무엇을 만든 것인지: '3D', '평면도', '거실 평면도', '거실 입면도 위쪽 벽' */
export function captureKind(scene: Scene, target: CaptureTarget): string {
  switch (target.view) {
    case '3d': return '3D'
    case 'plan': return target.roomId === null ? '평면도' : `${roomName(scene, target.roomId)} 평면도`
    case 'elevation': return `${roomName(scene, target.roomId)} 입면도 ${target.wallName}`
  }
}

/** 여러 파일 시스템이 받는 이름 길이는 UTF-8로 255바이트다. 내려받을 때 브라우저가 붙이는 ' (1)'까지 들어가게 여유를 둔다. */
export const MAX_FILE_NAME_BYTES = 240
/** 집 이름이 차지할 수 있는 몫. 나머지는 종류(방과 벽 이름)가 쓴다. */
const HOME_NAME_BYTES = 100
const encoder = new TextEncoder()
const bytes = (text: string) => encoder.encode(text).length

/** UTF-8 바이트 수가 max를 넘지 않게 글자(코드 포인트) 단위로 자른다. 자른 끝의 공백과 마침표는 다시 다듬는다. */
function cutBytes(text: string, max: number, fallback: string): string {
  let used = 0
  let out = ''
  for (const char of text) {
    used += bytes(char)
    if (used > max) break
    out += char
  }
  return out === text ? text : safeFileName(out, fallback)
}

/** '집 이름-종류-날짜.확장자'. 쓸 수 없는 글자는 바꾸고, 전체가 MAX_FILE_NAME_BYTES를 넘지 않게 자른다. */
export function captureFileName(homeTitle: string, kind: string, date: Date, extension: 'png' | 'pdf'): string {
  const tail = `-${dateText(date)}.${extension}`
  const home = cutBytes(safeFileName(homeTitle, '우리 집'), HOME_NAME_BYTES, '우리 집')
  const rest = MAX_FILE_NAME_BYTES - bytes(tail) - bytes(home) - 1
  return `${home}-${cutBytes(safeFileName(kind, '그림'), rest, '그림')}${tail}`
}

/** 그리는 코드나 PDF 처리기·글꼴을 받지 못했다. 화면에 그대로 보여줄 문장이다. */
export class CaptureLoadError extends Error {
  override name = 'CaptureLoadError'
}
const LOAD_FAILED = '필요한 파일을 받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요. 계속되면 앱을 새로 고쳐 주세요.'
const loading = async <T>(load: () => Promise<T>, what: string): Promise<T> => {
  try {
    return await load()
  } catch (error) {
    throw new CaptureLoadError(`${what}${LOAD_FAILED}`, { cause: error })
  }
}

/** 고른 도면을 축척마다 만든다. 글자 크기와 선 굵기가 축척에 따라 달라진다. */
export function drawingAt(tools: typeof import('@home-renderer/drawing'), scene: Scene, target: Exclude<CaptureTarget, { view: '3d' }>): DrawingAt {
  const { names, dimensions } = target
  if (target.view === 'plan') {
    return (scale) => tools.planDrawing(scene, {
      names, dimensions, scale, levelId: target.levelId,
      ...(target.roomId !== null && { roomId: target.roomId, gaps: target.gaps }),
    })
  }
  const { wallId, side, at } = target.wall
  return (scale) => tools.elevationDrawing(scene, { names, dimensions, scale, roomId: target.roomId, wallId, side, at })
}

/**
 * 고른 것을 파일로 만든다. 받은 장면만 쓰므로, 부른 뒤 집이 바뀌어도 결과에 들어가지 않는다.
 * PDF가 용지에 들어가지 않거나 그릴 것이 없으면 ok: false. 그 밖의 실패는 던진다(3D는 CaptureError).
 */
export async function createCapture(input: CaptureInput, tools: CaptureTools = defaultTools): Promise<CaptureResult> {
  const { scene, homeTitle, target, format, date } = input
  const kind = captureKind(scene, target)
  const title = `${homeTitle} ${kind}`
  if (target.view === '3d') {
    const { captureScene } = await loading(tools.renderer, '3D를 그리는 데 ')
    const { levelId, mode, viewpoint, width, height } = target
    const data = await captureScene({ scene, levelId, mode, viewpoint, width, height })
    return { ok: true, file: { data, name: captureFileName(homeTitle, kind, date, 'png'), title }, notices: [], size: { width, height } }
  }
  const drawing = await loading(tools.drawing, '도면을 그리는 데 ')
  const at = drawingAt(drawing, scene, target)
  if (format.type === 'png') {
    const made = at(drawing.DEFAULT_SCALE as PdfScale)
    if (!made.bounds) return { ok: false, reason: 'EMPTY', message: noticeText(made) || '그릴 것이 없습니다.', fits: [] }
    const png = await drawing.drawingToPng(made)
    return {
      ok: true, file: { data: png.blob, name: captureFileName(homeTitle, kind, date, 'png'), title },
      notices: [...made.notices.map((n) => n.message), ...(png.reduced ? ['이 기기에서 만들 수 있는 크기에 맞춰 해상도를 줄였습니다.'] : [])],
      size: { width: png.width, height: png.height },
    }
  }
  const { page } = format
  // 처리기와 글꼴을 먼저 받아 둔다. 받지 못한 것과 만들다 실패한 것을 나눠 알린다.
  await loading(() => drawing.preloadPdf(), 'PDF를 만드는 데 ')
  const result = await drawing.drawingToPdf(at, {
    ...page, homeName: homeTitle, date,
    ...(target.roomId !== null && { roomName: roomName(scene, target.roomId) }),
  })
  if (!result.ok) return { ok: false, reason: result.reason, message: result.message, fits: result.fits }
  const made = at(page.scale)
  return {
    ok: true, file: { data: result.blob, name: captureFileName(homeTitle, kind, date, 'pdf'), title },
    notices: [...made.notices.map((n) => n.message), ...result.notices.map((n) => n.message)],
    pdf: { drawing: made, layout: result.layout },
  }
}

const noticeText = (drawing: Drawing) => drawing.notices.map((n) => n.message).join(' ')

/**
 * 입면도로 볼 벽면의 이름. 방 가운데에서 본 방향(평면도의 위·아래·왼쪽·오른쪽)으로 부르고, 같은 방향이 여럿이면 번호를 붙인다.
 * 평면도에서 누를 벽을 사람이 말로 가리킬 수 있게 한다.
 */
export function wallNames(walls: readonly ElevationWall[]): string[] {
  if (walls.length === 0) return []
  const center = {
    x: walls.reduce((s, w) => s + w.at.x, 0) / walls.length,
    y: walls.reduce((s, w) => s + w.at.y, 0) / walls.length,
  }
  const sides = walls.map(({ at }) => {
    const dx = at.x - center.x
    const dy = at.y - center.y
    return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? '오른쪽' : '왼쪽') : (dy >= 0 ? '아래쪽' : '위쪽')
  })
  const count = new Map<string, number>()
  for (const side of sides) count.set(side, (count.get(side) ?? 0) + 1)
  const seen = new Map<string, number>()
  return sides.map((side) => {
    if (count.get(side) === 1) return `${side} 벽`
    const n = (seen.get(side) ?? 0) + 1
    seen.set(side, n)
    return `${side} 벽 ${n}`
  })
}

/** 같은 벽면인지. 목록을 다시 구해도 고른 것을 이어 간다. */
export const sameWall = (a: ElevationWall, b: Pick<ElevationWall, 'wallId' | 'side' | 'at'>) =>
  a.wallId === b.wallId && a.side === b.side && Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y) < 1

/** 3D 이미지의 해상도 선택 */
export type Resolution = 'screen' | 'fhd' | 'uhd'
export const RESOLUTION_LABEL: Record<Resolution, string> = { screen: '화면과 같게', fhd: '긴 변 1920', uhd: '긴 변 3840' }

/** 화면(CSS 픽셀)과 같은 비율의 이미지 크기 */
export function resolutionSize(resolution: Resolution, view: { width: number; height: number }, pixelRatio: number) {
  const width = Math.max(1, view.width)
  const height = Math.max(1, view.height)
  const long = resolution === 'fhd' ? 1920 : resolution === 'uhd' ? 3840 : Math.max(width, height) * pixelRatio
  const scale = long / Math.max(width, height)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** 3D 화면이 열려 있으면 그 크기, 아니면 창 크기(CSS 픽셀). 보이는 그대로의 구도로 찍는 데 쓴다. */
export function threeViewSize(): { width: number; height: number } {
  const pane = document.querySelector('.editor .three')?.getBoundingClientRect()
  return pane && pane.width > 0 && pane.height > 0
    ? { width: pane.width, height: pane.height }
    : { width: window.innerWidth, height: window.innerHeight }
}
