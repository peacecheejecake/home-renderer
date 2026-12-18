import { applyUpdate, makeVersion, type FurnitureItem } from '@home-renderer/furniture'
import { sampleItem } from '@home-renderer/furniture/testing'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDiskImageFiles } from '../src/images/files.ts'
import { inspectImage, LIBRARY_IMAGE_LIMITS, SPACE_IMAGE_LIMITS } from '../src/images/format.ts'
import type { ImageReferences } from '../src/images/service.ts'
import { createSqliteLibraryStore } from '../src/library/store.ts'
import { APP_ORIGIN, Browser, fixture, startServer, type Harness } from './helpers.ts'
import { exifWithGps, iccpChunk, iccProfile, iccSegments, jpeg, jpegSegment, png, pngChunk } from './image-fixtures.ts'

let h: Harness
beforeEach(async () => {
  h = await startServer()
})
afterEach(async () => {
  await h.close()
})

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const HOUR = 60 * 60 * 1000

function upload(b: Browser, path: string, bytes: Uint8Array, contentType = 'image/png', headers: Record<string, string> = {}) {
  return b.request('POST', path, { body: bytes, contentType, headers })
}
const spaceUpload = (b: Browser, spaceId: string, bytes: Uint8Array, contentType?: string, headers?: Record<string, string>) =>
  upload(b, `/api/spaces/${spaceId}/images`, bytes, contentType, headers)

async function urlOf(b: Browser, spaceId: string, id: string) {
  const res = await b.request('POST', `/api/spaces/${spaceId}/images/urls`, { json: { ids: [id] } })
  expect(res.status).toBe(200)
  return res.data.images[id] as { status: string; url?: string }
}

const storedCount = () => (h.store.db.prepare('SELECT COUNT(*) AS n FROM images').get() as { n: number }).n

describe('업로드 검사(M3-6 기준 1)', () => {
  it('PNG와 JPEG를 받고 해시, 종류, 크기를 서버가 다시 구한다. id는 앱과 같은 형식이다', async () => {
    const f = await fixture(h)
    const p = png({ width: 7, height: 5 })
    const res = await spaceUpload(f.writer, f.spaceId, p, 'application/octet-stream')
    expect(res.status).toBe(201)
    expect(res.data).toEqual({ id: `${sha(p)}:image/png`, type: 'image/png', size: p.length, width: 7, height: 5 })
    const j = jpeg({ width: 300, height: 200 })
    const r2 = await spaceUpload(f.writer, f.spaceId, j, 'image/jpeg', { 'x-image-sha256': sha(j) })
    expect(r2.data).toEqual({ id: `${sha(j)}:image/jpeg`, type: 'image/jpeg', size: j.length, width: 300, height: 200 })
    // 같은 파일을 다시 올리면 새로 만들지 않는다.
    expect((await spaceUpload(f.writer, f.spaceId, p)).status).toBe(200)
    expect(h.files.files.size).toBe(2)
  })

  it('SVG, HTML, 다른 형식, 위장한 파일, 깨진 파일을 거절하고 아무것도 남기지 않는다', async () => {
    const f = await fixture(h)
    const good = png()
    const badCrc = Buffer.from(good)
    badCrc[30] = badCrc[30]! ^ 0xff
    const cases: [Uint8Array, string, number, string][] = [
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml', 415, 'UNSUPPORTED_TYPE'],
      [Buffer.from('<!doctype html><script>alert(1)</script>'), 'text/html', 415, 'UNSUPPORTED_TYPE'],
      [Buffer.from('GIF89a\x01\x00\x01\x00'), 'image/gif', 415, 'UNSUPPORTED_TYPE'],
      [Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '), Buffer.alloc(20)]), 'image/webp', 415, 'UNSUPPORTED_TYPE'],
      // 내용은 PNG인데 JPEG라고 밝힌 것, PNG인데 SVG라고 밝힌 것
      [good, 'image/jpeg', 415, 'TYPE_MISMATCH'],
      [good, 'image/svg+xml', 415, 'TYPE_MISMATCH'],
      // 그림 뒤에 HTML을 붙인 파일(다른 프로그램이 HTML로 읽을 수 있다)
      [png({ trailing: Buffer.from('<html><script>alert(1)</script></html>') }), 'image/png', 400, 'CORRUPT'],
      [jpeg({ trailing: Buffer.from('<html></html>') }), 'image/jpeg', 400, 'CORRUPT'],
      [good.subarray(0, good.length - 10), 'image/png', 400, 'CORRUPT'],
      [jpeg().subarray(0, 60), 'image/jpeg', 400, 'CORRUPT'],
      [badCrc, 'image/png', 400, 'CORRUPT'],
      // 모르는 필수 구간
      [png({ extra: [pngChunk('ABCD', Buffer.from([1]))] }), 'image/png', 415, 'UNSUPPORTED_TYPE'],
    ]
    for (const [bytes, type, status, error] of cases) {
      const res = await spaceUpload(f.writer, f.spaceId, bytes, type)
      expect({ status: res.status, data: res.data }, `${type} ${error}`).toEqual({ status, data: { error } })
    }
    expect(storedCount()).toBe(0)
    expect(h.files.files.size).toBe(0)
  })

  it('위치정보가 들어갈 수 있는 부가 정보가 있으면 저장하지 않는다', async () => {
    const f = await fixture(h)
    const xmp = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><exif:GPSLatitude>37,33N</exif:GPSLatitude></x:xmpmeta>')
    const cases = [
      jpeg({ segments: [exifWithGps()] }),
      jpeg({ segments: [jpegSegment(0xe1, xmp)] }),
      jpeg({ segments: [jpegSegment(0xed, Buffer.from('Photoshop 3.0\0'))] }),
      jpeg({ segments: [jpegSegment(0xfe, Buffer.from('서울시 어딘가'))] }),
      png({ extra: [pngChunk('eXIf', Buffer.from('MM\0*'))] }),
      png({ extra: [pngChunk('tEXt', Buffer.from('Comment\0location'))] }),
      png({ extra: [pngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta/>'))] }),
      png({ extra: [pngChunk('zTXt', Buffer.from('Raw profile type exif\0\0x'))] }),
    ]
    for (const bytes of cases) {
      const res = await spaceUpload(f.writer, f.spaceId, bytes, 'application/octet-stream')
      expect(res.status).toBe(422)
      expect(res.data).toEqual({ error: 'METADATA' })
    }
    // 앱이 남기는 색 정보는 받는다(floorplan stripMetadata와 같은 규칙).
    expect((await spaceUpload(f.writer, f.spaceId, jpeg({ segments: [...iccSegments(iccProfile()), jpegSegment(0xee, Buffer.from('Adobe\0\0\0\0\0\0\0'))] }), 'image/jpeg')).status).toBe(201)
    expect((await spaceUpload(f.writer, f.spaceId, png({ extra: [pngChunk('sRGB', Buffer.from([0])), pngChunk('gAMA', Buffer.alloc(4))] }))).status).toBe(201)
    expect(storedCount()).toBe(2)
  })

  it('남기는 색 정보 구간도 형식을 보고, 그 안에 다른 자료를 숨긴 것은 METADATA로 거절한다(M3-18 보안)', async () => {
    const f = await fixture(h)
    const gps = Buffer.from('Exif\0\0MM\0*\0\0\0\x08GPSLatitude=37.5665N', 'latin1')
    const noJfif = (segments: Buffer[]) => {
      // jpeg()가 넣는 JFIF 구간을 빼고 segments를 그 자리에 넣는다.
      const bytes = jpeg({ segments })
      return Buffer.concat([bytes.subarray(0, 2), bytes.subarray(2 + 4 + 14)])
    }
    const thumbnail = jpeg({ width: 8, height: 8 })
    const exifThumbnail = jpeg({ width: 8, height: 8, segments: [exifWithGps()] })
    const rejected = [
      noJfif([jpegSegment(0xe0, gps)]),
      noJfif([jpegSegment(0xe0, Buffer.concat([Buffer.from('JFIF\0'), Buffer.from([1, 1, 0, 0, 1, 0, 1, 0, 0]), gps]))]),
      noJfif([jpegSegment(0xe0, Buffer.concat([Buffer.from('JFXX\0'), Buffer.from([0x10]), exifThumbnail]))]),
      jpeg({ segments: [jpegSegment(0xee, Buffer.from('GPS 37.5665N 126.9780E'))] }),
      jpeg({ segments: [jpegSegment(0xee, Buffer.from('Adobe\0\0\0\0\0\0\0GPS'))] }),
      jpeg({ segments: [jpegSegment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0'), Buffer.from([1, 1]), gps]))] }),
      jpeg({ segments: iccSegments(iccProfile(), 3).slice(0, 2) }),
      jpeg({ segments: [...iccSegments(iccProfile()), ...iccSegments(iccProfile())] }),
      png({ extra: [pngChunk('iCCP', Buffer.concat([Buffer.from('GPS 37.5665N\0\0'), deflateSync(gps)]))] }),
      png({ extra: [pngChunk('iCCP', Buffer.concat([Buffer.from('ICC\0\0'), Buffer.from('not zlib')]))] }),
    ]
    for (const [i, bytes] of rejected.entries()) {
      const res = await spaceUpload(f.writer, f.spaceId, bytes, 'application/octet-stream')
      expect([i, res.status, res.data]).toEqual([i, 422, { error: 'METADATA' }])
    }
    // 정상 구간: 작은 그림이 든 JFIF, 깨끗한 JPEG 작은 그림의 JFXX, 여러 조각의 ICC, PNG iCCP
    const accepted = [
      noJfif([jpegSegment(0xe0, Buffer.concat([Buffer.from('JFIF\0'), Buffer.from([1, 2, 0, 0, 72, 0, 72, 2, 1]), Buffer.alloc(6, 9)]))]),
      jpeg({ segments: [jpegSegment(0xe0, Buffer.concat([Buffer.from('JFXX\0'), Buffer.from([0x10]), thumbnail]))] }),
      jpeg({ segments: iccSegments(iccProfile('Display P3'), 3) }),
      png({ extra: [iccpChunk(iccProfile())] }),
    ]
    for (const [i, bytes] of accepted.entries()) {
      const res = await spaceUpload(f.writer, f.spaceId, bytes, 'application/octet-stream')
      expect([i, res.status]).toEqual([i, 201])
    }
  })

  it('크기 한도를 넘으면 거절한다. 라이브러리 사진은 긴 변 2048까지다', async () => {
    const f = await fixture(h)
    expect((await spaceUpload(f.writer, f.spaceId, jpeg({ width: 4096, height: 100 }), 'image/jpeg')).status).toBe(201)
    for (const bytes of [jpeg({ width: 4097, height: 100 }), png({ width: 1, height: 4097 })]) {
      const res = await spaceUpload(f.writer, f.spaceId, bytes, 'application/octet-stream')
      expect([res.status, res.data]).toEqual([413, { error: 'TOO_LARGE' }])
    }
    expect((await upload(f.writer, '/api/library/images', jpeg({ width: 2048, height: 10 }), 'image/jpeg')).status).toBe(201)
    expect((await upload(f.writer, '/api/library/images', jpeg({ width: 2049, height: 10 }), 'image/jpeg')).status).toBe(413)
    // 본문 크기 한도
    const big = Buffer.concat([jpeg(), Buffer.alloc(SPACE_IMAGE_LIMITS.maxBytes)])
    expect((await spaceUpload(f.writer, f.spaceId, big, 'image/jpeg')).status).toBe(413)
    expect((await spaceUpload(f.writer, f.spaceId, Buffer.alloc(0), 'image/png')).status).toBe(400)
  })

  it('응답은 이 공간·라이브러리 안의 정보만 드러낸다. 남이 이미 올린 파일과 처음 보는 파일의 응답이 같다', async () => {
    const f = await fixture(h)
    const theirs = png({ seed: 101 })
    const theirSpace = (await f.outsider.request('POST', '/api/spaces', { json: { name: '남의 집' } })).data.id as string
    expect((await spaceUpload(f.outsider, theirSpace, theirs)).status).toBe(201)
    expect((await upload(f.outsider, '/api/library/images', theirs)).status).toBe(201)
    const known = await spaceUpload(f.writer, f.spaceId, theirs)
    const fresh = await spaceUpload(f.writer, f.spaceId, png({ seed: 102 }))
    expect(known.status).toBe(fresh.status)
    expect(known.status).toBe(201)
    const knownLib = await upload(f.writer, '/api/library/images', theirs)
    const freshLib = await upload(f.writer, '/api/library/images', png({ seed: 103 }))
    expect([knownLib.status, freshLib.status]).toEqual([201, 201])
    // 같은 곳에 다시 올리면 200: 이미 이 공간에 있다는 것은 구성원이 알 수 있는 정보다.
    expect((await spaceUpload(f.writer, f.spaceId, theirs)).status).toBe(200)
  })

  it('WebKit canvas.toBlob 결과처럼 위치정보 없는 EXIF가 붙어도 METADATA로 거절한다(앱이 올리기 전에 없앤다)', async () => {
    const f = await fixture(h)
    // WebKit이 붙이는 것: PNG의 eXIf(ColorSpace, PixelXDimension, PixelYDimension), JPEG의 APP1 Exif와 APP13
    const tiff = Buffer.from([
      0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0,
      0, 3, 0xa0, 0x01, 0, 3, 0, 0, 0, 1, 0, 1, 0, 0, 0xa0, 0x02, 0, 4, 0, 0, 0, 1, 0, 0, 0, 4,
      0xa0, 0x03, 0, 4, 0, 0, 0, 1, 0, 0, 0, 3, 0, 0, 0, 0,
    ])
    const webkitPng = png({ extra: [pngChunk('eXIf', tiff)] })
    const webkitJpeg = jpeg({ segments: [jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])), jpegSegment(0xed, Buffer.from('Photoshop 3.0\0', 'latin1'))] })
    for (const [bytes, type] of [[webkitPng, 'image/png'], [webkitJpeg, 'image/jpeg']] as const) {
      const res = await spaceUpload(f.writer, f.spaceId, bytes, type)
      expect([res.status, res.data]).toEqual([422, { error: 'METADATA' }])
      expect((await upload(f.writer, '/api/library/images', bytes, type)).status).toBe(422)
    }
  })

  it('동시에 받는 업로드 수를 사람마다, 서버 전체로 묶는다', async () => {
    const { UploadSlots } = await import('../src/images/routes.ts')
    const slots = new UploadSlots(2, 3)
    const a1 = slots.acquire('a')!
    const a2 = slots.acquire('a')!
    expect(slots.acquire('a')).toBeNull()
    const b1 = slots.acquire('b')!
    expect(slots.acquire('c')).toBeNull()
    a1()
    a1()
    expect(slots.acquire('c')).not.toBeNull()
    expect(slots.acquire('a')).toBeNull()
    a2()
    b1()
  })

  it('밝힌 해시가 내용과 다르면 거절한다', async () => {
    const f = await fixture(h)
    const res = await spaceUpload(f.writer, f.spaceId, png(), 'image/png', { 'x-image-sha256': sha(png({ seed: 9 })) })
    expect([res.status, res.data]).toEqual([400, { error: 'HASH_MISMATCH' }])
    expect(storedCount()).toBe(0)
  })

  it('한 시간에 올릴 수 있는 양을 넘으면 거절한다', async () => {
    const s = await startServer({ extra: {} })
    try {
      // 한도를 작게 한 저장소로 바꿔 끼운다.
      const { createStorage } = await import('../src/storage.ts')
      const storage = createStorage({ db: s.store.db, files: s.files, now: () => s.clock.now, uploadBytesPerHour: 3000 })
      const { createServerApp } = await import('../src/app.ts')
      const app = createServerApp({ config: s.config, store: s.store, provider: s.fake, now: () => s.clock.now, loginRatePerMinute: 100_000, routes: () => storage.routes() })
      const address = await app.listen(0, '127.0.0.1')
      try {
        const b = new Browser({ ...s, base: `http://127.0.0.1:${address.port}` })
        await b.login('u')
        const image = png({ width: 30, height: 30 })
        expect(image.length).toBeGreaterThan(1500)
        expect(image.length).toBeLessThan(3000)
        expect((await upload(b, '/api/library/images', image)).status).toBe(201)
        expect((await upload(b, '/api/library/images', png({ width: 30, height: 30, seed: 3 }))).status).toBe(429)
        s.clock.now += HOUR
        expect((await upload(b, '/api/library/images', png({ width: 30, height: 30, seed: 3 }))).status).toBe(201)
      } finally {
        await app.close()
      }
    } finally {
      await s.close()
    }
  })
})

describe('끊긴 업로드(M3-6 기준 2)', () => {
  it('보내는 중에 끊기면 아무것도 남지 않고 같은 파일을 다시 올릴 수 있다', async () => {
    const f = await fixture(h)
    const bytes = png({ width: 200, height: 200 })
    await new Promise<void>((resolve) => {
      const req = httpRequest(`${h.base}/api/spaces/${f.spaceId}/images`, {
        method: 'POST',
        headers: { cookie: f.writer.cookieHeader, origin: APP_ORIGIN, 'content-type': 'image/png', 'content-length': String(bytes.length) },
      })
      req.on('error', () => resolve())
      req.on('response', (res) => { res.resume(); resolve() })
      req.write(bytes.subarray(0, Math.floor(bytes.length / 2)), () => {
        setTimeout(() => req.destroy(), 50)
      })
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(storedCount()).toBe(0)
    expect(h.files.files.size).toBe(0)
    const res = await spaceUpload(f.writer, f.spaceId, bytes)
    expect(res.status).toBe(201)
    const url = (await urlOf(f.writer, f.spaceId, res.data.id)).url!
    expect((await f.writer.get(url)).bytes.equals(bytes)).toBe(true)
  })

  it('디스크 저장소는 다 쓴 뒤에만 해시 이름으로 보이고, 남은 임시 파일을 정리한다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hr-images-'))
    try {
      const files = createDiskImageFiles(dir)
      const bytes = png()
      const hash = sha(bytes)
      // 끝내지 못한 업로드가 남긴 임시 파일
      writeFileSync(join(dir, 'tmp', `${hash}.dead`), bytes.subarray(0, 10))
      expect(await files.has(hash)).toBe(false)
      expect(await files.list()).toEqual([])
      await files.put(hash, bytes)
      await files.put(hash, bytes)
      expect((await files.get(hash))!.equals(bytes)).toBe(true)
      expect((await files.list()).map((x) => x.hash)).toEqual([hash])
      const old = new Date(Date.now() - 2 * HOUR)
      utimesSync(join(dir, 'tmp', `${hash}.dead`), old, old)
      expect(await files.sweepTemporary(Date.now() - HOUR)).toBe(1)
      expect(readdirSync(join(dir, 'tmp'))).toEqual([])
      await files.delete(hash)
      await files.delete(hash)
      expect(await files.get(hash)).toBeNull()
      await expect(files.get('../x')).rejects.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('다른 공간의 이미지(M3-6 기준 3)', () => {
  it('다른 공간의 이미지는 주소를 받거나, 직접 요청하거나, 붙여 가져올 수 없고 있는지도 알 수 없다', async () => {
    const f = await fixture(h)
    const other = await f.outsider.request('POST', '/api/spaces', { json: { name: '남의 집' } })
    const otherId = other.data.id as string
    const theirs = (await spaceUpload(f.outsider, otherId, png({ seed: 77 }))).data.id as string
    const hash = theirs.split(':')[0]!
    const nothing = 'b'.repeat(64)

    // 주소: 남의 것과 없는 것이 같다.
    const res = await f.owner.request('POST', `/api/spaces/${f.spaceId}/images/urls`, { json: { ids: [theirs, `${nothing}:image/png`, '../../etc'] } })
    expect(Object.values(res.data.images)).toEqual([{ status: 'missing' }, { status: 'missing' }, { status: 'missing' }])
    // 직접 요청: 서명이 없으면 있는지와 관계없이 같다.
    const a = await f.owner.get(`/api/spaces/${f.spaceId}/images/${hash}`)
    const b = await f.owner.get(`/api/spaces/${f.spaceId}/images/${nothing}`)
    expect([a.status, a.text]).toEqual([b.status, b.text])
    expect(a.status).toBe(403)
    // 남의 공간 주소의 서명을 내 공간 경로에 붙여도 열리지 않는다.
    const theirUrl = (await urlOf(f.outsider, otherId, theirs)).url!
    const forged = theirUrl.replace(`/api/spaces/${otherId}/`, `/api/spaces/${f.spaceId}/`)
    expect((await f.owner.get(forged)).status).toBe(403)
    expect((await f.outsider.get(forged)).status).toBe(404)
    // 남의 공간 경로는 구성원이 아니면 없는 공간과 같다.
    expect((await f.owner.get(theirUrl)).status).toBe(404)
    // 장면에 넣으려고 붙여도 이어지지 않는다.
    const attach = await f.owner.request('POST', `/api/spaces/${f.spaceId}/images/attach`, { json: { ids: [theirs] } })
    expect(attach.data).toEqual({ attached: [] })
    expect((await urlOf(f.owner, f.spaceId, theirs)).status).toBe('missing')
  })

  it('라이브러리 사진은 내 것만 공간에 붙일 수 있다', async () => {
    const f = await fixture(h)
    const mine = (await upload(f.writer, '/api/library/images', png({ seed: 5 }))).data.id as string
    const owners = (await upload(f.owner, '/api/library/images', png({ seed: 6 }))).data.id as string
    const res = await f.writer.request('POST', `/api/spaces/${f.spaceId}/images/attach`, { json: { ids: [mine, owners] } })
    expect(res.data).toEqual({ attached: [mine] })
    expect((await urlOf(f.reader, f.spaceId, mine)).status).toBe('ok')
    expect((await urlOf(f.reader, f.spaceId, owners)).status).toBe('missing')
    // 남의 라이브러리 사진은 주소도 받을 수 없다.
    const lib = await f.writer.request('POST', '/api/library/images/urls', { json: { ids: [owners] } })
    expect(lib.data.images[owners]).toEqual({ status: 'missing' })
  })
})

describe('주소 만료와 권한 회수(M3-6 기준 4)', () => {
  it('공용 캐시에 남지 않고, 만료되거나 회수되면 다음 요청부터 거절한다', async () => {
    const f = await fixture(h)
    const bytes = png({ seed: 11 })
    const id = (await spaceUpload(f.writer, f.spaceId, bytes)).data.id as string
    const url = (await urlOf(f.reader, f.spaceId, id)).url!
    const ok = await f.reader.get(url)
    expect(ok.status).toBe(200)
    expect(ok.bytes.equals(bytes)).toBe(true)
    expect(ok.headers.get('content-type')).toBe('image/png')
    expect(ok.headers.get('cache-control')).toBe('private, no-cache')
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
    // 브라우저 캐시의 확인 요청도 권한을 거친다.
    const etag = ok.headers.get('etag')!
    const again = await f.reader.request('GET', url, { headers: { 'if-none-match': etag } })
    expect(again.status).toBe(304)

    // 다른 구성원이 이 주소를 써도 열리지 않는다(주소에 받는 사람이 들어 있다).
    expect((await f.writer.get(url)).status).toBe(403)
    // 서명을 고치면 거절
    // 첫 글자를 늘 다른 글자로 바꾼다. 'A'로만 바꾸면 서명이 원래 'A'로 시작할 때(약 1/64) 고친 것이 아니게 된다.
    expect((await f.reader.get(url.replace(/s=(.)/, (_, c: string) => `s=${c === 'A' ? 'B' : 'A'}`))).status).toBe(403)
    expect((await f.reader.get(url.replace(/e=\d+/, (m) => `e=${Number(m.slice(2)) + 600000}`))).status).toBe(403)

    // 만료
    h.clock.now += 2 * HOUR
    const expired = await f.reader.get(url)
    expect([expired.status, expired.data]).toEqual([403, { error: 'EXPIRED' }])
    expect(expired.headers.get('cache-control')).toBe('no-store')
    h.clock.now -= 2 * HOUR

    // 회수: 내보내면 다음 요청부터 없는 공간과 같다. 캐시 확인 요청도 거절한다.
    expect((await f.owner.request('DELETE', `/api/spaces/${f.spaceId}/members/${f.ids.reader}`)).status).toBe(204)
    expect((await f.reader.get(url)).status).toBe(404)
    expect((await f.reader.request('GET', url, { headers: { 'if-none-match': etag } })).status).toBe(404)
  })

  it('로그아웃하면 받은 주소도 열리지 않는다', async () => {
    const f = await fixture(h)
    const id = (await spaceUpload(f.writer, f.spaceId, png({ seed: 12 }))).data.id as string
    const url = (await urlOf(f.writer, f.spaceId, id)).url!
    expect((await f.writer.get(url)).status).toBe(200)
    await f.writer.request('POST', '/auth/logout')
    expect((await f.writer.get(url)).status).toBe(404)
    // 쿠키 없이 주소만으로도 열리지 않는다.
    expect((await new Browser(h).get(url)).status).toBe(404)
  })

  it('라이브러리 사진도 같은 규칙이다', async () => {
    const f = await fixture(h)
    const id = (await upload(f.writer, '/api/library/images', png({ seed: 13 }))).data.id as string
    const res = await f.writer.request('POST', '/api/library/images/urls', { json: { ids: [id] } })
    const url = res.data.images[id].url as string
    expect((await f.writer.get(url)).status).toBe(200)
    expect((await f.owner.get(url)).status).toBe(403)
    expect((await new Browser(h).get(url)).status).toBe(401)
    h.clock.now += 2 * HOUR
    expect((await f.writer.get(url)).status).toBe(403)
  })
})

/** 시험용 공간 참조: 공간마다 "작업본과 커밋"에 해당하는 장면 목록 */
function sceneReferences(scenes: Map<string, { furnitureVersions: Record<string, { image?: { imageId: string } | undefined }>; photos?: string[] }[]>, busy = new Set<string>()): ImageReferences {
  return {
    async space(spaceId) {
      if (busy.has(spaceId)) return 'busy'
      return (scenes.get(spaceId) ?? []).flatMap((scene) => [
        ...Object.values(scene.furnitureVersions).flatMap((v) => (v.image ? [v.image.imageId] : [])),
        ...(scene.photos ?? []),
      ])
    },
  }
}

describe('정리 작업(M3-6 기준 5)', () => {
  it('라이브러리 가구가 쓰는 사진과 갓 올린 사진은 남기고, 오래 쓰지 않은 사진만 지운다', async () => {
    const f = await fixture(h)
    const used = (await upload(f.writer, '/api/library/images', png({ seed: 21 }))).data.id as string
    const unused = (await upload(f.writer, '/api/library/images', png({ seed: 22 }))).data.id as string
    const library = createSqliteLibraryStore(h.store.db, f.ids.writer, () => h.clock.now)
    await library.save(withPhoto(sampleItem('chair'), used), null)

    // 올린 직후에는 쓰지 않아도 지우지 않는다.
    let result = await h.storage.cleanup()
    expect(result.deleted).toEqual([])
    h.clock.now += 25 * HOUR
    result = await h.storage.cleanup()
    expect(result.deleted).toEqual([unused.split(':')[0]])
    expect(h.files.files.has(unused.split(':')[0]!)).toBe(false)
    expect(h.files.files.has(used.split(':')[0]!)).toBe(true)
  })

  it('공간 참조가 없으면 공간의 이미지는 지우지 않고, 참조(작업본·커밋)가 있으면 쓰는 것만 남긴다', async () => {
    const f = await fixture(h)
    const inScene = (await spaceUpload(f.writer, f.spaceId, png({ seed: 31 }))).data.id as string
    const inCommit = (await spaceUpload(f.writer, f.spaceId, png({ seed: 32 }))).data.id as string
    const loose = (await spaceUpload(f.writer, f.spaceId, png({ seed: 33 }))).data.id as string
    h.clock.now += 25 * HOUR
    expect((await h.storage.cleanup()).deleted).toEqual([])

    const scenes = new Map([[f.spaceId, [{ furnitureVersions: {}, photos: [inScene] }, { furnitureVersions: {}, photos: [inCommit] }]]])
    // 접속 중인 공간은 건너뛴다.
    const busy = await h.storage.cleanup(sceneReferences(scenes, new Set([f.spaceId])))
    expect(busy.deleted).toEqual([])
    expect(busy.skipped).toEqual([{ kind: 'space', spaceId: f.spaceId }])

    const result = await h.storage.cleanup(sceneReferences(scenes))
    expect(result.deleted).toEqual([loose.split(':')[0]])
    expect((await urlOf(f.writer, f.spaceId, inScene)).status).toBe('ok')
    expect((await urlOf(f.writer, f.spaceId, inCommit)).status).toBe('ok')
  })

  it('참조를 알 수 없으면(던지면) 아무것도 지우지 않는다', async () => {
    const f = await fixture(h)
    await spaceUpload(f.writer, f.spaceId, png({ seed: 41 }))
    await upload(f.writer, '/api/library/images', png({ seed: 42 }))
    h.clock.now += 25 * HOUR
    await expect(h.storage.cleanup({ space: async () => { throw new Error('작업본을 읽지 못함') } })).rejects.toThrow('작업본')
    expect(storedCount()).toBe(2)
    // 손상된 라이브러리 문서도 마찬가지다.
    h.store.db.prepare("INSERT INTO library_items (user_id, item_id, revision, updated_at, body) VALUES (?, 'bad', 'r', 0, '{')").run(f.ids.writer)
    await expect(h.storage.cleanup({ space: async () => [] })).rejects.toThrow()
    expect(storedCount()).toBe(2)
  })

  it('정리하는 사이 다시 올린 이미지는 지우지 않는다', async () => {
    const f = await fixture(h)
    const bytes = png({ seed: 51 })
    await spaceUpload(f.writer, f.spaceId, bytes)
    h.clock.now += 25 * HOUR
    let uploaded: Promise<unknown> | null = null
    const result = await h.storage.cleanup({
      space: async () => {
        // 참조를 모은 뒤 끊기 전에 같은 파일이 다시 올라온다.
        uploaded = spaceUpload(f.writer, f.spaceId, bytes)
        await uploaded
        return []
      },
    })
    expect(result.deleted).toEqual([])
    expect((await urlOf(f.writer, f.spaceId, `${sha(bytes)}:image/png`)).status).toBe('ok')
    expect(h.files.files.has(sha(bytes))).toBe(true)
  })

  it('공간과 라이브러리가 함께 쓰는 파일은 한쪽에서 쓰지 않아도 남는다', async () => {
    const f = await fixture(h)
    const id = (await upload(f.writer, '/api/library/images', png({ seed: 61 }))).data.id as string
    await f.writer.request('POST', `/api/spaces/${f.spaceId}/images/attach`, { json: { ids: [id] } })
    h.clock.now += 25 * HOUR
    const scenes = new Map([[f.spaceId, [{ furnitureVersions: {}, photos: [id] }]]])
    const result = await h.storage.cleanup(sceneReferences(scenes))
    expect(result.unlinked).toBe(1)
    expect(result.deleted).toEqual([])
    expect((await urlOf(f.writer, f.spaceId, id)).status).toBe('ok')
  })

  it('참조를 모은 뒤 끊기 전에 저장한 가구의 사진은 끊지 않는다', async () => {
    const f = await fixture(h)
    const photo = (await upload(f.writer, '/api/library/images', png({ seed: 55 }))).data.id as string
    const library = createSqliteLibraryStore(h.store.db, f.ids.writer, () => h.clock.now)
    h.clock.now += 25 * HOUR
    const result = await h.storage.images.cleanup({
      library: async () => {
        // 정리가 라이브러리를 읽은 뒤 다른 기기의 저장이 온다.
        await library.save(withPhoto(sampleItem('late'), photo), null)
        return []
      },
    }, { graceMs: 24 * HOUR })
    expect(result.unlinked).toBe(0)
    const res = await f.writer.request('POST', '/api/library/images/urls', { json: { ids: [photo] } })
    expect(res.data.images[photo].status).toBe('ok')
  })

  it('표에 없는 오래된 파일(적기 전에 멈춘 업로드)을 지운다', async () => {
    const bytes = png({ seed: 71 })
    await h.files.put(sha(bytes), bytes)
    expect((await h.storage.cleanup()).strayFiles).toEqual([])
    h.clock.now += 25 * HOUR
    expect((await h.storage.cleanup()).strayFiles).toEqual([sha(bytes)])
    expect(h.files.files.size).toBe(0)
  })
})

describe('사진 완전 삭제(M3-6 기준 6)', () => {
  it('소유자만 지울 수 있고, 지운 사진은 "삭제된 사진"으로 알린다', async () => {
    const purged: string[] = []
    const s = h
    const f = await fixture(s)
    const id = (await spaceUpload(f.writer, f.spaceId, png({ seed: 81 }))).data.id as string
    const hash = id.split(':')[0]!
    const url = (await urlOf(f.reader, f.spaceId, id)).url!
    expect((await f.writer.request('DELETE', `/api/spaces/${f.spaceId}/images/${hash}`)).status).toBe(403)
    expect((await f.owner.request('DELETE', `/api/spaces/${f.spaceId}/images/${hash}`)).status).toBe(204)
    purged.push(hash)
    // 받은 주소로도 열리지 않고, 과거 커밋이 가리키면 삭제된 사진으로 나온다.
    const res = await f.reader.get(url)
    expect([res.status, res.data]).toEqual([410, { error: 'DELETED' }])
    expect(await urlOf(f.reader, f.spaceId, id)).toEqual({ status: 'deleted' })
    expect(s.storage.images.status(f.spaceId, id)).toBe('deleted')
    // 다른 곳에서 쓰지 않으면 파일까지 바로 지운다.
    expect(s.files.files.has(hash)).toBe(false)
    expect(storedCount()).toBe(0)
    // 없는 사진을 지우면 404
    expect((await f.owner.request('DELETE', `/api/spaces/${f.spaceId}/images/${hash}`)).status).toBe(404)
  })

  it('다른 곳(라이브러리)이 쓰는 파일은 남기지만 이 공간에서는 열리지 않는다', async () => {
    const f = await fixture(h)
    const bytes = png({ seed: 82 })
    const id = (await upload(f.owner, '/api/library/images', bytes)).data.id as string
    await f.owner.request('POST', `/api/spaces/${f.spaceId}/images/attach`, { json: { ids: [id] } })
    expect((await f.owner.request('DELETE', `/api/spaces/${f.spaceId}/images/${id.split(':')[0]}`)).status).toBe(204)
    expect(await urlOf(f.reader, f.spaceId, id)).toEqual({ status: 'deleted' })
    expect(h.files.files.has(sha(bytes))).toBe(true)
    const lib = await f.owner.request('POST', '/api/library/images/urls', { json: { ids: [id] } })
    expect(lib.data.images[id].status).toBe('ok')
  })

  it('지운 사진은 같은 바이트를 다시 올리거나 붙여도 되살아나지 않고, 소유자가 삭제 표시를 풀어야 한다', async () => {
    const f = await fixture(h)
    const bytes = png({ seed: 84 })
    const id = (await spaceUpload(f.writer, f.spaceId, bytes)).data.id as string
    const hash = id.split(':')[0]!
    await upload(f.writer, '/api/library/images', bytes)
    expect((await f.owner.request('DELETE', `/api/spaces/${f.spaceId}/images/${hash}`)).status).toBe(204)

    const again = await spaceUpload(f.writer, f.spaceId, bytes)
    expect([again.status, again.data]).toEqual([409, { error: 'PHOTO_DELETED' }])
    expect((await spaceUpload(f.owner, f.spaceId, bytes)).status).toBe(409)
    expect((await f.writer.request('POST', `/api/spaces/${f.spaceId}/images/attach`, { json: { ids: [id] } })).data).toEqual({ attached: [] })
    expect(await urlOf(f.reader, f.spaceId, id)).toEqual({ status: 'deleted' })

    // 다른 공간과 라이브러리에는 영향이 없다.
    const other = (await f.writer.request('POST', '/api/spaces', { json: { name: '다른 집' } })).data.id as string
    expect((await spaceUpload(f.writer, other, bytes)).status).toBe(201)
    expect((await upload(f.writer, '/api/library/images', bytes)).status).toBe(200)

    // 표시는 소유자만 푼다.
    const undelete = (b: Browser) => b.request('DELETE', `/api/spaces/${f.spaceId}/images/${hash}/deleted`)
    expect((await undelete(f.writer)).status).toBe(403)
    expect((await undelete(f.owner)).status).toBe(204)
    expect((await undelete(f.owner)).status).toBe(404)
    // 풀어도 사진이 저절로 돌아오지는 않는다. 다시 올려야 열린다.
    expect(await urlOf(f.reader, f.spaceId, id)).toEqual({ status: 'missing' })
    expect((await spaceUpload(f.writer, f.spaceId, bytes)).status).toBe(201)
    expect((await urlOf(f.reader, f.spaceId, id)).status).toBe('ok')
  })

  it('지운 뒤 알림 자리(onPurged)를 부른다', async () => {
    const { createStorage } = await import('../src/storage.ts')
    const calls: [string, string][] = []
    const storage = createStorage({ db: h.store.db, files: h.files, now: () => h.clock.now, onPurged: (s, x) => calls.push([s, x]) })
    const f = await fixture(h)
    const image = await storage.images.upload({ kind: 'space', spaceId: f.spaceId }, png({ seed: 83 }), SPACE_IMAGE_LIMITS)
    expect(await storage.images.purge(f.spaceId, image.id, f.ids.owner)).toBe(true)
    expect(await storage.images.purge(f.spaceId, image.id, f.ids.owner)).toBe(false)
    expect(calls).toEqual([[f.spaceId, image.hash]])
  })
})

function withPhoto(item: FurnitureItem, imageId: string): FurnitureItem {
  return applyUpdate({ ...item, photos: [], primaryPhoto: undefined } as FurnitureItem, {
    addPhotos: [{ imageId, width: 4, height: 3 }], primaryPhoto: imageId,
  }).item
}

describe('놓인 가구의 사본(M3-6 기준 7)', () => {
  // 서버 작업본·커밋 저장(M3-7, M3-10) 전이라 장면은 시험 안의 객체다. 여기서 확인하는 것은 라이브러리를 고치고 지워도
  // 사본이 가리키는 사진이 공간에서 계속 열리는 것(정리 작업 포함)과, 사본이 라이브러리와 따로인 값이라는 것이다.
  it('원래 주인이 라이브러리 가구를 고치거나 지워도 사본의 사진은 공간에서 그대로 열린다', async () => {
    const f = await fixture(h)
    const photo = (await upload(f.owner, '/api/library/images', png({ seed: 91 }))).data.id as string
    const library = createSqliteLibraryStore(h.store.db, f.ids.owner, () => h.clock.now)
    const saved = await library.save(withPhoto(sampleItem('sofa'), photo), null)

    // 놓기: 사본을 만들어 장면(작업본)에 넣고, 사본의 사진을 공간에 잇는다.
    const version = makeVersion((await library.load('sofa'))!.item)
    expect(version.image?.imageId).toBe(photo)
    expect((await f.owner.request('POST', `/api/spaces/${f.spaceId}/images/attach`, { json: { ids: [photo] } })).data).toEqual({ attached: [photo] })
    const workingCopy = { furnitureVersions: { [version.id]: version } }
    const commit = structuredClone(workingCopy)

    // 주인이 가구를 고치고 지운다.
    await library.save(applyUpdate((await library.load('sofa'))!.item, { name: '바뀐 소파' }).item, saved.revision)
    await library.delete('sofa')
    h.clock.now += 25 * HOUR
    const result = await h.storage.cleanup(sceneReferences(new Map([[f.spaceId, [workingCopy, commit]]])))
    expect(result.deleted).toEqual([])
    // 라이브러리에서는 빠졌지만 공간에서는 그대로 열린다.
    const url = (await urlOf(f.reader, f.spaceId, photo)).url!
    expect((await f.reader.get(url)).status).toBe(200)
    const lib = await f.owner.request('POST', '/api/library/images/urls', { json: { ids: [photo] } })
    expect(lib.data.images[photo]).toEqual({ status: 'missing' })
    expect(makeVersion(withPhoto(sampleItem('sofa'), photo))).toEqual(version)
  })
})

describe('형식 검사 함수', () => {
  it('앱의 id(해시:타입)와 같은 값을 만든다', () => {
    const bytes = png()
    expect(inspectImage(bytes, LIBRARY_IMAGE_LIMITS).id).toBe(`${sha(bytes)}:image/png`)
  })
})
