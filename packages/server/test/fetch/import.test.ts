import { createCanvas } from '@napi-rs/canvas'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PRODUCT_IMPORT_LIMITS, domainKey, ProductImportService, type ProductImportLimits } from '../../src/fetch/service.ts'
import { productImportRoutes } from '../../src/fetch/routes.ts'
import { inspectImage, LIBRARY_IMAGE_LIMITS } from '../../src/images/format.ts'
import { Browser, startServer, type Harness } from '../helpers.ts'
import { exifWithGps, png, pngChunk } from '../image-fixtures.ts'
import { fakeDns, html, PUBLIC_V4, PUBLIC_V4_B, redirect, shopFetcher, startShop, text, type FakeShop } from './harness.ts'

/** 상품 주소 가져오기의 서버 경로(M4-12 기준 2~6). 가짜 쇼핑몰과 가짜 해석기만 쓴다. */

const dns = fakeDns({
  'shop.example': [PUBLIC_V4], 'www.shop.example': [PUBLIC_V4], 'a.shop.example': [PUBLIC_V4], 'b.shop.example': [PUBLIC_V4],
  'cdn.example': [PUBLIC_V4_B], 'blocked.example': [PUBLIC_V4_B], 'evil.example': [PUBLIC_V4], 'internal.example': ['192.168.0.10'],
})

const productPage = (extra = '') => `<!doctype html><html><head>
<meta charset="utf-8"><title>원목 책상 | 가짜몰</title>
<meta property="og:title" content="원목 책상 (OG)">
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'Product', name: '원목 책상 1200',
  image: ['http://cdn.example/a.jpg', '/img/b.png', 'http://cdn.example/c.webp'],
  brand: { '@type': 'Brand', name: '나무공방' }, color: '오크',
  width: { '@type': 'QuantitativeValue', value: 120, unitCode: 'CMT' },
  depth: { '@type': 'QuantitativeValue', value: '600', unitText: 'mm' },
  height: { '@type': 'QuantitativeValue', value: 75 },
  offers: { '@type': 'Offer', price: '189000', priceCurrency: 'KRW' },
})}</script>${extra}</head><body>본문 비밀-BODY-MARKER</body></html>`

/** 실제로 그릴 수 있는 JPEG에 위치정보(EXIF)를 붙인다 */
async function jpegWithExif(width: number, height: number): Promise<Buffer> {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#336699'
  ctx.fillRect(0, 0, width, height)
  const plain = await canvas.encode('jpeg', 80)
  return Buffer.concat([plain.subarray(0, 2), exifWithGps(), plain.subarray(2)])
}

async function webp(width: number, height: number): Promise<Buffer> {
  const canvas = createCanvas(width, height)
  canvas.getContext('2d').fillRect(0, 0, width, height)
  return canvas.encode('webp')
}

let h: Harness
let shop: FakeShop
let imports: ProductImportService
let logs: { event: string; detail?: Record<string, unknown> }[]
let browser: Browser
let userId: string

async function setup(options: { enabled?: boolean; limits?: Partial<ProductImportLimits> } = {}) {
  shop = await startShop()
  logs = []
  h = await startServer({
    withRoutes: (store, now) => {
      imports = new ProductImportService({
        db: store.db, images: { upload: (...a) => h.storage.images.upload(...a) }, fetcher: shopFetcher(shop, dns),
        enabled: options.enabled ?? true, now, log: (event, detail) => logs.push({ event, ...(detail ? { detail } : {}) }),
        ...(options.limits ? { limits: options.limits } : {}),
      })
      return () => productImportRoutes({ imports })
    },
  })
  browser = new Browser(h)
  await browser.login('owner')
  userId = (await browser.me())!.id
}

const post = (url: string, b: Browser = browser) => b.request('POST', '/api/library/import', { json: { url } })

afterEach(async () => {
  await h?.close()
  await shop?.close()
})

describe('켜고 끄기와 경로', () => {
  it('기본 꺼짐이면 IMPORT_DISABLED(503)이고 바깥에 요청하지 않는다', async () => {
    await setup({ enabled: false })
    const res = await post('http://shop.example/item')
    expect(res.status).toBe(503)
    expect(res.data).toEqual({ error: 'IMPORT_DISABLED' })
    expect(shop.requests).toEqual([])
  })

  it('GET은 켜져 있는지 알린다(로그인 필요)', async () => {
    await setup({ enabled: false })
    expect((await browser.get('/api/library/import')).data).toEqual({ enabled: false })
    expect((await new Browser(h).get('/api/library/import')).status).toBe(401)
    await h.close()
    await shop.close()
    await setup()
    expect((await browser.get('/api/library/import')).data).toEqual({ enabled: true })
  })

  it('로그인하지 않으면 401, 다른 사이트의 요청은 403', async () => {
    await setup()
    expect((await post('http://shop.example/', new Browser(h))).status).toBe(401)
    expect((await browser.request('POST', '/api/library/import', { json: { url: 'http://shop.example/' }, origin: 'https://evil.example' })).status).toBe(403)
    expect(shop.requests).toEqual([])
  })

  it('본문 형식이 틀리면 400 INVALID, 주소가 틀리면 400 INVALID_URL과 이유', async () => {
    await setup()
    expect((await browser.request('POST', '/api/library/import', { json: { url: 1 } })).data).toEqual({ error: 'INVALID' })
    expect((await browser.request('POST', '/api/library/import', { json: { url: 'http://x.example', more: 1 } })).status).toBe(400)
    expect((await post(`http://shop.example/${'a'.repeat(2001)}`)).status).toBe(400)
    for (const [url, reason] of [
      ['http://127.0.0.1/', 'ADDRESS'], ['http://169.254.169.254/latest/meta-data/', 'ADDRESS'], ['http://shop.example:8080/', 'PORT'],
      ['http://u:p@shop.example/', 'USERINFO'], ['file:///etc/passwd', 'SCHEME'],
    ] as const) {
      const res = await post(url)
      expect(res.status, url).toBe(400)
      expect(res.data).toEqual({ error: 'INVALID_URL', reason })
    }
    expect(shop.requests).toEqual([])
  })
})

describe('메타데이터와 양식 제안(기준 3)', () => {
  beforeEach(() => setup())

  it('JSON-LD Product가 있으면 Claude 없이 제안을 만들고 대표 이미지를 받는다', async () => {
    shop.on('shop.example', '/item?id=7', html(productPage()))
    shop.on('cdn.example', '/a.jpg', text(await jpegWithExif(3000, 1500), 'image/jpeg'))
    shop.on('shop.example', '/img/b.png', text(png({ width: 40, height: 30, extra: [pngChunk('tEXt', Buffer.from('Comment\0secret', 'latin1'))] }), 'image/png'))
    shop.on('cdn.example', '/c.webp', text(await webp(64, 64), 'image/webp'))
    const res = await post('http://shop.example/item?id=7#frag')
    expect(res.status).toBe(200)
    const result = res.data.result
    expect(result).toMatchObject({ ok: true, domain: 'shop.example', metadata: 'json-ld', needsText: false, skippedPhotos: 0, skippedByRate: 0 })
    const byField = Object.fromEntries(result.drafts.map((d: { field: string; value: unknown }) => [d.field, d.value]))
    expect(byField).toMatchObject({
      name: '원목 책상 1200',
      'size.width': { mm: 1200, estimated: false },
      'size.depth': { mm: 600, estimated: false },
      link: 'http://shop.example/item?id=7',
    })
    // 단위가 없는 높이는 채우지 않는다(FN-11).
    expect(byField['size.height']).toBeUndefined()
    expect(byField.note).toContain('브랜드: 나무공방')
    expect(byField.note).toContain('가격: 189000 KRW')
    expect(byField.note).toContain('출처: http://shop.example/item?id=7')
    expect(result.drafts.every((d: { source: string }) => d.source === 'document')).toBe(true)

    // 사진: 다시 인코딩해 메타데이터가 없고 긴 변이 2048 이하이며 이 사람의 라이브러리 이미지다(기준 5).
    expect(result.photos).toHaveLength(3)
    for (const photo of result.photos as { imageId: string; width: number; height: number }[]) {
      expect(photo.imageId).toMatch(/^[0-9a-f]{64}:image\/jpeg$/)
      const stored = await h.storage.images.read({ kind: 'library', userId }, photo.imageId.slice(0, 64))
      expect(stored).not.toBeNull()
      const inspected = inspectImage(stored!.bytes, LIBRARY_IMAGE_LIMITS)
      expect(Math.max(inspected.width, inspected.height)).toBeLessThanOrEqual(2048)
      expect(stored!.bytes.includes(Buffer.from('Exif'))).toBe(false)
      expect(stored!.bytes.includes(Buffer.from('secret'))).toBe(false)
      expect([inspected.width, inspected.height]).toEqual([photo.width, photo.height])
    }
    expect(result.photos[0]).toMatchObject({ width: 2048, height: 1024 })
  })

  it('Open Graph만 있어도 제안을 만든다', async () => {
    shop.on('shop.example', '/og', html('<meta property="og:title" content="패브릭 소파 &amp; 쿠션"><meta property="og:image" content="http://cdn.example/s.jpg">'))
    shop.on('cdn.example', '/s.jpg', text(await jpegWithExif(100, 80), 'image/jpeg'))
    const result = (await post('http://shop.example/og')).data.result
    expect(result).toMatchObject({ ok: true, metadata: 'open-graph', needsText: false })
    expect(result.drafts.find((d: { field: string }) => d.field === 'name')).toMatchObject({ value: '패브릭 소파 & 쿠션', confidence: 0.7 })
    expect(result.photos).toHaveLength(1)
  })

  it('메타데이터가 없으면 needsText이고, 사람이 읽는 페이지 글만 정리해 돌려준다(기록에는 남기지 않는다)', async () => {
    shop.on('shop.example', '/plain', html('<title>그냥 페이지</title><script>var s = "SCRIPT-MARKER"</script><p>가로 120cm 비밀-BODY-MARKER</p><p>\u202e뒤집기</p>'))
    const res = await post('http://shop.example/plain')
    expect(res.data.result).toMatchObject({ ok: true, metadata: 'none', needsText: true, photos: [] })
    expect(res.data.result.text).toBe('그냥 페이지\n가로 120cm 비밀-BODY-MARKER\n뒤집기')
    expect(res.text).not.toContain('SCRIPT-MARKER')
    expect(res.data.result.drafts.find((d: { field: string }) => d.field === 'name')).toMatchObject({ value: '그냥 페이지', confidence: 0.3 })
    expect(JSON.stringify(logs)).not.toContain('BODY-MARKER')
    expect(JSON.stringify(h.store.db.prepare('SELECT * FROM product_imports').all())).not.toContain('BODY-MARKER')
  })

  it('메타데이터가 있으면 페이지 글을 돌려주지 않는다', async () => {
    shop.on('shop.example', '/item', html(productPage()))
    const res = await post('http://shop.example/item')
    expect(res.data.result.needsText).toBe(false)
    expect(res.data.result.text).toBeUndefined()
    expect(res.text).not.toContain('비밀-BODY-MARKER')
  })

  it('EUC-KR 페이지를 읽는다', async () => {
    const body = Buffer.concat([
      Buffer.from('<meta property="og:title" content="'),
      Buffer.from([0xc3, 0xa5, 0xbb, 0xf3]), // '책상'(EUC-KR)
      Buffer.from('">'),
    ])
    shop.on('shop.example', '/kr', text(body, 'text/html; charset=euc-kr'))
    const result = (await post('http://shop.example/kr')).data.result
    expect(result.drafts.find((d: { field: string }) => d.field === 'name').value).toBe('책상')
  })

  it('넘겨준 뒤의 주소로 상대 이미지 주소를 푼다', async () => {
    shop.on('shop.example', '/go', redirect('http://www.shop.example/p/1'))
    shop.on('www.shop.example', '/p/1', html('<meta property="og:title" content="의자"><meta property="og:image" content="img.png">'))
    shop.on('www.shop.example', '/p/img.png', text(png({ width: 8, height: 8 }), 'image/png'))
    const result = (await post('http://shop.example/go')).data.result
    expect(result).toMatchObject({ ok: true, domain: 'www.shop.example', photos: [{ width: 8, height: 8 }] })
  })

  it('받을 수 없는 사진은 건너뛴다(내부 주소, 넘겨주기, 형식, 압축 폭탄 머리글, 404)', async () => {
    const huge = Buffer.concat([
      Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
      pngChunk('IHDR', Buffer.from([0, 0, 0x4e, 0x20, 0, 0, 0x4e, 0x20, 8, 2, 0, 0, 0])),
      pngChunk('IEND'),
    ])
    const images = [
      'http://127.0.0.1/a.png', 'http://internal.example/b.png', 'http://cdn.example/redirect.png', 'http://cdn.example/svg.svg',
      'http://cdn.example/huge.png', 'http://cdn.example/missing.png', 'http://cdn.example/html.png',
    ]
    shop.on('cdn.example', '/redirect.png', redirect('http://169.254.169.254/latest/meta-data/'))
    shop.on('cdn.example', '/svg.svg', text('<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml'))
    shop.on('cdn.example', '/huge.png', text(huge, 'image/png'))
    shop.on('cdn.example', '/html.png', html('<p>no</p>'))
    shop.on('shop.example', '/x', html(`<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'x', image: images })}</script>`))
    const result = (await post('http://shop.example/x')).data.result
    expect(result).toMatchObject({ ok: true, photos: [] })
    // 후보는 6개까지만 시도한다.
    expect(result.skippedPhotos).toBe(6)
    expect(shop.requests.some((r) => r.path.includes('meta-data'))).toBe(false)
  })
})

describe('가져올 수 없음(기준 4)', () => {
  beforeEach(() => setup())
  const cannot = (reason: string) => ({ ok: false, reason, hint: 'SCREENSHOT' })

  it('403, 401, 429는 BLOCKED', async () => {
    for (const status of [401, 403, 429]) {
      shop.on('shop.example', `/s${status}`, html(productPage(), status))
      expect((await post(`http://shop.example/s${status}`)).data.result).toEqual(cannot('BLOCKED'))
    }
  })

  it('봇 확인 화면은 BLOCKED이고 우회하지 않는다(한 번만 요청)', async () => {
    shop.on('shop.example', '/cf', html('<title>Just a moment...</title><div id="challenge-platform"></div>', 503))
    shop.on('shop.example', '/cap', html('<title>확인</title><div class="g-recaptcha"></div>captcha'))
    expect((await post('http://shop.example/cf')).data.result).toEqual(cannot('BLOCKED'))
    expect((await post('http://shop.example/cap')).data.result).toEqual(cannot('BLOCKED'))
    expect(shop.requests.filter((r) => r.path === '/cf' || r.path === '/cap')).toHaveLength(2)
  })

  it('상품 메타데이터가 있으면 captcha 글이 있어도 정상 페이지다', async () => {
    shop.on('shop.example', '/ok', html(productPage('<script src="https://www.google.com/recaptcha/api.js"></script>')))
    expect((await post('http://shop.example/ok')).data.result).toMatchObject({ ok: true, metadata: 'json-ld' })
  })

  it('없는 페이지, HTML이 아님, 서버 오류', async () => {
    shop.on('shop.example', '/gone', html('', 410))
    shop.on('shop.example', '/pdf', text('%PDF-1.4', 'application/pdf'))
    shop.on('shop.example', '/err', html('oops', 500))
    expect((await post('http://shop.example/missing')).data.result).toEqual(cannot('NOT_FOUND'))
    expect((await post('http://shop.example/gone')).data.result).toEqual(cannot('NOT_FOUND'))
    expect((await post('http://shop.example/pdf')).data.result).toEqual(cannot('NOT_HTML'))
    expect((await post('http://shop.example/err')).data.result).toEqual(cannot('FAILED'))
  })

  it('내부로 풀리는 이름과 내부로 넘기는 주소는 UNREACHABLE·REDIRECT이고 연결하지 않는다', async () => {
    shop.on('shop.example', '/to-internal', redirect('http://10.0.0.1/admin'))
    shop.on('shop.example', '/to-port', redirect('http://cdn.example:6379/'))
    expect((await post('http://internal.example/')).data.result).toEqual(cannot('UNREACHABLE'))
    expect((await post('http://nowhere.example/')).data.result).toEqual(cannot('UNREACHABLE'))
    expect((await post('http://shop.example/to-internal')).data.result).toEqual(cannot('UNREACHABLE'))
    expect((await post('http://shop.example/to-port')).data.result).toEqual(cannot('REDIRECT'))
    expect(shop.requests.some((r) => r.host.startsWith('internal') || r.host.startsWith('10.') || r.path === '/admin')).toBe(false)
  })
})

describe('robots.txt', () => {
  beforeEach(() => setup())

  it('막힌 경로는 ROBOTS이고 페이지를 요청하지 않는다', async () => {
    shop.on('shop.example', '/robots.txt', text('User-agent: *\nDisallow: /goods/\n'))
    shop.on('shop.example', '/goods/1', html(productPage()))
    expect((await post('http://shop.example/goods/1')).data.result).toEqual({ ok: false, reason: 'ROBOTS', hint: 'SCREENSHOT' })
    expect(shop.requests.map((r) => r.path)).toEqual(['/robots.txt'])
  })

  it('우리 이름의 묶음을 따른다', async () => {
    shop.on('shop.example', '/robots.txt', text('User-agent: *\nAllow: /\n\nUser-agent: home-renderer\nDisallow: /\n'))
    expect((await post('http://shop.example/a')).data.result.reason).toBe('ROBOTS')
  })

  it('robots.txt가 5xx면 막힘, 4xx면 규칙 없음', async () => {
    shop.on('a.shop.example', '/robots.txt', text('x', 'text/plain', 503))
    shop.on('a.shop.example', '/p', html(productPage()))
    shop.on('b.shop.example', '/robots.txt', text('x', 'text/plain', 403))
    shop.on('b.shop.example', '/p', html(productPage()))
    expect((await post('http://a.shop.example/p')).data.result.reason).toBe('ROBOTS')
    expect((await post('http://b.shop.example/p')).data.result.ok).toBe(true)
  })

  it('넘겨준 곳의 robots.txt도 요청 전에 확인한다', async () => {
    shop.on('shop.example', '/go', redirect('http://blocked.example/item'))
    shop.on('blocked.example', '/robots.txt', text('User-agent: *\nDisallow: /item'))
    expect((await post('http://shop.example/go')).data.result.reason).toBe('ROBOTS')
    expect(shop.requests.some((r) => r.host === 'blocked.example' && r.path === '/item')).toBe(false)
  })

  it('이미지 서버의 robots.txt가 막으면 사진을 받지 않는다', async () => {
    shop.on('shop.example', '/p', html(productPage()))
    shop.on('cdn.example', '/robots.txt', text('User-agent: *\nDisallow: /'))
    shop.on('shop.example', '/img/b.png', text(png({ width: 4, height: 4 }), 'image/png'))
    const result = (await post('http://shop.example/p')).data.result
    expect(result.photos).toHaveLength(1)
    expect(result.skippedPhotos).toBe(2)
    expect(shop.requests.some((r) => r.host === 'cdn.example' && r.path !== '/robots.txt')).toBe(false)
  })

  it('robots.txt는 출처마다 한 번 받아 둔다', async () => {
    shop.on('shop.example', '/p', html('<meta property="og:title" content="x">'))
    await post('http://shop.example/p')
    await post('http://shop.example/p')
    expect(shop.requests.filter((r) => r.path === '/robots.txt')).toHaveLength(1)
  })
})

describe('제한(기준 6)과 기록(기준 2)', () => {
  it('사람마다 시간당 제한', async () => {
    await setup({ limits: { userPerHour: 3, domainPerMinute: 100 } })
    shop.on('shop.example', '*', html('<meta property="og:title" content="x">'))
    for (let i = 0; i < 3; i++) expect((await post(`http://shop.example/${i}`)).status).toBe(200)
    const res = await post('http://shop.example/3')
    expect(res.status).toBe(429)
    expect(res.data).toMatchObject({ error: 'RATE', scope: 'user' })
    expect(res.data.retryAfterMs).toBeGreaterThan(0)
    // 다른 사람은 쓸 수 있다.
    const other = new Browser(h)
    await other.login('writer')
    expect((await post('http://shop.example/4', other)).status).toBe(200)
    h.clock.now += 60 * 60 * 1000
    expect((await post('http://shop.example/5')).status).toBe(200)
  })

  it('도메인마다 분당 제한은 모든 사람과 하위 도메인을 합쳐 센다', async () => {
    await setup({ limits: { userPerHour: 100, domainPerMinute: 2 } })
    shop.on('a.shop.example', '*', html('<meta property="og:title" content="x">'))
    shop.on('b.shop.example', '*', html('<meta property="og:title" content="x">'))
    const other = new Browser(h)
    await other.login('writer')
    expect((await post('http://a.shop.example/1')).status).toBe(200)
    expect((await post('http://b.shop.example/1', other)).status).toBe(200)
    const res = await post('http://a.shop.example/2', other)
    expect(res.data).toMatchObject({ error: 'RATE', scope: 'domain' })
    // 다른 도메인은 된다.
    shop.on('cdn.example', '*', html('<meta property="og:title" content="x">'))
    expect((await post('http://cdn.example/1')).status).toBe(200)
    h.clock.now += 60 * 1000
    expect((await post('http://a.shop.example/3')).status).toBe(200)
  })

  it('사람마다 동시에 하나만', async () => {
    await setup()
    let release: () => void = () => {}
    shop.on('shop.example', '/slow', (_req, res) => {
      release = () => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<meta property="og:title" content="x">') }
    })
    const first = post('http://shop.example/slow')
    while (!shop.requests.some((r) => r.path === '/slow')) await new Promise((r) => setTimeout(r, 5))
    const second = await post('http://shop.example/slow')
    expect(second.data).toEqual({ error: 'BUSY' })
    release()
    expect((await first).status).toBe(200)
  })

  it('서버 전체 동시 수 제한', async () => {
    await setup({ limits: { total: 2 } })
    const releases: (() => void)[] = []
    shop.on('shop.example', '/robots.txt', text('', 'text/plain', 404))
    shop.on('shop.example', '*', (_req, res) => {
      releases.push(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<meta property="og:title" content="x">') })
    })
    const users = [browser, new Browser(h), new Browser(h)]
    await users[1]!.login('writer')
    await users[2]!.login('reader')
    const first = post('http://shop.example/1', users[0])
    const second = post('http://shop.example/2', users[1])
    while (releases.length < 2) await new Promise((r) => setTimeout(r, 5))
    expect((await post('http://shop.example/3', users[2])).data).toEqual({ error: 'BUSY' })
    for (const release of releases) release()
    expect((await first).status).toBe(200)
    expect((await second).status).toBe(200)
  })

  it('넘겨준 곳도 그 도메인의 분당 제한에 센다', async () => {
    await setup({ limits: { userPerHour: 100, domainPerMinute: 2 } })
    shop.on('evil.example', '/robots.txt', text('', 'text/plain', 404))
    shop.on('evil.example', '*', redirect('http://cdn.example/p'))
    shop.on('cdn.example', '/p', html('<meta property="og:title" content="x">'))
    expect((await post('http://evil.example/1')).data.result.ok).toBe(true)
    expect((await post('http://evil.example/2')).data.result.ok).toBe(true)
    // cdn.example에 이미 두 번 요청했다. 세 번째로 넘기면 요청하지 않고 RATE(잠시 뒤 다시)다.
    shop.on('shop.example', '/3', redirect('http://cdn.example/p'))
    expect((await post('http://shop.example/3')).data.result).toEqual({ ok: false, reason: 'RATE', hint: 'RETRY' })
    expect(shop.requests.filter((r) => r.host === 'cdn.example' && r.path === '/p')).toHaveLength(2)
  })

  it('사진 요청은 페이지와 따로 그 도메인의 사진 분당 제한에 세고, 넘으면 건너뛰고 알린다', async () => {
    await setup({ limits: { userPerHour: 100, domainPerMinute: 1, photoDomainPerMinute: 2 } })
    // 사진이 페이지와 같은 도메인이다. 페이지 제한(1)은 페이지가 다 썼지만 사진은 사진 제한(2)으로 센다.
    const images = ['/1.png', '/2.png', '/3.png'].map((p) => `http://www.shop.example${p}`)
    for (const p of ['/1.png', '/2.png', '/3.png']) shop.on('www.shop.example', p, text(png({ width: 4, height: 4, seed: p.length + p.charCodeAt(1) }), 'image/png'))
    shop.on('shop.example', '/p', html(`<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'x', image: images })}</script>`))
    const result = (await post('http://shop.example/p')).data.result
    expect(result).toMatchObject({ ok: true, skippedPhotos: 1, skippedByRate: 1 })
    expect(result.photos).toHaveLength(2)
    expect(shop.requests.some((r) => r.path === '/3.png')).toBe(false)
  })

  it('가져오기 하나의 전체 시간을 넘으면 남은 사진을 건너뛴다', async () => {
    await setup({ limits: { totalMs: 1200 } })
    shop.on('cdn.example', '*', () => {})
    const images = ['/1.png', '/2.png', '/3.png'].map((p) => `http://cdn.example${p}`)
    shop.on('shop.example', '/p', html(`<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'x', image: images })}</script>`))
    const started = Date.now()
    const result = (await post('http://shop.example/p')).data.result
    expect(Date.now() - started).toBeLessThan(2500)
    expect(result).toMatchObject({ ok: true, photos: [], skippedPhotos: 3 })
  })

  it('같은 쇼핑몰을 잇달아 가져와도 사진이 페이지 제한에 밀리지 않는다', async () => {
    await setup({ limits: { userPerHour: 100, domainPerMinute: 3, photoDomainPerMinute: 6 } })
    const images = ['/i1.png', '/i2.png', '/i3.png'].map((p) => `http://shop.example${p}`)
    for (const p of ['/i1.png', '/i2.png', '/i3.png']) shop.on('shop.example', p, text(png({ width: 4, height: 4, seed: p.charCodeAt(2) }), 'image/png'))
    for (const n of [1, 2]) {
      shop.on('shop.example', `/p${n}`, html(`<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'x', image: images })}</script>`))
      expect((await post(`http://shop.example/p${n}`)).data.result).toMatchObject({ ok: true, skippedByRate: 0 })
    }
    // 사진 제한(6)을 다 썼다. 페이지 제한(3)은 남아 페이지는 가져오고 사진은 건너뛴다.
    shop.on('shop.example', '/p3', html(`<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'x', image: images })}</script>`))
    expect((await post('http://shop.example/p3')).data.result).toMatchObject({ ok: true, photos: [], skippedByRate: 3 })
    // 페이지 제한(3)도 다 썼다.
    expect((await post('http://shop.example/p4')).data).toMatchObject({ error: 'RATE', scope: 'domain' })
  })

  it('기록과 DB에는 도메인과 결과 코드만 남는다(주소의 경로·쿼리, 본문 없음)', async () => {
    await setup()
    shop.on('shop.example', '/secret-path-MARKER?token=QUERY-MARKER', html(productPage()))
    shop.on('shop.example', '/blocked-PATH-MARKER', html('nope', 403))
    shop.on('cdn.example', '/a.jpg', text(await jpegWithExif(10, 10), 'image/jpeg'))
    await post('http://shop.example/secret-path-MARKER?token=QUERY-MARKER')
    await post('http://shop.example/blocked-PATH-MARKER')
    await post('http://internal.example/INTERNAL-MARKER')
    expect(logs.map((l) => l.detail)).toEqual([
      { domain: 'shop.example', result: 'OK_JSON_LD', photos: 1 },
      { domain: 'shop.example', result: 'BLOCKED' },
      { domain: 'internal.example', result: 'UNREACHABLE' },
    ])
    const dumped = JSON.stringify(h.store.db.prepare('SELECT * FROM product_imports').all())
    for (const marker of ['MARKER', 'token', 'BODY', '/']) {
      expect(JSON.stringify(logs)).not.toContain(marker)
      expect(dumped).not.toContain(marker)
    }
  })

  it('기록은 30일 뒤 지운다', async () => {
    await setup()
    shop.on('shop.example', '*', html('<meta property="og:title" content="x">'))
    await post('http://shop.example/1')
    expect(imports.sweep()).toBe(0)
    h.clock.now += 31 * 24 * 60 * 60 * 1000
    expect(imports.sweep()).toBe(1)
  })
})

describe('도메인 열쇠', () => {
  it.each([
    ['shop.example', 'shop.example'], ['www.shop.example', 'shop.example'], ['a.b.coupang.com', 'coupang.com'],
    ['smartstore.naver.com', 'naver.com'], ['www.gmarket.co.kr', 'gmarket.co.kr'], ['m.11st.co.kr', '11st.co.kr'],
    ['shop.example.kr', 'example.kr'], ['93.184.215.14', '93.184.215.14'], ['[2606:4700::1]', '[2606:4700::1]'], ['WWW.Shop.Example.', 'shop.example'],
  ])('%s → %s', (host, key) => {
    expect(domainKey(host)).toBe(key)
  })
  it('기본 제한값은 계획의 제안값이다', () => {
    expect(DEFAULT_PRODUCT_IMPORT_LIMITS).toMatchObject({ userPerHour: 30, photos: 3 })
  })
})
