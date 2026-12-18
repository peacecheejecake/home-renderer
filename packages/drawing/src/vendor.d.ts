// pdfkit과 fontkit은 타입을 함께 배포하지 않는다. 이 모듈이 쓰는 부분만 적는다.

declare module 'fontkit' {
  export interface Font {
    unitsPerEm: number
    hasGlyphForCodePoint(codePoint: number): boolean
    layout(text: string): { advanceWidth: number }
  }
  export function create(data: Uint8Array): Font
}

declare module 'pdfkit' {
  import type { Font } from 'fontkit'

  type Color = string
  interface TextOptions {
    lineBreak?: boolean
    baseline?: 'middle' | 'alphabetic' | 'top' | 'bottom'
    fill?: boolean
    stroke?: boolean
  }
  class PDFDocument {
    constructor(options: {
      size: [number, number]
      margin?: number
      autoFirstPage?: boolean
      font?: Font | Uint8Array
      lang?: string
      displayTitle?: boolean
      info?: { Title?: string; Subject?: string; Creator?: string; Producer?: string }
    })
    on(event: 'data', listener: (chunk: Uint8Array) => void): this
    on(event: 'end', listener: () => void): this
    on(event: 'error', listener: (error: unknown) => void): this
    end(): void
    save(): this
    restore(): this
    translate(x: number, y: number): this
    rotate(angle: number): this
    scale(x: number, y?: number): this
    moveTo(x: number, y: number): this
    lineTo(x: number, y: number): this
    closePath(): this
    rect(x: number, y: number, w: number, h: number): this
    lineWidth(width: number): this
    lineCap(cap: 'butt' | 'round' | 'square'): this
    lineJoin(join: 'miter' | 'round' | 'bevel'): this
    dash(lengths: number[]): this
    undash(): this
    fill(color?: Color, rule?: 'even-odd' | 'non-zero'): this
    stroke(color?: Color): this
    fillAndStroke(fill: Color, stroke: Color, rule?: 'even-odd' | 'non-zero'): this
    fillColor(color: Color): this
    strokeColor(color: Color): this
    fontSize(size: number): this
    text(text: string, x: number, y: number, options?: TextOptions): this
    image(data: Uint8Array, x: number, y: number, options: { width: number; height: number }): this
    page: { count?: number }
    bufferedPageRange(): { start: number; count: number }
  }
  export default PDFDocument
}
