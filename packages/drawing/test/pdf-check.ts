import { readFileSync } from 'node:fs'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'

/** PDF를 pdf.js로 다시 열어 용지, 글자, 선을 꺼낸다. 시험에서만 쓴다. */

export const PT = 72 / 25.4
export const fontBytes = () => new Uint8Array(readFileSync(new URL('../fonts/Pretendard-Regular.otf', import.meta.url)))

type Matrix = [number, number, number, number, number, number]
const mul = (a: Matrix, b: number[]): Matrix => [
  a[0] * b[0]! + a[2] * b[1]!, a[1] * b[0]! + a[3] * b[1]!, a[0] * b[2]! + a[2] * b[3]!, a[1] * b[2]! + a[3] * b[3]!,
  a[0] * b[4]! + a[2] * b[5]! + a[4], a[1] * b[4]! + a[3] * b[5]! + a[5],
]
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
/** pdf.js 경로 자료의 명령마다 인자 수: moveTo, lineTo, curveTo, quadraticCurveTo, closePath */
const ARGS: Record<number, number> = { 0: 2, 1: 2, 2: 6, 3: 4, 4: 0 }

/** 종이 위 mm, 왼쪽 위가 원점인 선분 */
export interface Segment { x1: number; y1: number; x2: number; y2: number; length: number }

export interface PdfContent {
  /** 용지 크기(mm) */
  width: number
  height: number
  pages: number
  /** 글자 조각을 이어 붙인 것(공백 제외) */
  text: string
  segments: Segment[]
  /** 그림이 놓인 자리(mm) */
  images: { x: number; y: number; width: number; height: number }[]
  fonts: string[]
}

export async function readPdf(bytes: Uint8Array): Promise<PdfContent> {
  const task = getDocument({ data: bytes.slice(), verbosity: 0, useSystemFonts: false, disableFontFace: true })
  const doc = await task.promise
  try {
    const page = await doc.getPage(1)
    const [x0, y0, x1, y1] = page.view as [number, number, number, number]
    const H = y1 - y0
    const content = await page.getTextContent()
    const text = content.items.map((i) => ('str' in i ? i.str : '')).join('').replace(/\s+/g, '')
    const ops = await page.getOperatorList()
    const names = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [v, k])) as Record<number, string>
    const stack: Matrix[] = []
    let ctm: Matrix = [1, 0, 0, 1, 0, 0]
    const segments: Segment[] = []
    const images: PdfContent['images'] = []
    const mm = ([x, y]: [number, number]) => [x / PT, (H - y) / PT] as const
    for (let i = 0; i < ops.fnArray.length; i++) {
      const name = names[ops.fnArray[i]!]
      const args = ops.argsArray[i] as unknown[]
      if (name === 'save') stack.push(ctm)
      else if (name === 'restore') ctm = stack.pop() ?? ctm
      else if (name === 'transform') ctm = mul(ctm, args as number[])
      else if (name === 'paintImageXObject') {
        const [a, b] = mm(apply(ctm, 0, 0))
        const [c, d] = mm(apply(ctm, 1, 1))
        images.push({ x: Math.min(a, c), y: Math.min(b, d), width: Math.abs(c - a), height: Math.abs(d - b) })
      } else if (name === 'constructPath') {
        for (const data of args[1] as (ArrayLike<number> | null)[]) {
          if (!data) continue
          let k = 0
          let current: [number, number] | null = null
          let first: [number, number] | null = null
          while (k < data.length) {
            const op = data[k++]!
            const n = ARGS[op] ?? 0
            const a = Array.from({ length: n }, (_, j) => data[k + j]!)
            k += n
            const push = (p: [number, number]) => {
              if (current) {
                const [ax, ay] = mm(current)
                const [bx, by] = mm(p)
                segments.push({ x1: ax, y1: ay, x2: bx, y2: by, length: Math.hypot(bx - ax, by - ay) })
              }
              current = p
            }
            if (op === 0) current = first = apply(ctm, a[0]!, a[1]!)
            else if (op === 1) push(apply(ctm, a[0]!, a[1]!))
            else if (op === 2) current = apply(ctm, a[4]!, a[5]!)
            else if (op === 3) current = apply(ctm, a[2]!, a[3]!)
            else if (op === 4 && first) push(first)
          }
        }
      }
    }
    const fonts = [...new Set(Object.values(content.styles).map((s) => s.fontFamily))]
    return { width: (x1 - x0) / PT, height: H / PT, pages: doc.numPages, text, segments, images, fonts }
  } finally {
    await task.destroy()
  }
}

/** PDF 첫 쪽을 그린 그림. dpi는 1인치당 화소 수 */
export async function renderPdf(bytes: Uint8Array, dpi: number) {
  const { createCanvas } = await import('@napi-rs/canvas')
  const task = getDocument({ data: bytes.slice(), verbosity: 0, useSystemFonts: false, disableFontFace: true })
  const doc = await task.promise
  try {
    const page = await doc.getPage(1)
    const viewport = page.getViewport({ scale: dpi / 72 })
    const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise
    return canvas
  } finally {
    await task.destroy()
  }
}
