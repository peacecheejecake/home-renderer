/// <reference path="./vendor.d.ts" />
import type { Font } from 'fontkit'
import type PDFDocument from 'pdfkit'
import type { Point } from '@home-renderer/scene-core'
import { FONT_FAMILY } from './canvas.ts'
import { INK } from './dimensions.ts'
import {
  PAGE_MARGIN, TITLE_HEIGHT, fittingPages, isPdfScale, pageLabel, pdfLayout, scaleBar,
  type DrawingAt, type PdfLayout, type PdfPage, type PdfScale,
} from './pdf-layout.ts'
import { arcPoints, dimensionLines, TEXT_BOX, type Drawing, type Shape, type Stroke, type TextShape } from './shapes.ts'

/**
 * 도면을 축척에 맞춘 PDF 한 장으로 만든다.
 * PDF 처리기(PDFKit)와 한글 글꼴(Pretendard)은 이 함수를 처음 부를 때 같은 출처에서 불러온다.
 * 앱 첫 화면에 실리지 않게 둘 다 import()로만 부른다.
 */

/** 앱 안에 함께 배포하는 글꼴. 빌드하면 같은 출처의 파일이 된다. */
const FONT_URL = new URL('../fonts/Pretendard-Regular.otf', import.meta.url)

/** 1mm는 72/25.4pt */
const PT = 72 / 25.4

export interface PdfOptions {
  scale: PdfScale
  paper: PdfPage['paper']
  orientation: PdfPage['orientation']
  /** 집 이름 */
  homeName: string
  /** 방 이름. 없으면 도면 제목(층 평면도 등)을 쓴다. */
  roomName?: string
  /** 만든 날. 문자열이면 그대로 쓴다. */
  date: Date | string
  /** 글꼴 파일(OTF). 없으면 앱에 든 Pretendard를 받아 쓴다. Node 시험에서 넘긴다. */
  font?: Uint8Array
}

export type PdfNoticeCode =
  /** 글꼴에 없는 글자를 이 기기의 글꼴로 그린 그림으로 넣었다. 그 글자는 검색·복사되지 않는다. */
  | 'GLYPH_AS_IMAGE'
  /** 글꼴에 없는 글자를 그림으로도 그릴 수 없어 '?'로 바꿨다 */
  | 'GLYPH_REPLACED'

export interface PdfNotice {
  code: PdfNoticeCode
  message: string
  /** 해당 글자들(문자소 단위, 중복 없이) */
  chars: string[]
}

export type PdfResult =
  | {
    ok: true
    bytes: Uint8Array
    blob: Blob
    page: PdfPage
    layout: PdfLayout
    notices: PdfNotice[]
  }
  | {
    ok: false
    /** DOES_NOT_FIT: 이 조합에 자르지 않고 들어가지 않는다. EMPTY: 그릴 것이 없다. */
    reason: 'DOES_NOT_FIT' | 'EMPTY'
    message: string
    /** 들어가는 조합. 도면을 함수로 주면 다른 축척까지 찾는다. */
    fits: PdfPage[]
  }

interface Tools {
  PDFDocument: typeof PDFDocument
  font: Font
}

let shared: Promise<Tools> | null = null

async function loadTools(bytes?: Uint8Array): Promise<Tools> {
  const load = async () => {
    const [{ default: Doc }, fontkit, data] = await Promise.all([
      import('pdfkit'),
      import('fontkit'),
      bytes ?? fetch(FONT_URL).then(async (response) => {
        if (!response.ok) throw new Error(`PDF 글꼴을 받지 못했습니다(${response.status})`)
        return new Uint8Array(await response.arrayBuffer())
      }),
    ])
    return { PDFDocument: Doc, font: fontkit.create(data) }
  }
  if (bytes) return load()
  // 글꼴을 해석하는 데 시간이 들어 한 번 읽은 것을 계속 쓴다. 실패하면 다음에 다시 시도한다.
  shared ??= load().catch((error: unknown) => {
    shared = null
    throw error
  })
  return shared
}

/** PDF 처리기와 글꼴을 미리 받아 둔다. 캡처 화면을 열 때 불러 두면 처음 만들 때 기다리지 않는다. */
export function preloadPdf(): Promise<void> {
  return loadTools().then(() => undefined)
}

const formatDate = (date: Date | string) => {
  if (typeof date === 'string') return date
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 도면을 PDF로 만든다. 1:20, 1:30, 1:50, 1:100과 A4·A3, 가로·세로 중에서 고른다.
 * 도면이 칸에 들어가지 않으면 자르지 않고 ok: false와 들어가는 조합을 돌려준다.
 * 도면의 글자 크기와 선 굵기는 축척에 따라 달라지므로, 도면을 함수로 주면 고른 축척으로 만들고
 * 들어가지 않을 때 다른 축척까지 찾는다. 도면을 하나만 주면 그 도면의 축척이 options.scale과 같아야 한다.
 */
export async function drawingToPdf(drawing: Drawing | DrawingAt, options: PdfOptions): Promise<PdfResult> {
  if (!isPdfScale(options.scale)) throw new RangeError('PDF 축척은 1:20, 1:30, 1:50, 1:100 중 하나여야 합니다')
  const target = typeof drawing === 'function' ? drawing(options.scale) : drawing
  if (target.scale !== options.scale) throw new RangeError(`도면의 축척(1:${target.scale})과 고른 축척(1:${options.scale})이 다릅니다`)
  const layout = pdfLayout(target, { paper: options.paper, orientation: options.orientation })
  if (!layout) {
    return { ok: false, reason: 'EMPTY', message: target.notices[0]?.message ?? '그릴 것이 없습니다', fits: [] }
  }
  if (!layout.fits) {
    const fits = fittingPages(drawing)
    const page = pageLabel(layout.page)
    const w = Math.ceil(layout.drawingSize.width)
    const h = Math.ceil(layout.drawingSize.height)
    return {
      ok: false, reason: 'DOES_NOT_FIT', fits,
      message: fits.length > 0
        ? `${page}에는 도면(${w}×${h}mm)이 들어가지 않습니다. 들어가는 조합: ${fits.map(pageLabel).join(', ')}`
        : typeof drawing === 'function'
          ? `${page}에는 도면(${w}×${h}mm)이 들어가지 않고, 고를 수 있는 다른 조합에도 들어가지 않습니다`
          : `${page}에는 도면(${w}×${h}mm)이 들어가지 않고, 1:${options.scale}의 다른 용지와 방향에도 들어가지 않습니다`,
    }
  }
  const tools = await loadTools(options.font)
  const writer = new PdfWriter(tools, layout, target)
  const bytes = await writer.write(options)
  return {
    ok: true, bytes, blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
    page: layout.page, layout, notices: writer.notices(),
  }
}

/** 글자 한 줄을 글꼴에 있는 부분과 없는 부분으로 나눈 조각 */
interface Run {
  text: string
  missing: boolean
  graphemes: string[]
}

const graphemes = new Intl.Segmenter('ko', { granularity: 'grapheme' })

/** 글꼴에 없는 글자를 그릴 그림. 크기는 글자 크기 1에 대한 비율이다. */
interface GlyphImage {
  png: Uint8Array
  /** 글자 크기에 대한 폭 */
  width: number
}

/** 그림으로 그릴 때 글자 크기(px). 1:20 A3에서 크게 찍어도 거칠지 않을 만큼 */
const IMAGE_EM = 96

/** 글자 옆에 흰 테두리를 남기지 않는다. PDF에 같은 글자를 두 번 넣으면 검색과 복사에서 두 번 나온다. */
class PdfWriter {
  private readonly images = new Map<string, GlyphImage | null>()
  private readonly asImage = new Set<string>()
  private readonly replaced = new Set<string>()
  private readonly k: number
  private readonly tools: Tools
  private readonly layout: PdfLayout
  private readonly drawing: Drawing

  constructor(tools: Tools, layout: PdfLayout, drawing: Drawing) {
    this.tools = tools
    this.layout = layout
    this.drawing = drawing
    this.k = PT / layout.page.scale
  }

  notices(): PdfNotice[] {
    const out: PdfNotice[] = []
    if (this.asImage.size > 0) {
      const chars = [...this.asImage]
      out.push({
        code: 'GLYPH_AS_IMAGE', chars,
        message: `PDF 글꼴에 없는 글자(${chars.join(' ')})를 그림으로 넣었습니다. 이 글자는 PDF에서 검색되지 않습니다`,
      })
    }
    if (this.replaced.size > 0) {
      const chars = [...this.replaced]
      out.push({ code: 'GLYPH_REPLACED', chars, message: `PDF 글꼴에 없는 글자(${chars.join(' ')})를 '?'로 바꿨습니다` })
    }
    return out
  }

  /** 도면 좌표(실제 mm)를 종이의 pt로 */
  private p(point: Point): [number, number] {
    const { offset, page } = this.layout
    return [(offset.x + point.x / page.scale) * PT, (offset.y + point.y / page.scale) * PT]
  }

  /**
   * 문자소(사람이 한 글자로 보는 단위) 단위로 나눈다. 키캡 이모지(1️⃣)처럼 일부 글자만 글꼴에 있는 문자소를
   * 글꼴과 그림으로 쪼개면 모양이 깨지므로, 빠진 글자가 하나라도 있으면 문자소 전체를 그림으로 넣는다.
   * 탭·줄바꿈 같은 공백 문자는 한 줄 글자에서 공백으로 읽는다(에이전트가 넣은 이름에 들어올 수 있다).
   */
  private runs(text: string): Run[] {
    const runs: Run[] = []
    for (const { segment } of graphemes.segment(text.replace(/\s/gu, ' '))) {
      const missing = [...segment].some((char) => !this.tools.font.hasGlyphForCodePoint(char.codePointAt(0)!))
      const last = runs.at(-1)
      if (last && last.missing === missing) {
        last.text += segment
        last.graphemes.push(segment)
      } else {
        runs.push({ text: segment, missing, graphemes: [segment] })
      }
    }
    return runs
  }

  /** 글꼴에 없는 조각을 미리 그림으로 만들어 둔다. 그림을 만드는 일은 비동기라 PDF를 쓰기 전에 한다. */
  private async prepare(texts: { text: string; color: string }[]) {
    for (const { text, color } of texts) {
      for (const run of this.runs(text)) {
        const key = `${color}\u0000${run.text}`
        if (!run.missing || this.images.has(key)) continue
        this.images.set(key, await glyphImage(run.text, color))
      }
    }
  }

  private width(run: Run, size: number, color: string): number {
    if (!run.missing) return (this.tools.font.layout(run.text).advanceWidth / this.tools.font.unitsPerEm) * size
    const image = this.images.get(`${color}\u0000${run.text}`)
    if (image) return image.width * size
    return (this.tools.font.layout('?'.repeat(run.graphemes.length)).advanceWidth / this.tools.font.unitsPerEm) * size
  }

  /**
   * 글자 한 줄. (x, y)는 정렬 기준점이고 y는 글자 높이의 가운데다. 단위는 pt.
   * maxWidth보다 길면 가로로만 줄인다(캔버스의 fillText maxWidth와 같다).
   */
  private text(doc: PDFDocument, value: string, x: number, y: number, o: {
    size: number; angle?: number; align?: 'left' | 'center' | 'right'; maxWidth?: number; color?: string
  }) {
    const color = o.color ?? INK
    const runs = this.runs(value)
    const widths = runs.map((run) => this.width(run, o.size, color))
    const total = widths.reduce((a, b) => a + b, 0)
    const squeeze = o.maxWidth && total > o.maxWidth ? o.maxWidth / total : 1
    const shown = total * squeeze
    const start = o.align === 'left' ? 0 : o.align === 'right' ? -shown : -shown / 2
    doc.save()
    doc.translate(x, y)
    if (o.angle) doc.rotate(o.angle)
    doc.translate(start, 0)
    if (squeeze !== 1) doc.scale(squeeze, 1)
    doc.fillColor(color).fontSize(o.size)
    let cursor = 0
    runs.forEach((run, i) => {
      if (run.missing) {
        const image = this.images.get(`${color}\u0000${run.text}`)
        for (const grapheme of run.graphemes) (image ? this.asImage : this.replaced).add(grapheme)
        if (image) {
          const h = o.size * TEXT_BOX
          doc.image(image.png, cursor, -h / 2, { width: widths[i]!, height: h })
        } else {
          doc.text('?'.repeat(run.graphemes.length), cursor, 0, { lineBreak: false, baseline: 'middle' })
        }
      } else {
        doc.text(run.text, cursor, 0, { lineBreak: false, baseline: 'middle' })
      }
      cursor += widths[i]!
    })
    doc.restore()
  }

  private applyStroke(doc: PDFDocument, stroke: Stroke) {
    doc.lineWidth(stroke.width * this.k).strokeColor(stroke.color)
    const dash = stroke.dash?.map((d) => d * this.k).filter((d) => d > 0)
    if (dash && dash.length > 0) doc.dash(dash)
    else doc.undash()
  }

  private path(doc: PDFDocument, points: readonly Point[], close: boolean) {
    points.forEach((point, i) => {
      const [x, y] = this.p(point)
      if (i === 0) doc.moveTo(x, y)
      else doc.lineTo(x, y)
    })
    if (close) doc.closePath()
  }

  private shape(doc: PDFDocument, shape: Shape) {
    switch (shape.type) {
      case 'polygon': {
        this.path(doc, shape.outline, true)
        for (const hole of shape.holes) this.path(doc, hole, true)
        if (shape.stroke) this.applyStroke(doc, shape.stroke)
        if (shape.fill && shape.stroke) doc.fillAndStroke(shape.fill, shape.stroke.color, 'even-odd')
        else if (shape.fill) doc.fill(shape.fill, 'even-odd')
        else if (shape.stroke) doc.stroke()
        return
      }
      case 'line':
        this.path(doc, shape.points, false)
        this.applyStroke(doc, shape.stroke)
        doc.stroke()
        return
      case 'arc':
        this.path(doc, arcPoints(shape, 48), false)
        this.applyStroke(doc, shape.stroke)
        doc.stroke()
        return
      case 'text':
        this.drawingText(doc, shape)
        return
      case 'dimension':
        this.applyStroke(doc, shape.stroke)
        for (const line of dimensionLines(shape)) this.path(doc, line, false)
        doc.stroke()
        this.drawingText(doc, shape.text)
        return
    }
  }

  private drawingText(doc: PDFDocument, text: TextShape) {
    if (text.leader) {
      this.path(doc, text.leader, false)
      this.applyStroke(doc, { color: text.color, width: text.size * 0.05 })
      doc.stroke()
    }
    const [x, y] = this.p(text.at)
    this.text(doc, text.text, x, y, { size: text.size * this.k, angle: text.angle, maxWidth: text.width * this.k, color: text.color })
  }

  /** 테두리, 제목란, 축척 막대. 단위는 종이 mm를 pt로 바꿔 쓴다. */
  private titleBlock(doc: PDFDocument, options: PdfOptions) {
    const { width: W, height: H, page } = this.layout
    const M = PAGE_MARGIN
    const inner = W - 2 * M
    const top = H - M - TITLE_HEIGHT
    const mm = (v: number) => v * PT
    doc.undash().lineWidth(mm(0.3)).strokeColor(INK)
    doc.rect(mm(M), mm(M), mm(inner), mm(H - 2 * M)).stroke()
    doc.moveTo(mm(M), mm(top)).lineTo(mm(W - M), mm(top)).stroke()

    // 왼쪽: 집과 방
    const left = M + 4
    const leftWidth = inner * 0.4 - 6
    const { heading, subtitle } = this.headings(options)
    this.text(doc, heading, mm(left), mm(top + 6), { size: mm(4), align: 'left', maxWidth: mm(leftWidth) })
    this.text(doc, subtitle, mm(left), mm(top + 12.5), { size: mm(3), align: 'left', maxWidth: mm(leftWidth) })

    // 가운데: 축척과 축척 막대
    const middle = M + inner * 0.42
    const middleWidth = inner * 0.33
    this.text(doc, `축척 ${pageLabel(page)}`, mm(middle), mm(top + 4.5), { size: mm(3), align: 'left', maxWidth: mm(middleWidth) })
    const bar = scaleBar(page.scale)
    const step = bar.length / bar.divisions / page.scale
    const barTop = top + 8
    doc.lineWidth(mm(0.15)).strokeColor(INK)
    for (let i = 0; i < bar.divisions; i++) {
      doc.rect(mm(middle + i * step), mm(barTop), mm(step), mm(1.6))
      if (i % 2 === 0) doc.fillAndStroke(INK, INK)
      else doc.fillAndStroke('#ffffff', INK)
    }
    for (let i = 0; i <= bar.divisions; i++) {
      const value = (i * bar.length) / bar.divisions / 1000
      const label = i === bar.divisions ? `${value}m` : String(value)
      this.text(doc, label, mm(middle + i * step), mm(barTop + 4.6), { size: mm(2.2) })
    }

    // 오른쪽: 날짜와 인쇄 안내
    const right = W - M - 4
    const rightWidth = inner * 0.25 - 4
    this.text(doc, formatDate(options.date), mm(right), mm(top + 6), { size: mm(3), align: 'right', maxWidth: mm(rightWidth) })
    this.text(doc, '검토용, 100%로 인쇄', mm(right), mm(top + 12.5), { size: mm(3), align: 'right', maxWidth: mm(rightWidth) })
  }

  private headings(options: PdfOptions) {
    const kind = this.drawing.kind === 'plan' ? '평면도' : '입면도'
    return {
      heading: options.homeName.trim() || '집',
      subtitle: options.roomName?.trim() ? `${options.roomName.trim()} ${kind}` : this.drawing.title,
    }
  }

  async write(options: PdfOptions): Promise<Uint8Array> {
    const { heading, subtitle } = this.headings(options)
    await this.prepare([
      ...this.drawing.shapes.flatMap((s) => (s.type === 'text' ? [s] : s.type === 'dimension' ? [s.text] : [])),
      ...[heading, subtitle].map((text) => ({ text, color: INK })),
    ])
    const { width, height } = this.layout
    const doc = new this.tools.PDFDocument({
      size: [width * PT, height * PT], margin: 0, autoFirstPage: true, lang: 'ko-KR', displayTitle: true,
      // 브라우저용 PDFKit에는 기본 글꼴(Helvetica) 자료가 없어 처음부터 우리 글꼴을 준다.
      font: this.tools.font,
      info: { Title: `${heading} ${subtitle}`, Creator: 'home-renderer' },
    })
    const done = new Promise<Uint8Array>((resolve, reject) => {
      const chunks: Uint8Array[] = []
      doc.on('data', (chunk) => chunks.push(chunk))
      doc.on('error', reject)
      doc.on('end', () => {
        const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
        let at = 0
        for (const c of chunks) {
          all.set(c, at)
          at += c.length
        }
        resolve(all)
      })
    })
    doc.lineCap('butt').lineJoin('miter')
    for (const shape of this.drawing.shapes) this.shape(doc, shape)
    this.titleBlock(doc, options)
    doc.end()
    return done
  }
}

/**
 * 글꼴에 없는 글자를 이 기기의 글꼴(이모지 글꼴 등)로 그린 PNG. 캔버스가 없는 곳(Node)에서는 null이다.
 * 글자의 가운데가 그림 높이의 가운데에 오게 그린다. 그림 높이는 글자 크기의 TEXT_BOX배다.
 */
async function glyphImage(text: string, color: string): Promise<GlyphImage | null> {
  const height = Math.ceil(IMAGE_EM * TEXT_BOX)
  const make = (w: number, h: number) => (typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(w, h)
    : typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w, height: h }) : null)
  const probe = make(1, 1)
  const measure = probe?.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null | undefined
  if (!probe || !measure) return null
  const font = `${IMAGE_EM}px ${FONT_FAMILY}`
  measure.font = font
  const width = Math.max(1, Math.ceil(measure.measureText(text).width))
  const canvas = make(width, height)!
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null
  if (!ctx) return null
  ctx.font = font
  ctx.textBaseline = 'middle'
  ctx.fillStyle = color
  ctx.fillText(text, 0, height / 2)
  const blob = 'convertToBlob' in canvas
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  canvas.width = 0
  canvas.height = 0
  if (!blob) return null
  return { png: new Uint8Array(await blob.arrayBuffer()), width: width / IMAGE_EM }
}
