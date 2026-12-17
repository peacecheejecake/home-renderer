import { invert, transform, unitSquareToQuad, scaling, compose, type Quad } from '../src/matrix.ts'
import { warpRows } from '../src/warp.ts'

/** 가로 10000mm, 세로 7500mm인 가상의 집을 1px = 5mm로 그린다. */
export function drawPlan(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = 2240
  canvas.height = 1740
  const c = canvas.getContext('2d')!
  c.fillStyle = '#fdfdfb'
  c.fillRect(0, 0, canvas.width, canvas.height)
  c.translate(120, 120)
  c.strokeStyle = '#1b1b1b'
  c.lineWidth = 32
  c.strokeRect(0, 0, 2000, 1500)
  c.lineWidth = 20
  const line = (...points: number[]) => {
    c.beginPath()
    for (let i = 0; i < points.length; i += 2) c.lineTo(points[i]!, points[i + 1]!)
    c.stroke()
  }
  line(760, 0, 760, 600)
  line(0, 600, 560, 600)
  line(1320, 1500, 1320, 820, 2000, 820)
  line(1320, 0, 1320, 420)
  c.lineWidth = 3
  for (const [x, y, from, to] of [[560, 600, 0, 90], [1320, 820, 180, 270]] as const) {
    c.beginPath()
    c.moveTo(x, y)
    c.arc(x, y, 190, (from * Math.PI) / 180, (to * Math.PI) / 180)
    c.closePath()
    c.stroke()
  }
  c.fillStyle = '#1b1b1b'
  c.textAlign = 'center'
  c.font = '54px sans-serif'
  for (const [name, x, y] of [
    ['침실 1', 380, 320], ['주방', 1040, 320], ['침실 2', 1670, 420], ['거실', 620, 1060], ['욕실', 1670, 1180],
  ] as const) c.fillText(name, x, y)
  c.font = '40px sans-serif'
  c.fillText('10,000', 1000, -36)
  return canvas
}

export const PHOTO_SIZE = { width: 2400, height: 1800 }

/** 크기가 sheet인 종이를 중심에서 distance만큼 떨어져 비스듬히 찍었을 때 네 모서리가 사진에 놓이는 자리 */
export function photographCorners(
  sheet: { width: number; height: number }, { pitch, yaw, roll, distance, focal }: Record<'pitch' | 'yaw' | 'roll' | 'distance' | 'focal', number>,
): Quad {
  const turn = (a: number, b: number, degrees: number) => {
    const t = (degrees * Math.PI) / 180
    return [a * Math.cos(t) - b * Math.sin(t), a * Math.sin(t) + b * Math.cos(t)] as const
  }
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([sx, sy]) => {
    const [x1, y1] = turn((sx * sheet.width) / 2, (sy * sheet.height) / 2, roll)
    const [y2, z2] = turn(y1, 0, -pitch)
    const [x3, z3] = turn(x1, z2, yaw)
    const depth = distance + z3
    return { x: PHOTO_SIZE.width / 2 + (focal * x3) / depth, y: PHOTO_SIZE.height / 2 + (focal * y2) / depth }
  }) as unknown as Quad
}

export const PHOTO_CORNERS = photographCorners(
  { width: 2240, height: 1740 }, { pitch: 35, yaw: 12, roll: 4, distance: 2700, focal: 1800 },
)

/** 책상 위의 도면을 비스듬히 찍은 것 같은 사진 */
export function drawPhoto(): HTMLCanvasElement {
  const plan = drawPlan()
  const source = plan.getContext('2d')!.getImageData(0, 0, plan.width, plan.height)
  const canvas = document.createElement('canvas')
  canvas.width = PHOTO_SIZE.width
  canvas.height = PHOTO_SIZE.height
  const c = canvas.getContext('2d')!
  const output = c.createImageData(canvas.width, canvas.height)
  const toPlan = compose(scaling(plan.width, plan.height), invert(unitSquareToQuad(PHOTO_CORNERS)))
  warpRows(source, output, toPlan, 0)
  for (let y = 0, at = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++, at += 4) {
      const p = transform(toPlan, { x, y })
      const onPaper = p.x >= 0 && p.y >= 0 && p.x <= plan.width && p.y <= plan.height
      const shade = onPaper ? 1 - (0.18 * x) / canvas.width : 1
      const desk = [122 + 8 * Math.sin(y / 9), 92 + 6 * Math.sin(y / 9), 66]
      for (let channel = 0; channel < 3; channel++) {
        output.data[at + channel] = onPaper ? output.data[at + channel]! * shade : desk[channel]!
      }
    }
  }
  c.putImageData(output, 0, 0)
  return canvas
}

export const toFile = (canvas: HTMLCanvasElement, name: string, type: string) =>
  new Promise<File>((resolve) => canvas.toBlob((blob) => resolve(new File([blob!], name, { type })), type, 0.92))

/** 쪽마다 색과 크기가 다른 PDF. 크기의 단위는 pt다. */
export function makePdf(
  pages: { width: number; height: number; content: string; rotate?: number }[],
  font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
): File {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    font,
  ]
  pages.forEach(({ width, height, content, rotate = 0 }, i) => {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Rotate ${rotate} /Contents ${5 + i * 2} 0 R `
      + '/Resources << /Font << /F1 3 0 R >> >> >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    )
  })
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new File([body], 'plan.pdf', { type: 'application/pdf' })
}

const planPage = (label: string) => `4 w 60 60 480 300 re S 2 w 260 60 m 260 220 l S 260 360 m 260 290 l S 400 60 m 400 360 l S
BT /F1 22 Tf 120 200 Td (${label}) Tj ET`

export const samplePdf = () => makePdf([
  { width: 420, height: 595, content: 'BT /F1 30 Tf 120 300 Td (Cover) Tj ET' },
  { width: 600, height: 420, content: planPage('Plan A') },
  { width: 600, height: 420, content: planPage('Plan B') },
])

/** 글꼴이 들어 있지 않아 한글 문자표를 따로 받아야 하는 PDF. 90도 돌려 보도록 적혀 있다. */
export function koreanPdf(): File {
  const font = '<< /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /KSCms-UHC-H /DescendantFonts ['
    + '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYSMyeongJo-Medium '
    + '/CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /DW 1000 '
    + '/FontDescriptor << /Type /FontDescriptor /FontName /HYSMyeongJo-Medium /Flags 6 /FontBBox [0 -200 1000 900] '
    + '/ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >> >>] >>'
  return makePdf([{ width: 300, height: 200, rotate: 90, content: 'BT /F1 40 Tf 20 90 Td <B0A1B3AAB4D9> Tj ET' }], font)
}
