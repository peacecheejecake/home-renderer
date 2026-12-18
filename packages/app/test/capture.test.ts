import * as drawing from '@home-renderer/drawing'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it, vi } from 'vitest'
// drawing의 시험 도구: 글꼴 파일과 PDF를 다시 읽는 함수
import { fontBytes, readPdf } from '../../drawing/test/pdf-check.ts'
import {
  CaptureLoadError, MAX_FILE_NAME_BYTES, captureFileName, captureKind, createCapture, resolutionSize, wallNames, type CaptureTarget, type CaptureTools,
} from '../src/state/capture.ts'

const date = new Date(2026, 11, 18, 9, 30)
const bedroom = 'room-bedroom'
const walls = drawing.elevationWalls(homeScene, bedroom)

/** PNG는 캔버스가 필요해 받은 도면만 남긴다. PDF는 실제로 만들고 글꼴만 파일에서 넣는다. */
function tools(captureScene = vi.fn(async () => new Blob(['3d'], { type: 'image/png' }))) {
  const drawn: drawing.Drawing[] = []
  const pdfCalls: drawing.PdfOptions[] = []
  const fake: CaptureTools = {
    drawing: async () => ({
      ...drawing,
      drawingToPng: async (d: drawing.Drawing) => {
        drawn.push(d)
        return { blob: new Blob(['png'], { type: 'image/png' }), width: 640, height: 480, pxPerMm: 0.2, origin: { x: 0, y: 0 }, reduced: false }
      },
      // 처리기는 미리 받지 않고, 만들 때 글꼴을 파일에서 넣는다.
      preloadPdf: async () => {},
      drawingToPdf: (d: drawing.Drawing | drawing.DrawingAt, options: drawing.PdfOptions) => {
        pdfCalls.push(options)
        return drawing.drawingToPdf(d, { ...options, font: fontBytes() })
      },
    }),
    renderer: async () => ({ captureScene }),
  }
  return { fake, drawn, pdfCalls, captureScene }
}

const plan = (roomId: string | null, more: Partial<Extract<CaptureTarget, { view: 'plan' }>> = {}): CaptureTarget =>
  ({ view: 'plan', levelId: 'level-1', roomId, gaps: false, names: true, dimensions: true, ...more })

describe('파일 이름', () => {
  it('집, 종류, 날짜가 들어가고 쓸 수 없는 글자를 바꾼다', () => {
    expect(captureFileName('우리 집', '거실 평면도', date, 'png')).toBe('우리 집-거실 평면도-2026-12-18.png')
    expect(captureFileName('a/b:c*?', '주방/식당 입면도 위쪽 벽', date, 'pdf')).toBe('a_b_c__-주방_식당 입면도 위쪽 벽-2026-12-18.pdf')
    expect(captureFileName(' .. ', '', date, 'png')).toBe('우리 집-그림-2026-12-18.png')
  })
  it('집과 방 이름이 길어도 전체가 UTF-8 240바이트를 넘지 않고, 날짜와 확장자는 남는다', () => {
    const name = captureFileName('가'.repeat(60), `${'나'.repeat(60)} 입면도 위쪽 벽`, date, 'pdf')
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES)
    expect(name.endsWith('-2026-12-18.pdf')).toBe(true)
    expect(name.startsWith(`${'가'.repeat(33)}-나`)).toBe(true)
    // 이모지를 반으로 가르지 않는다.
    const emoji = captureFileName('🏠'.repeat(80), '평면도', date, 'png')
    expect(new TextEncoder().encode(emoji).length).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES)
    expect(emoji).toBe(`${'🏠'.repeat(25)}-평면도-2026-12-18.png`)
  })
  it('종류는 3D, 층 평면도, 방 평면도, 방과 벽을 밝힌 입면도다', () => {
    expect(captureKind(homeScene, { view: '3d', levelId: 'level-1', mode: 'orbit', viewpoint: null, width: 1, height: 1 })).toBe('3D')
    expect(captureKind(homeScene, plan(null))).toBe('평면도')
    expect(captureKind(homeScene, plan('room-kitchen'))).toBe('주방/식당 평면도')
    expect(captureKind(homeScene, { view: 'elevation', roomId: bedroom, wall: walls[0]!, wallName: '위쪽 벽', names: true, dimensions: true }))
      .toBe('침실 입면도 위쪽 벽')
  })
})

describe('만들기', () => {
  it('평면도 PNG는 고른 방과 넣을 것을 따르고, 간격 치수는 방 하나일 때만 넣는다', async () => {
    const { fake, drawn } = tools()
    const room = await createCapture({ scene: homeScene, homeTitle: '집', target: plan(bedroom, { gaps: true, names: false }), format: { type: 'png' }, date }, fake)
    expect(room).toMatchObject({ ok: true, file: { name: '집-침실 평면도-2026-12-18.png' }, size: { width: 640, height: 480 } })
    const expected = drawing.planDrawing(homeScene, { roomId: bedroom, levelId: 'level-1', gaps: true, names: false, dimensions: true, scale: 50 })
    expect(drawn[0]).toEqual(expected)
    expect(drawn[0]!.shapes.some((s) => s.layer === 'name')).toBe(false)

    await createCapture({ scene: homeScene, homeTitle: '집', target: plan(null, { gaps: true, dimensions: false }), format: { type: 'png' }, date }, fake)
    expect(drawn[1]).toEqual(drawing.planDrawing(homeScene, { levelId: 'level-1', names: true, dimensions: false, scale: 50 }))
    expect(drawn[1]!.shapes.some((s) => s.type === 'dimension')).toBe(false)
  })

  it('받은 장면으로만 만든다. 부른 뒤 집이 바뀌어도 결과에 들어가지 않는다', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { fake } = tools()
    const seen: drawing.Drawing[] = []
    const slow: CaptureTools = {
      ...fake,
      drawing: async () => {
        const module = await fake.drawing()
        return { ...module, drawingToPng: async (d: drawing.Drawing) => { await gate; seen.push(d); return module.drawingToPng(d) } }
      },
    }
    let current = homeScene
    const making = createCapture({ scene: current, homeTitle: '집', target: plan(bedroom), format: { type: 'png' }, date }, slow)
    // 만드는 동안 방 이름을 바꾼다.
    current = { ...homeScene, rooms: { ...homeScene.rooms, [bedroom]: { ...homeScene.rooms[bedroom]!, name: '바뀐 이름' } } }
    release()
    const result = await making
    expect(result).toMatchObject({ ok: true, file: { name: '집-침실 평면도-2026-12-18.png' } })
    const texts = seen[0]!.shapes.flatMap((s) => (s.type === 'text' ? [s.text] : []))
    expect(texts).toContain('침실')
    expect(texts).not.toContain('바뀐 이름')
    expect(current.rooms[bedroom]!.name).toBe('바뀐 이름')
  })

  it('입면도 PDF는 고른 벽면과 축척으로 만들고 집·방 이름과 날짜를 넣는다', async () => {
    const { fake, pdfCalls } = tools()
    const names = wallNames(walls)
    const target: CaptureTarget = { view: 'elevation', roomId: bedroom, wall: walls[0]!, wallName: names[0]!, names: true, dimensions: true }
    const result = await createCapture({
      scene: homeScene, homeTitle: '우리 집', target, format: { type: 'pdf', page: { scale: 50, paper: 'A4', orientation: 'landscape' } }, date,
    }, fake)
    if (!result.ok) throw new Error(result.message)
    expect(result.file.name).toBe(`우리 집-침실 입면도 ${names[0]}-2026-12-18.pdf`)
    expect(result.file.data.type).toBe('application/pdf')
    expect(pdfCalls[0]).toMatchObject({ homeName: '우리 집', roomName: '침실', date, scale: 50, paper: 'A4', orientation: 'landscape' })
    const content = await readPdf(new Uint8Array(await result.file.data.arrayBuffer()))
    expect(content.width).toBeCloseTo(297, 3)
    for (const t of ['우리집', '침실', '2026-12-18', '1:50']) expect(content.text).toContain(t)
    // 미리 보기에 쓰는 도면은 고른 벽면의 입면도다.
    const { wallId, side, at } = walls[0]!
    expect(result.pdf!.drawing).toEqual(drawing.elevationDrawing(homeScene, { roomId: bedroom, wallId, side, at, names: true, dimensions: true, scale: 50 }))
  })

  it('PDF가 용지에 들어가지 않으면 자르지 않고 들어가는 조합을 돌려준다', async () => {
    const { fake } = tools()
    const result = await createCapture({
      scene: homeScene, homeTitle: '집', target: plan(null), format: { type: 'pdf', page: { scale: 20, paper: 'A4', orientation: 'portrait' } }, date,
    }, fake)
    expect(result).toMatchObject({ ok: false, reason: 'DOES_NOT_FIT' })
    if (result.ok) return
    expect(result.fits.length).toBeGreaterThan(0)
    expect(result.fits).not.toContainEqual({ scale: 20, paper: 'A4', orientation: 'portrait' })
  })

  it('3D는 고른 시점과 크기를 그대로 넘기고, 실패는 그대로 던진다', async () => {
    const { fake, captureScene } = tools()
    const viewpoint = { levelId: 'level-1', position: { x: 1000, y: 1000 }, eyeHeight: 1500, heading: 90, pitch: 0 }
    const target: CaptureTarget = { view: '3d', levelId: 'level-1', mode: 'first-person', viewpoint, width: 1920, height: 1080 }
    const result = await createCapture({ scene: homeScene, homeTitle: '집', target, format: { type: 'png' }, date }, fake)
    expect(captureScene).toHaveBeenCalledWith({ scene: homeScene, levelId: 'level-1', mode: 'first-person', viewpoint, width: 1920, height: 1080 })
    expect(result).toMatchObject({ ok: true, file: { name: '집-3D-2026-12-18.png' }, size: { width: 1920, height: 1080 } })

    const failing = tools(vi.fn(async () => { throw Object.assign(new Error('제때 그리지 못했습니다'), { name: 'CaptureError' }) }))
    await expect(createCapture({ scene: homeScene, homeTitle: '집', target, format: { type: 'png' }, date }, failing.fake)).rejects.toThrow('제때')
  })
})

describe('받지 못했을 때', () => {
  it('그리는 코드, PDF 처리기·글꼴, 3D 코드를 받지 못하면 연결을 확인하라는 이유로 알린다', async () => {
    const { fake } = tools()
    const offline = new TypeError('Failed to fetch dynamically imported module')
    const cases: [CaptureTools, CaptureTarget, Parameters<typeof createCapture>[0]['format'], string][] = [
      [{ ...fake, drawing: async () => { throw offline } }, plan(null), { type: 'png' }, '도면을 그리는 데'],
      [{ ...fake, drawing: async () => ({ ...(await fake.drawing()), preloadPdf: async () => { throw new Error('PDF 글꼴을 받지 못했습니다(404)') } }) },
        plan(null), { type: 'pdf', page: { scale: 100, paper: 'A3', orientation: 'landscape' } }, 'PDF를 만드는 데'],
      [{ ...fake, renderer: async () => { throw offline } }, { view: '3d', levelId: 'level-1', mode: 'orbit', viewpoint: null, width: 10, height: 10 }, { type: 'png' }, '3D를 그리는 데'],
    ]
    for (const [t, target, format, what] of cases) {
      const error = await createCapture({ scene: homeScene, homeTitle: '집', target, format, date }, t).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(CaptureLoadError)
      expect((error as Error).message).toBe(`${what} 필요한 파일을 받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요. 계속되면 앱을 새로 고쳐 주세요.`)
    }
  })
})

describe('벽 이름과 해상도', () => {
  it('방 가운데에서 본 방향으로 벽을 부르고, 같은 방향이 여럿이면 번호를 붙인다', () => {
    // 침실은 직사각형이라 네 방향의 벽이 하나씩이다.
    expect(wallNames(walls).sort()).toEqual(['아래쪽 벽', '오른쪽 벽', '왼쪽 벽', '위쪽 벽'])
    const at = (x: number, y: number) => ({ wallId: 'w', side: 'left' as const, wallIds: ['w'], length: 1, at: { x, y } })
    expect(wallNames([at(0, -10), at(5, -10), at(0, 20)])).toEqual(['위쪽 벽 1', '위쪽 벽 2', '아래쪽 벽'])
    expect(wallNames([])).toEqual([])
  })
  it('해상도는 화면 비율을 지키고, 화면과 같게는 기기 배율을 곱한다', () => {
    expect(resolutionSize('screen', { width: 800, height: 600 }, 2)).toEqual({ width: 1600, height: 1200 })
    expect(resolutionSize('fhd', { width: 800, height: 600 }, 2)).toEqual({ width: 1920, height: 1440 })
    expect(resolutionSize('uhd', { width: 600, height: 800 }, 1)).toEqual({ width: 2880, height: 3840 })
  })
})
