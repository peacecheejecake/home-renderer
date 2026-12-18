import { expect, test, type Page } from '@playwright/test'
import { pdfLayout, type Drawing, type PdfNotice, type PdfPage } from '../src/index.ts'
import { readPdf } from '../test/pdf-check.ts'

interface Demo {
  demo: {
    drawing: Drawing
    pdf: { url: string; bytes: number[]; notices: PdfNotice[]; page: PdfPage } | null
    fits: PdfPage[]
  }
}

async function open(page: Page, query: string) {
  const errors: string[] = []
  const requests: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy|Refused/.test(m.text())) errors.push(m.text()) })
  page.on('request', (r) => requests.push(r.url()))
  await page.goto(`/${query}`)
  await expect(page.getByRole('img')).toBeVisible()
  return { errors, requests }
}
const demo = (page: Page) => page.evaluate(() => (window as unknown as Demo).demo)

test('방 평면도를 축척 PDF로 만들고, 글꼴은 그때 같은 출처에서 받는다', async ({ page, baseURL }) => {
  const { errors, requests } = await open(page, '?room=room-living&gaps=1&scale=50&paper=A4&home=우리집 🏠')
  await page.waitForLoadState('networkidle')
  // 처음 화면에서는 PDF 처리기와 글꼴을 받지 않는다.
  expect(requests.filter((u) => /\.otf|pdfkit|fontkit/.test(u))).toEqual([])
  await page.getByRole('button', { name: 'PDF 만들기' }).click()
  await expect(page.getByRole('link', { name: /PDF 내려받기 \(1:50 · A4 가로\)/ })).toBeVisible()
  const { pdf, drawing } = await demo(page)
  expect(requests.some((u) => u.endsWith('.otf') || u.includes('.otf?'))).toBe(true)
  expect(requests.filter((u) => !u.startsWith(baseURL!) && !u.startsWith('blob:') && !u.startsWith('data:'))).toEqual([])

  const content = await readPdf(new Uint8Array(pdf!.bytes))
  expect(content.width).toBeCloseTo(297, 3)
  expect(content.height).toBeCloseTo(210, 3)
  for (const t of ['우리집', '거실평면도', '축척1:50·A4가로', '검토용,100%로인쇄', '3인소파', '안락의자']) expect(content.text).toContain(t)
  // 글꼴에 없는 이모지는 그림으로 넣고 알린다.
  expect(pdf!.notices).toEqual([expect.objectContaining({ code: 'GLYPH_AS_IMAGE', chars: ['🏠'] })])
  expect(content.images.length).toBe(1)
  expect(content.text).not.toContain('🏠')
  await expect(page.getByRole('status')).toContainText('그림으로 넣었습니다')

  // 도면의 직선이 축척대로 제자리에 있다.
  const layout = pdfLayout(drawing, { paper: 'A4', orientation: 'landscape' })!
  const lines = drawing.shapes.filter((s) => s.type === 'line' && s.points.length === 2)
  expect(lines.length).toBeGreaterThan(3)
  for (const shape of lines) {
    if (shape.type !== 'line') continue
    const [a, b] = shape.points.map((p) => ({ x: layout.offset.x + p.x / 50, y: layout.offset.y + p.y / 50 }))
    const found = content.segments.some((s) =>
      (Math.hypot(s.x1 - a!.x, s.y1 - a!.y) <= 0.1 && Math.hypot(s.x2 - b!.x, s.y2 - b!.y) <= 0.1)
      || (Math.hypot(s.x1 - b!.x, s.y1 - b!.y) <= 0.1 && Math.hypot(s.x2 - a!.x, s.y2 - a!.y) <= 0.1))
    expect(found).toBe(true)
  }
  // 두 번째부터는 글꼴을 다시 받지 않는다.
  const before = requests.filter((u) => u.includes('.otf')).length
  await page.getByLabel('가로·세로').selectOption('portrait')
  await page.getByRole('button', { name: 'PDF 만들기' }).click()
  await expect(page.getByRole('link', { name: /PDF 내려받기 \(1:50 · A4 세로\)/ })).toBeVisible()
  expect(requests.filter((u) => u.includes('.otf')).length).toBe(before)
  expect(errors).toEqual([])
})

test('들어가지 않으면 자르지 않고 들어가는 조합을 보여주고, 고르면 만든다', async ({ page }) => {
  const { errors } = await open(page, '?scale=20&paper=A4&orientation=portrait')
  await page.getByRole('button', { name: 'PDF 만들기' }).click()
  await expect(page.getByRole('status')).toContainText('들어가지 않습니다')
  const { fits, pdf } = await demo(page)
  expect(pdf).toBeNull()
  expect(fits.length).toBeGreaterThan(0)
  expect(fits.every((f) => f.scale > 20)).toBe(true)
  const first = fits[0]!
  const label = `1:${first.scale} · ${first.paper} ${first.orientation === 'landscape' ? '가로' : '세로'}`
  await page.getByRole('button', { name: label }).click()
  await expect(page.getByRole('link', { name: `PDF 내려받기 (${label})` })).toBeVisible()
  const content = await readPdf(new Uint8Array((await demo(page)).pdf!.bytes))
  expect(content.pages).toBe(1)
  expect(content.text).toContain(`축척${label.replace(/\s+/g, '')}`)
  expect(errors).toEqual([])
})
