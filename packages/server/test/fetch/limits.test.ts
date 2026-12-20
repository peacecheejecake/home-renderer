import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createHttpsServer } from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, constants as zlibConstants, gzipSync, deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSafeFetcher, FetchRefused, type FetchFailure, type FetchLimits } from '../../src/fetch/fetcher.ts'
import { fakeDns, outsideAttempts, PUBLIC_V4, shopFetcher, startShop, type FakeShop } from './harness.ts'
import { HAS_OPENSSL } from '../ops/fake-monitor.ts'

/** 크기·시간 한도(M4-12 기준 2). 넘으면 끊는다. */

const SMALL: FetchLimits = { maxBytes: 64 * 1024, timeoutMs: 1500, maxRedirects: 3 }

async function refused(promise: Promise<unknown>): Promise<FetchFailure> {
  try {
    await promise
  } catch (error) {
    if (error instanceof FetchRefused) return error.code
    throw error
  }
  throw new Error('거절되지 않았다')
}

let shop: FakeShop
const dns = fakeDns({ 'shop.example': [PUBLIC_V4] })
beforeEach(async () => {
  shop = await startShop()
})
afterEach(async () => {
  await shop.close()
})

describe('크기 한도', () => {
  it('Content-Length가 한도를 넘으면 본문을 받지 않고 거절한다', async () => {
    // 머리글만 보내고 본문은 보내지 않는다. 선검사가 없으면 본문을 기다리다 시간 한도에 걸린다.
    shop.on('shop.example', '/', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-length': String(SMALL.maxBytes + 1) })
      res.flushHeaders()
    })
    const started = Date.now()
    expect(await refused(shopFetcher(shop, dns).get('http://shop.example/', 'text/html', SMALL))).toBe('TOO_LARGE')
    expect(Date.now() - started).toBeLessThan(SMALL.timeoutMs / 2)
  })

  it('길이를 밝히지 않고 끝없이 보내면 한도에서 끊는다', async () => {
    let sent = 0
    let closed = false
    shop.on('shop.example', '/', (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      const timer = setInterval(() => {
        sent += 16 * 1024
        res.write(Buffer.alloc(16 * 1024, 0x61))
      }, 1)
      req.socket.once('close', () => { clearInterval(timer); closed = true })
    })
    expect(await refused(shopFetcher(shop, dns).get('http://shop.example/', 'text/html', SMALL))).toBe('TOO_LARGE')
    await new Promise((r) => setTimeout(r, 100))
    expect(closed).toBe(true)
    expect(sent).toBeLessThan(SMALL.maxBytes * 20)
  })

  it.each([
    ['gzip', (b: Buffer) => gzipSync(b)],
    ['deflate', (b: Buffer) => deflateSync(b)],
    // 기본 품질(11)로 50MB를 누르면 폭탄을 만드는 데만 1초, 부하 때 수 초가 걸려 시험 한도를 넘었다. 품질 5도 100byte 안팎이다.
    ['br', (b: Buffer) => brotliCompressSync(b, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } })],
  ] as const)('압축 폭탄(%s): 압축을 푼 크기가 한도를 넘으면 끊는다', async (encoding, compress) => {
    const bomb = compress(Buffer.alloc(50 * 1024 * 1024, 0x61))
    expect(bomb.length).toBeLessThan(SMALL.maxBytes)
    shop.on('shop.example', '/', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': encoding, 'content-length': String(bomb.length) })
      res.end(bomb)
    })
    expect(await refused(shopFetcher(shop, dns).get('http://shop.example/', 'text/html', SMALL))).toBe('TOO_LARGE')
  })

  it('한도 안의 압축 본문은 풀어서 돌려준다', async () => {
    shop.on('shop.example', '/', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=UTF-8', 'content-encoding': 'gzip' })
      res.end(gzipSync(Buffer.from('<title>상품</title>')))
    })
    const response = await shopFetcher(shop, dns).get('http://shop.example/', 'text/html', SMALL)
    expect(response.body.toString('utf8')).toBe('<title>상품</title>')
    expect(response.type).toBe('text/html')
    expect(response.charset).toBe('utf-8')
  })

  it('모르는 압축 방식과 깨진 압축은 거절한다', async () => {
    shop.on('shop.example', '/zstd', (_req, res) => { res.writeHead(200, { 'content-encoding': 'zstd' }); res.end('x') })
    shop.on('shop.example', '/bad', (_req, res) => { res.writeHead(200, { 'content-encoding': 'gzip' }); res.end('not gzip') })
    const fetcher = shopFetcher(shop, dns)
    expect(await refused(fetcher.get('http://shop.example/zstd', 'text/html', SMALL))).toBe('DECODE')
    expect(await refused(fetcher.get('http://shop.example/bad', 'text/html', SMALL))).toBe('DECODE')
  })
})

describe('시간 한도', () => {
  it('머리글을 보내지 않는 서버는 시간 한도에서 끊는다', async () => {
    shop.on('shop.example', '/', () => {})
    const started = Date.now()
    expect(await refused(shopFetcher(shop, dns).get('http://shop.example/', 'text/html', SMALL))).toBe('TIMEOUT')
    expect(Date.now() - started).toBeLessThan(SMALL.timeoutMs + 500)
  })

  it('조금씩 흘려보내는 서버도 전체 시간에서 끊는다', async () => {
    let closed = false
    shop.on('shop.example', '/', (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      const timer = setInterval(() => res.write('a'), 50)
      req.socket.once('close', () => { clearInterval(timer); closed = true })
    })
    const started = Date.now()
    expect(await refused(shopFetcher(shop, dns).get('http://shop.example/', 'text/html', SMALL))).toBe('TIMEOUT')
    expect(Date.now() - started).toBeLessThan(SMALL.timeoutMs + 500)
    await new Promise((r) => setTimeout(r, 100))
    expect(closed).toBe(true)
  })

  it('이름 풀기가 늦게 끝나도 시간이 지난 뒤에는 연결하지 않는다', async () => {
    const slow = Object.assign(async () => {
      await new Promise((r) => setTimeout(r, 300))
      return [{ address: PUBLIC_V4, family: 4 }]
    }, { calls: [] as string[] })
    const fetcher = shopFetcher(shop, slow)
    expect(await refused(fetcher.get('http://shop.example/', 'text/html', { ...SMALL, timeoutMs: 100 }))).toBe('TIMEOUT')
    await new Promise((r) => setTimeout(r, 400))
    expect(fetcher.dials).toEqual([])
    expect(shop.requests).toEqual([])
  })
})

describe('시험 안전장치', () => {
  it('이 기기 밖으로의 소켓 연결은 막히고 기록된다', () => {
    expect(() => net.connect({ host: '8.8.8.8', port: 80 })).toThrow('막혔다')
    expect(outsideAttempts).toEqual(['socket 8.8.8.8'])
    outsideAttempts.length = 0
  })

  it('dial 없이 만든 페처도 가짜 해석기의 바깥 주소로는 실제로 나가려 하므로 막힌다', async () => {
    const fetcher = createSafeFetcher({ resolve: dns })
    expect(await refused(fetcher.get('http://shop.example/', 'text/html', SMALL))).toBe('CONNECT')
    expect(outsideAttempts).toEqual([`socket ${PUBLIC_V4}`])
    outsideAttempts.length = 0
  })

  it('시스템 이름 풀기도 막힌다', async () => {
    const fetcher = createSafeFetcher()
    expect(await refused(fetcher.get('http://shop.example/', 'text/html', SMALL))).toBe('DNS')
    expect(outsideAttempts).toEqual(['dns shop.example'])
    outsideAttempts.length = 0
  })
})

describe.skipIf(!HAS_OPENSSL)('https', () => {
  let dir = ''
  let server: ReturnType<typeof createHttpsServer> | null = null
  let ca: Buffer
  let port = 0
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-shop-'))
    const made = spawnSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '1',
      '-subj', '/CN=shop.example', '-addext', 'subjectAltName=DNS:shop.example',
    ], { stdio: 'ignore' })
    if (made.status !== 0) throw new Error('openssl')
    ca = readFileSync(join(dir, 'cert.pem'))
    server = createHttpsServer({ key: readFileSync(join(dir, 'key.pem')), cert: ca }, (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(`<title>${req.headers.host}</title>`)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    port = (server.address() as net.AddressInfo).port
  })
  afterEach(async () => {
    server?.closeAllConnections()
    await new Promise<void>((resolve) => server?.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('검사한 주소로 연결하되 인증서는 사용자가 준 이름으로 확인한다', async () => {
    const fetcher = shopFetcher({ port }, fakeDns({ 'shop.example': [PUBLIC_V4], 'other.example': [PUBLIC_V4] }), { ca })
    const response = await fetcher.get('https://shop.example/', 'text/html', SMALL)
    expect(response.body.toString()).toBe('<title>shop.example</title>')
    // 인증서 이름이 다르면 연결하지 않는다.
    expect(await refused(fetcher.get('https://other.example/', 'text/html', SMALL))).toBe('CONNECT')
  })

  it('믿지 않는 인증서는 거절한다', async () => {
    const fetcher = shopFetcher({ port }, fakeDns({ 'shop.example': [PUBLIC_V4] }))
    expect(await refused(fetcher.get('https://shop.example/', 'text/html', SMALL))).toBe('CONNECT')
  })
})

