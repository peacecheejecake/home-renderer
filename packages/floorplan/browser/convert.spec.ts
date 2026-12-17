import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { convert, makeQuadrants, withExif, withWebpExif } from './helpers.ts'

const fixture = (name: string) => [...readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url))]
const contains = (bytes: number[], text: string) => Buffer.from(bytes).includes(text, 0, 'latin1')

test.beforeEach(async ({ page }) => { await page.goto('/') })

test('JPG, PNG, WebP를 읽는다', async ({ page, browserName }) => {
  const expected = { width: 640, height: 400, colors: ['R', 'G', 'RGB', 'B'] }
  expect(await convert(page, await makeQuadrants(page, 'image/jpeg'))).toMatchObject({ ...expected, type: 'image/jpeg' })
  expect(await convert(page, await makeQuadrants(page, 'image/png'))).toMatchObject({ ...expected, type: 'image/png' })
  // WebKit은 WebP를 만들지 못한다
  if (browserName === 'chromium') {
    const webp = await makeQuadrants(page, 'image/webp')
    expect(await convert(page, webp)).toMatchObject(expected)
    expect((await convert(page, webp.slice(0, webp.length / 2))).error).toBe('CORRUPT')
  }
})

test('촬영 방향 여덟 가지를 모두 반영하고 위치정보를 남기지 않는다', async ({ page }) => {
  const jpeg = await makeQuadrants(page, 'image/jpeg')
  const upright = { 1: 'R,G,RGB,B', 2: 'G,R,B,RGB', 3: 'RGB,B,R,G', 4: 'B,RGB,G,R', 5: 'R,B,RGB,G', 6: 'B,R,G,RGB', 7: 'RGB,G,R,B', 8: 'G,RGB,B,R' }
  for (const [orientation, colors] of Object.entries(upright)) {
    const result = await convert(page, withExif(jpeg, Number(orientation)))
    expect(result.colors.join(), `방향 ${orientation}`).toBe(colors)
    expect(result.width, `방향 ${orientation}`).toBe(Number(orientation) >= 5 ? 400 : 640)
    for (const mark of ['Exif', 'http://ns.adobe.com', 'eXIf']) expect(contains(result.bytes, mark)).toBe(false)
  }
})

test('HEIC를 읽고 파일에 적힌 회전을 한 번만 반영한다', async ({ page }) => {
  const original = fixture('rotated.heic')
  expect(contains(original, 'Exif')).toBe(true)
  expect(await convert(page, fixture('quadrants.heic'))).toMatchObject({ width: 640, height: 400, colors: ['R', 'G', 'RGB', 'B'] })
  const rotated = await convert(page, original)
  expect(rotated).toMatchObject({ width: 400, height: 640, colors: ['B', 'R', 'G', 'RGB'] })
  expect(contains(rotated.bytes, 'Exif')).toBe(false)
})

test('HEIC·PDF 처리기는 필요할 때만 같은 주소에서 불러온다', async ({ page, browserName, baseURL }) => {
  const requested: string[] = []
  page.on('request', (request) => requested.push(request.url()))
  await page.reload()
  await convert(page, await makeQuadrants(page, 'image/jpeg'))
  // 개발 서버는 파일의 주소만 담은 작은 모듈(?url)을 먼저 내려준다. 파일 자체가 아니므로 세지 않는다.
  const count = (pattern: RegExp) => requested.filter((url) => pattern.test(url) && !/[?&]url\b/.test(url)).length
  expect(count(/libheif|pdf\.min|pdf\.worker|\.bcmap|\.pfb/)).toBe(0)

  await convert(page, fixture('quadrants.heic'))
  // WebKit은 HEIC를 직접 읽으므로 처리기를 내려받지 않는다
  expect(count(/libheif.*\.wasm/) > 0).toBe(browserName === 'chromium')
  expect(count(/pdf\.worker/)).toBe(0)
  await convert(page, 'pdf')
  expect(count(/pdf\.worker/)).toBeGreaterThan(0)
  expect(requested.filter((url) => !url.startsWith(baseURL!) && !/^(blob|data):/.test(url))).toEqual([])
})

test('PDF의 쪽을 골라 읽는다', async ({ page }) => {
  const cover = await convert(page, 'pdf')
  expect(cover).toMatchObject({ width: 2476, height: 3508, type: 'image/png' })
  expect(await convert(page, 'pdf', { page: 2, maxSide: 1000 })).toMatchObject({ width: 1000, height: 700 })
  expect((await convert(page, 'pdf', { page: 4 })).error).toBe('PAGE')
  expect((await convert(page, 'pdf', { page: 0 })).error).toBe('PAGE')
})

test('회전이 적힌 PDF와 글꼴이 없는 한글 PDF를 그린다', async ({ page }) => {
  const ink = await page.evaluate(async () => {
    const result = await window.floorplan.convertImageFile(window.samples.koreanPdf(), { maxSide: 600 })
    const bitmap = await createImageBitmap(result.blob)
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const c = canvas.getContext('2d')!
    c.drawImage(bitmap, 0, 0)
    const { data } = c.getImageData(0, 0, canvas.width, canvas.height)
    let dark = 0
    for (let i = 0; i < data.length; i += 4) if (data[i]! < 100) dark++
    return { width: result.width, height: result.height, dark }
  })
  expect(ink).toMatchObject({ width: 400, height: 600 })
  expect(ink.dark).toBeGreaterThan(1500)
})

test('읽을 수 없는 파일을 구분한다', async ({ page }) => {
  const jpeg = await makeQuadrants(page, 'image/jpeg')
  const png = await makeQuadrants(page, 'image/png')
  const heic = fixture('quadrants.heic')
  const pdf = await page.evaluate(async () => [...new Uint8Array(await window.samples.samplePdf().arrayBuffer())])
  const bytes = (text: string) => [...Buffer.from(text, 'latin1')]
  const noise = (file: number[], from: number) => file.map((value, i) => (i >= from ? (i * 73) % 251 : value))
  const locked = bytes(Buffer.from(pdf).toString('latin1').replace('trailer\n<<',
    `trailer\n<< /Encrypt << /Filter /Standard /V 1 /R 2 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> /P -4 >> /ID [<00> <00>]`))
  const cases: [string, number[], string][] = [
    ['빈 파일', [], 'EMPTY'],
    ['텍스트', bytes('hello'), 'UNSUPPORTED'],
    ['GIF', bytes('GIF89a\x01\0\x01\0'), 'UNSUPPORTED'],
    ['SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'UNSUPPORTED'],
    ['잘린 JPEG', jpeg.slice(0, jpeg.length / 2), 'CORRUPT'],
    ['잘린 PNG', png.slice(0, png.length / 2), 'CORRUPT'],
    ['잘린 HEIC', heic.slice(0, heic.length - 50), 'CORRUPT'],
    ['그림이 바뀐 HEIC', noise(heic, heic.length - 300), 'CORRUPT'],
    ['잘린 PDF', pdf.slice(0, pdf.length / 2), 'CORRUPT'],
    ['내용 없는 PDF', bytes('%PDF-1.4\n%%EOF'), 'CORRUPT'],
    ['암호 PDF', locked, 'PASSWORD'],
  ]
  for (const [name, file, code] of cases) expect((await convert(page, file)).error, name).toBe(code)
})

test('처리기를 받지 못하면 알리고, 연결이 돌아오면 같은 화면에서 다시 열린다', async ({ page, browserName }) => {
  const korean = await page.evaluate(async () => [...new Uint8Array(await window.samples.koreanPdf().arrayBuffer())])
  const cases: [RegExp, number[]][] = [[/pdf\.min/, korean], [/pdf\.worker/, korean], [/\.bcmap/, korean]]
  if (browserName === 'chromium') {
    const heic = fixture('quadrants.heic')
    cases.push([/heic\.worker/, heic], [/libheif.*\.js/, heic], [/libheif.*\.wasm/, heic])
  }
  for (const [pattern, file] of cases) {
    await page.reload()
    await page.route(pattern, (route) => route.abort())
    expect((await convert(page, file)).error, `${pattern} 차단`).toBe('DECODER')
    expect((await convert(page, file)).error, `${pattern} 계속 차단`).toBe('DECODER')
    await page.unroute(pattern)
    expect((await convert(page, file)).error, `${pattern} 복구`).toBeUndefined()
  }
})

test('내용이나 그림을 풀 수 없는 PDF는 손상으로 알린다', async ({ page }) => {
  const jpeg = await makeQuadrants(page, 'image/jpeg')
  const results = await page.evaluate(async (image) => {
    const latin = (bytes: number[]) => bytes.map((b) => String.fromCharCode(b)).join('')
    const toBlob = (text: string) => new Blob([Uint8Array.from(text, (c) => c.charCodeAt(0))])
    const plain = await window.samples.makePdf([{ width: 300, height: 200, content: '0 0 100 100 re f' }]).text()
    const scan = (data: string) => toBlob(plain
      .replace('0 0 100 100 re f', '300 0 0 200 0 0 cm /I Do')
      .replace('<< /Font', '<< /XObject << /I 9 0 R >> /Font')
      .replace('xref\n', `9 0 obj\n<< /Type /XObject /Subtype /Image /Width 640 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\nxref\n`))
    const open = (blob: Blob) => window.floorplan.convertImageFile(blob)
      .then(() => '완료', (error: { code?: string }) => error.code ?? String(error))
    return {
      온전한내용: await open(toBlob(plain)),
      망가진내용: await open(toBlob(plain.replace(/<< \/Length/, '<< /Filter /FlateDecode /Length'))),
      온전한그림: await open(scan(latin(image))),
      망가진그림: await open(scan(latin(image.slice(300, 900)))),
    }
  }, jpeg)
  expect(results).toEqual({ 온전한내용: '완료', 망가진내용: 'CORRUPT', 온전한그림: '완료', 망가진그림: 'CORRUPT' })
})

test('작은 결함이 있는 PDF는 결함 뒤의 내용까지 모두 그린다', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const darkOnRight = async (lines: number, defect: string) => {
      const content = `${Array.from({ length: lines }, (_, i) => `10 ${i % 400} m 290 ${i % 400} l S`).join('\n')}\n${defect}\n20 w 320 60 240 280 re S`
      const result = await window.floorplan.convertImageFile(window.samples.makePdf([{ width: 600, height: 400, content }]), { maxSide: 600 })
      const bitmap = await createImageBitmap(result.blob)
      const c = new OffscreenCanvas(600, 400).getContext('2d')!
      c.drawImage(bitmap, 0, 0)
      const { data } = c.getImageData(300, 0, 300, 400)
      let dark = 0
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 100) dark++
      return dark
    }
    const sound = await darkOnRight(10, '')
    const damaged: Record<string, number> = {}
    for (const lines of [10, 2000, 20000]) {
      for (const defect of ['/GSx gs', '/Nope Do', '/Sh9 sh']) damaged[`${lines} ${defect}`] = await darkOnRight(lines, defect)
    }
    return { sound, damaged }
  })
  expect(results.sound).toBeGreaterThan(15000)
  for (const [name, dark] of Object.entries(results.damaged)) expect(dark, name).toBe(results.sound)
})

test('Display P3로 찍은 HEIC의 색을 sRGB로 옮긴다', async ({ page }) => {
  const result = await convert(page, fixture('display-p3.heic'))
  const color = await page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]))
    const c = document.createElement('canvas').getContext('2d')!
    c.drawImage(bitmap, 0, 0)
    return [...c.getImageData(20, 20, 1, 1).data.slice(0, 3)]
  }, result.bytes)
  // display-p3의 (203, 77, 52)
  for (const [i, value] of [221, 64, 37].entries()) expect(Math.abs(color[i]! - value), `${color}`).toBeLessThan(6)
})

test('WebP의 촬영 방향을 반영한다', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'WebKit은 시험용 WebP를 만들지 못한다')
  const webp = await makeQuadrants(page, 'image/webp')
  const upright = { 2: 'G,R,B,RGB', 3: 'RGB,B,R,G', 4: 'B,RGB,G,R', 5: 'R,B,RGB,G', 6: 'B,R,G,RGB', 7: 'RGB,G,R,B', 8: 'G,RGB,B,R' }
  for (const [orientation, colors] of Object.entries(upright)) {
    const result = await convert(page, withWebpExif(webp, Number(orientation)))
    expect(result.colors.join(), `방향 ${orientation}`).toBe(colors)
    expect(result.width).toBe(Number(orientation) >= 5 ? 400 : 640)
  }
})

test('큰 이미지는 4096 안으로 줄이고 투명한 곳은 흰색으로 채운다', async ({ page }) => {
  const big = await makeQuadrants(page, 'image/jpeg', 6000, 3000)
  expect(await convert(page, big)).toMatchObject({ width: 4096, height: 2048, colors: ['R', 'G', 'RGB', 'B'] })
  expect(await convert(page, big, { maxSide: 500 })).toMatchObject({ width: 500, height: 250 })
  const transparent = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 10
    canvas.getContext('2d')
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
    return [...new Uint8Array(await blob!.arrayBuffer())]
  })
  expect((await convert(page, transparent)).colors).toEqual(['RGB', 'RGB', 'RGB', 'RGB'])
})

test('중단하면 중단 사유를 그대로 던진다', async ({ page }) => {
  const heic = fixture('quadrants.heic')
  const names = await page.evaluate(async (bytes) => {
    const attempt = async (file: Blob, delay: number) => {
      const abort = new AbortController()
      if (delay === 0) abort.abort()
      else setTimeout(() => abort.abort(), delay)
      return window.floorplan.convertImageFile(file, { signal: abort.signal }).then(() => '완료', (e: Error) => e.name)
    }
    const results = []
    for (const file of [new Blob([new Uint8Array(bytes)]), window.samples.samplePdf()]) {
      for (const delay of [0, 1, 5, 20, 60]) results.push(await attempt(file, delay))
    }
    return results
  }, heic)
  expect(names[0]).toBe('AbortError')
  expect(names[5]).toBe('AbortError')
  expect(names.filter((name) => name !== 'AbortError' && name !== '완료')).toEqual([])
})
