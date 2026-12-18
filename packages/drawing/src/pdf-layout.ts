import type { Drawing } from './shapes.ts'

/**
 * 축척 PDF의 용지 배치. PDF 처리기와 글꼴 없이 계산하므로 화면이 미리 보기와 고를 수 있는 조합을 바로 보여줄 수 있다.
 * 여기의 길이는 모두 종이 위의 mm다.
 */

export const PDF_SCALES = [20, 30, 50, 100] as const
export type PdfScale = (typeof PDF_SCALES)[number]

export const PAPER_SIZES = {
  A4: { width: 210, height: 297 },
  A3: { width: 297, height: 420 },
} as const
export type PaperSize = keyof typeof PAPER_SIZES
export type Orientation = 'portrait' | 'landscape'

/** 축척, 용지, 방향의 한 조합 */
export interface PdfPage {
  scale: PdfScale
  paper: PaperSize
  orientation: Orientation
}

/** 용지 가장자리에서 테두리까지 */
export const PAGE_MARGIN = 10
/** 테두리 안 아래쪽의 제목란 높이 */
export const TITLE_HEIGHT = 18
/** 도면과 테두리·제목란 사이의 여백 */
export const DRAWING_PADDING = 4

export interface PdfLayout {
  page: PdfPage
  /** 용지 크기(방향 반영) */
  width: number
  height: number
  /** 도면을 놓을 수 있는 칸 */
  area: { x: number; y: number; width: number; height: number }
  /** 도면이 차지하는 크기 */
  drawingSize: { width: number; height: number }
  /** 도면 좌표(실제 mm)를 종이 mm로 바꾼다: 종이 = offset + 실제 / scale */
  offset: { x: number; y: number }
  /** 자르지 않고 칸 안에 들어가는지 */
  fits: boolean
}

export const isPdfScale = (scale: number): scale is PdfScale => (PDF_SCALES as readonly number[]).includes(scale)

export function paperSize(paper: PaperSize, orientation: Orientation) {
  const { width, height } = PAPER_SIZES[paper]
  return orientation === 'landscape' ? { width: height, height: width } : { width, height }
}

/** 부동소수 오차로 꼭 맞는 도면이 들어가지 않는다고 나오지 않게 봐준다(종이 위 mm). */
const FIT_TOLERANCE = 1e-6

/**
 * 도면을 한 장에 놓는 자리. 도면은 칸의 가운데에 둔다.
 * 도면의 축척(drawing.scale)으로 계산하므로 page.scale과 같아야 한다.
 * 그릴 것이 없는 도면은 null이다.
 */
export function pdfLayout(drawing: Drawing, page: Omit<PdfPage, 'scale'>): PdfLayout | null {
  if (!isPdfScale(drawing.scale)) throw new RangeError(`PDF 축척은 ${PDF_SCALES.map((s) => `1:${s}`).join(', ')} 중 하나여야 합니다`)
  if (!drawing.bounds) return null
  const scale = drawing.scale
  const { width, height } = paperSize(page.paper, page.orientation)
  const inset = PAGE_MARGIN + DRAWING_PADDING
  const area = { x: inset, y: inset, width: width - 2 * inset, height: height - 2 * inset - TITLE_HEIGHT }
  const { minX, minY, maxX, maxY } = drawing.bounds
  const drawingSize = { width: (maxX - minX) / scale, height: (maxY - minY) / scale }
  const fits = drawingSize.width <= area.width + FIT_TOLERANCE && drawingSize.height <= area.height + FIT_TOLERANCE
  return {
    page: { scale, ...page }, width, height, area, drawingSize, fits,
    offset: {
      x: area.x + (area.width - drawingSize.width) / 2 - minX / scale,
      y: area.y + (area.height - drawingSize.height) / 2 - minY / scale,
    },
  }
}

/** 도면을 축척마다 만드는 함수. 글자 크기와 선 굵기가 축척에 따라 달라 도면을 다시 만들어야 한다. */
export type DrawingAt = (scale: PdfScale) => Drawing

const PAPERS = Object.keys(PAPER_SIZES) as PaperSize[]
const ORIENTATIONS: Orientation[] = ['landscape', 'portrait']

/**
 * 자르지 않고 들어가는 조합. 도면이 크게 나오는 축척(작은 분모)부터, 같은 축척에서는 작은 용지부터,
 * 같은 용지에서는 가로부터 늘어놓는다.
 * 도면을 하나만 주면 그 도면의 축척에서만 찾는다.
 */
export function fittingPages(drawing: Drawing | DrawingAt): PdfPage[] {
  const scales: PdfScale[] = typeof drawing === 'function' ? [...PDF_SCALES] : [drawing.scale as PdfScale]
  const pages: PdfPage[] = []
  for (const scale of scales) {
    const d = typeof drawing === 'function' ? drawing(scale) : drawing
    for (const paper of PAPERS) {
      for (const orientation of ORIENTATIONS) {
        if (pdfLayout(d, { paper, orientation })?.fits) pages.push({ scale, paper, orientation })
      }
    }
  }
  return pages
}

export const PAPER_LABEL: Record<Orientation, string> = { landscape: '가로', portrait: '세로' }

/** '1:50 · A3 가로' */
export const pageLabel = (page: PdfPage) => `1:${page.scale} · ${page.paper} ${PAPER_LABEL[page.orientation]}`

/**
 * 축척 막대: 전체 길이(실제 mm)와 칸 수. 종이에서 40~50mm가 되게 고른다. A4 세로의 제목란 가운데 칸에 들어가야 한다.
 */
export function scaleBar(scale: PdfScale): { length: number; divisions: number } {
  switch (scale) {
    case 20: return { length: 1000, divisions: 5 }
    case 30: return { length: 1500, divisions: 3 }
    case 50: return { length: 2000, divisions: 4 }
    case 100: return { length: 5000, divisions: 5 }
  }
}
