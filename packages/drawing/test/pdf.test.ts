import { GlobalFonts, createCanvas } from '@napi-rs/canvas'
import { emptyScene } from '@home-renderer/scene-core'
import { create as createFont } from 'fontkit'
import { describe, expect, test } from 'vitest'
import {
  PAPER_SIZES, PDF_SCALES, drawingToPdf, estimateTextWidth, fittingPages, pdfLayout, planDrawing, scaleBar,
  type Drawing, type PdfOptions, type PdfResult, type PdfScale, type Shape, type TextShape,
} from '../src/index.ts'
import { furnishedScene } from './furnished.ts'
import { ofType } from './helpers.ts'
import { PT, fontBytes, readPdf, renderPdf, type Segment } from './pdf-check.ts'

const font = fontBytes()
const base = { homeName: '우리집', date: '2026-12-18', font } as const
const options = (o: Partial<PdfOptions> & Pick<PdfOptions, 'scale'>): PdfOptions =>
  ({ paper: 'A3', orientation: 'landscape', ...base, ...o })
const made = (r: PdfResult) => {
  if (!r.ok) throw new Error(r.message)
  return r
}

/** 도형만으로 만든 도면. 좌표는 실제 mm다. */
function drawing(scale: PdfScale, shapes: Shape[]): Drawing {
  const points = shapes.flatMap((s) => (s.type === 'line' ? s.points : s.type === 'text' ? [s.at] : []))
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  return {
    kind: 'plan', title: '시험 평면도', scale, shapes, notices: [],
    bounds: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
  }
}
const line = (x1: number, y1: number, x2: number, y2: number, scale: number): Shape => ({
  type: 'line', layer: 'divider', points: [{ x: x1, y: y1 }, { x: x2, y: y2 }], stroke: { color: '#000000', width: 0.3 * scale },
})
const text = (value: string, x: number, y: number, size: number, scale: number): TextShape => ({
  type: 'text', layer: 'name', text: value, at: { x, y }, size: size * scale, width: estimateTextWidth(value, size * scale), angle: 0, color: '#000000',
})

/** 종이 위에서 두 점을 잇는 선분. 방향은 따지지 않는다. */
const near = (segments: Segment[], a: { x: number; y: number }, b: { x: number; y: number }, tolerance: number) =>
  segments.find((s) =>
    (Math.hypot(s.x1 - a.x, s.y1 - a.y) <= tolerance && Math.hypot(s.x2 - b.x, s.y2 - b.y) <= tolerance)
    || (Math.hypot(s.x1 - b.x, s.y1 - b.y) <= tolerance && Math.hypot(s.x2 - a.x, s.y2 - a.y) <= tolerance))

describe('축척 PDF', () => {
  test('네 축척, 두 용지, 두 방향의 용지 크기가 맞다', async () => {
    for (const scale of PDF_SCALES) {
      for (const paper of ['A4', 'A3'] as const) {
        for (const orientation of ['portrait', 'landscape'] as const) {
          const r = made(await drawingToPdf(drawing(scale, [line(0, 0, 50 * scale, 0, scale)]), options({ scale, paper, orientation })))
          const pdf = await readPdf(r.bytes)
          const { width, height } = PAPER_SIZES[paper]
          const [w, h] = orientation === 'portrait' ? [width, height] : [height, width]
          expect(pdf.width).toBeCloseTo(w, 3)
          expect(pdf.height).toBeCloseTo(h, 3)
          expect(pdf.pages).toBe(1)
          expect(r.page).toEqual({ scale, paper, orientation })
          expect(r.blob.type).toBe('application/pdf')
        }
      }
    }
  })

  test('다시 읽은 선의 길이가 축척과 0.1mm 안으로 맞는다', async () => {
    for (const scale of PDF_SCALES) {
      // 가로 5,000mm, 세로 3,000mm, 기운 선 하나. 1:20이면 종이에서 250mm라 A3 가로에 넣는다.
      const d = drawing(scale, [line(0, 0, 5000, 0, scale), line(0, 0, 0, 3000, scale), line(0, 3000, 4000, 0, scale)])
      const r = made(await drawingToPdf(d, options({ scale })))
      const pdf = await readPdf(r.bytes)
      const { offset } = r.layout
      const paper = (x: number, y: number) => ({ x: offset.x + x / scale, y: offset.y + y / scale })
      for (const [a, b, length] of [[paper(0, 0), paper(5000, 0), 5000], [paper(0, 0), paper(0, 3000), 3000], [paper(0, 3000), paper(4000, 0), 5000]] as const) {
        const found = near(pdf.segments, a, b, 0.1)
        expect(found, `1:${scale} ${length}`).toBeDefined()
        expect(Math.abs(found!.length - length / scale)).toBeLessThanOrEqual(0.1)
      }
      // 축척 막대의 전체 길이
      const bar = scaleBar(scale)
      const barSegments = pdf.segments.filter((s) => s.y1 > r.layout.height - 20 && Math.abs(s.y1 - s.y2) < 1e-3 && s.length < 60)
      const xs = barSegments.flatMap((s) => [s.x1, s.x2])
      expect(Math.abs(Math.max(...xs) - Math.min(...xs) - bar.length / scale)).toBeLessThanOrEqual(0.1)
    }
  })

  test('실제 평면도의 모든 직선이 제자리에 축척대로 들어간다', async () => {
    for (const [scale, roomId] of [[50, 'room-living'], [100, undefined]] as const) {
      const d = planDrawing(furnishedScene, { scale, ...(roomId && { roomId }), gaps: true })
      const r = made(await drawingToPdf(d, options({ scale, paper: 'A4' })))
      const pdf = await readPdf(r.bytes)
      const { offset } = r.layout
      const lines = ofType(d, 'line').filter((l) => l.points.length === 2)
      expect(lines.length).toBeGreaterThan(3)
      for (const l of lines) {
        const [a, b] = l.points.map((p) => ({ x: offset.x + p.x / scale, y: offset.y + p.y / scale })) as [{ x: number; y: number }, { x: number; y: number }]
        expect(near(pdf.segments, a, b, 0.1), `${l.ref?.id}`).toBeDefined()
      }
    }
  })

  test('들어가지 않으면 자르지 않고 들어가는 조합을 알려준다', async () => {
    const at = (scale: PdfScale) => planDrawing(furnishedScene, { scale })
    const r = await drawingToPdf(at, options({ scale: 20, paper: 'A4', orientation: 'portrait' }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toBe('DOES_NOT_FIT')
    expect(r.fits.length).toBeGreaterThan(0)
    expect(r.message).toContain('1:20 · A4 세로')
    for (const page of r.fits) expect(pdfLayout(at(page.scale), page)!.fits).toBe(true)
    // 도면이 크게 나오는 축척부터
    expect(r.fits.map((p) => p.scale)).toEqual([...r.fits.map((p) => p.scale)].sort((a, b) => a - b))
    expect(r.fits).toEqual(fittingPages(at))
    // 고른 조합으로 다시 만들면 된다.
    const first = r.fits[0]!
    made(await drawingToPdf(at, options(first)))
    // 도면 하나만 주면 그 축척에서만 찾는다.
    const one = await drawingToPdf(at(20), options({ scale: 20, paper: 'A4', orientation: 'portrait' }))
    expect(one.ok || one.fits.every((p) => p.scale === 20)).toBe(true)
    // 1:20 전체 집(약 8m)은 A4·A3 어디에도 들어가지 않는다.
    expect(fittingPages(at(20))).toEqual([])
  })

  test('잘못된 축척과 빈 도면을 구분해 알린다', async () => {
    const d = drawing(50, [line(0, 0, 1000, 0, 50)])
    await expect(drawingToPdf({ ...d, scale: 40 }, options({ scale: 50 }))).rejects.toThrow(RangeError)
    await expect(drawingToPdf(d, options({ scale: 100 }))).rejects.toThrow('축척')
    await expect(drawingToPdf(d, options({ scale: 25 as PdfScale }))).rejects.toThrow(RangeError)
    const empty = await drawingToPdf(planDrawing(emptyScene(), { scale: 50 }), options({ scale: 50 }))
    expect(empty).toMatchObject({ ok: false, reason: 'EMPTY', fits: [] })
  })

  test('한글 이름, 치수, 제목란의 글자를 다시 읽을 수 있다', async () => {
    const d = planDrawing(furnishedScene, { scale: 50, roomId: 'room-living', gaps: true })
    const r = made(await drawingToPdf(d, options({ scale: 50, paper: 'A4', homeName: '닭볶음탕 앉았던 집', roomName: '거실', date: new Date(2026, 11, 18) })))
    const pdf = await readPdf(r.bytes)
    const squash = (s: string) => s.replace(/\s+/g, '')
    for (const t of [...ofType(d, 'text'), ...ofType(d, 'dimension').map((x) => x.text)]) expect(pdf.text).toContain(squash(t.text))
    for (const t of ['닭볶음탕앉았던집', '거실평면도', '축척1:50·A4가로', '2026-12-18', '검토용,100%로인쇄', '00.511.52m']) {
      expect(pdf.text).toContain(t)
    }
    expect(r.notices).toEqual([])
    // 쓴 글자만 넣으므로 1.5MB 글꼴 전체가 들어가지 않는다.
    expect(r.bytes.length).toBeLessThan(200_000)
  })

  test('받침, 드문 글자, 영문·숫자 섞인 글자의 모양이 빠지지 않는다', async () => {
    // 글자 추출은 ToUnicode만 보므로 모양이 빠져도 통과한다. 그래서 그려서 글꼴로 직접 그린 것과 잉크 양을 비교한다.
    const lines = [
      '닭볶음탕 앉았다 읽었다 값 넋 삶 흙 밟다 없다',
      '똠 뷁 쀍 펲 햏 꽦 쓩 랖 걟 갌 뙠 쌰',
      '거실 Living 3,600×4,200mm (주방/식당) 12.5㎡ ~ 50%',
    ]
    const scale = 50
    const size = 6
    const d = drawing(scale, lines.map((t, i) => text(t, 0, i * 12 * scale, size, scale)))
    const r = made(await drawingToPdf(d, options({ scale })))
    expect((await readPdf(r.bytes)).text).toContain(lines.map((l) => l.replace(/\s+/g, '')).join(''))
    const dpi = 200
    const px = dpi / 25.4
    const page = await renderPdf(r.bytes, dpi)
    GlobalFonts.register(Buffer.from(font), 'PretendardReference')
    // 글자 칸마다 비교한다. 줄 전체로 보면 글자 하나가 빠져도 드러나지 않는다.
    // 두 렌더러의 안티에일리어싱이 달라 같은 글자도 잉크가 10~20% 차이 나므로 범위를 넓게 잡는다.
    // 글자 모양이 빠지면 0에 가깝고, 빈 네모(.notdef)는 테두리뿐이라 이 범위를 크게 벗어난다.
    const shaper = createFont(font)
    const advance = (s: string) => (shaper.layout(s).advanceWidth / shaper.unitsPerEm) * size * px
    lines.forEach((value, i) => {
      const t = d.shapes[i] as TextShape
      const total = advance(value)
      const left = (r.layout.offset.x + t.at.x / scale) * px - total / 2
      const top = (r.layout.offset.y + t.at.y / scale) * px - (size * 0.8) * px
      const h = Math.ceil(size * 1.6 * px)
      const w = Math.ceil(total) + 4
      const shown = page.getContext('2d').getImageData(Math.floor(left) - 2, Math.round(top), w, h)
      const reference = createCanvas(w, h)
      const ctx = reference.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, w, h)
      ctx.fillStyle = '#000000'
      ctx.font = `${size * px}px PretendardReference`
      ctx.textBaseline = 'middle'
      ctx.fillText(value, left - (Math.floor(left) - 2), h / 2)
      const expected = ctx.getImageData(0, 0, w, h)
      let before = ''
      for (const char of value) {
        const from = Math.round(advance(before) + left - (Math.floor(left) - 2))
        before += char
        if (char === ' ') continue
        const to = Math.round(advance(before) + left - (Math.floor(left) - 2))
        const cell = (image: { data: Uint8ClampedArray }) => {
          let n = 0
          for (let y = 0; y < h; y++) for (let x = from; x < to; x++) if (image.data[(y * w + x) * 4]! < 128) n++
          return n
        }
        const [ink, want] = [cell(shown), cell(expected)]
        expect(want, char).toBeGreaterThan(10)
        expect(ink / want, `${value}의 ${char}`).toBeGreaterThan(0.7)
        expect(ink / want, `${value}의 ${char}`).toBeLessThan(1.5)
      }
    })
  })

  test('글꼴에 없는 글자는 빈 네모로 넣지 않고 바꾼 뒤 알린다(캔버스가 없는 곳)', async () => {
    const scale = 50
    const d = drawing(scale, [text('소파 😀 家具', 0, 0, 4, scale), line(0, 500, 2000, 500, scale)])
    const r = made(await drawingToPdf(d, options({ scale, homeName: '韓 집' })))
    const pdf = await readPdf(r.bytes)
    expect(pdf.text).toContain('소파?')
    expect(pdf.text).toContain('??')
    expect(pdf.text).not.toMatch(/[😀家具韓]/u)
    expect(r.notices).toEqual([
      expect.objectContaining({ code: 'GLYPH_REPLACED', chars: ['😀', '家', '具', '韓'] }),
    ])
  })

  test('공백 문자는 공백으로 읽고, 조합 이모지는 문자소째 바꾼다', async () => {
    const scale = 50
    const d = drawing(scale, [text('책장 1\uFE0F\u20E3', 0, 0, 4, scale), line(0, 500, 2000, 500, scale)])
    const r = made(await drawingToPdf(d, options({ scale, homeName: '줄\n바꿈 집', roomName: '거\t실' })))
    const pdf = await readPdf(r.bytes)
    expect(pdf.text).toContain('줄바꿈집')
    expect(pdf.text).toContain('거실평면도')
    // 키캡은 '1'만 글꼴에 있어도 쪼개지 않고 한 글자로 바꾼다.
    expect(pdf.text).toContain('책장?')
    expect(pdf.text).not.toContain('책장1')
    expect(r.notices).toEqual([expect.objectContaining({ code: 'GLYPH_REPLACED', chars: ['1\uFE0F\u20E3'] })])
  })

  test('도면을 하나만 주면 그 축척 안에서만 찾았다고 알린다', async () => {
    const r = await drawingToPdf(planDrawing(furnishedScene, { scale: 20 }), options({ scale: 20, paper: 'A4', orientation: 'portrait' }))
    expect(r).toMatchObject({ ok: false, reason: 'DOES_NOT_FIT', fits: [] })
    if (!r.ok) expect(r.message).toContain('1:20의 다른 용지와 방향에도')
  })

  test('A4 세로에서도 제목란의 축척 막대가 칸 안에 있다', () => {
    const inner = PAPER_SIZES.A4.width - 20
    for (const scale of PDF_SCALES) expect(scaleBar(scale).length / scale + 4).toBeLessThanOrEqual(inner * 0.33)
    expect(PT).toBeCloseTo(2.8346, 4)
  })
})
