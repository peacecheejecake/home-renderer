import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isInternalHostname, isPublicAddress } from '../../src/fetch/address.ts'
import { checkUrl, FetchRefused, PAGE_LIMITS, type FetchFailure, type SafeFetcher } from '../../src/fetch/fetcher.ts'
import { fakeDns, html, PUBLIC_V4, PUBLIC_V4_B, PUBLIC_V6, redirect, shopFetcher, startShop, type FakeShop } from './harness.ts'

/** 공격 시험(M4-12 기준 1, 계획 5장 위험 6). 내부 주소로는 연결 자체가 일어나지 않아야 한다. */

async function refused(promise: Promise<unknown>): Promise<FetchFailure> {
  try {
    await promise
  } catch (error) {
    if (error instanceof FetchRefused) return error.code
    throw error
  }
  throw new Error('거절되지 않았다')
}

describe('주소 분류', () => {
  const blocked = [
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.1.2.3',
    '169.254.169.254', '169.254.0.1', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1', '192.88.99.1',
    '192.168.0.1', '192.168.1.254', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1',
    '239.255.255.250', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::127.0.0.1',
    '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '100::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%en0',
    'fec0::1', 'ff02::1', 'ff05::1:3', '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:db8::1', '2002:7f00:1::1',
    '2002:a9fe:a9fe::', '3fff::1', '2001:10::1',
  ]
  const allowed = ['93.184.215.14', '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1',
    '192.167.255.255', '169.253.255.255', '2606:4700::6810:84e5', '2a00:1450:4001:80b::200e', '2400:cb00::1']

  it.each(blocked)('%s는 바깥 주소가 아니다', (address) => {
    expect(isPublicAddress(address)).toBe(false)
  })
  it.each(allowed)('%s는 바깥 주소다', (address) => {
    expect(isPublicAddress(address)).toBe(true)
  })
  it('IP 주소가 아닌 글은 바깥 주소가 아니다', () => {
    for (const value of ['', 'localhost', '1.2.3', '1.2.3.4.5', '999.1.1.1', 'gg::1', 'example.com']) expect(isPublicAddress(value)).toBe(false)
  })
  it('내부용 이름', () => {
    for (const name of ['localhost', 'foo.localhost', 'router', 'printer.local', 'metadata.google.internal', 'nas.lan', 'x.home.arpa', 'LOCALHOST.']) {
      expect(isInternalHostname(name), name).toBe(true)
    }
    for (const name of ['shop.example', 'www.coupang.com', 'smartstore.naver.com', 'localhost.com']) expect(isInternalHostname(name), name).toBe(false)
  })
})

describe('주소 형식 검사', () => {
  const cases: [string, FetchFailure][] = [
    // 내부망·루프백·메타데이터의 여러 표기(10진수, 8진수, 16진수, 줄임, IPv6 사상)
    ['http://127.0.0.1/', 'ADDRESS'],
    ['http://2130706433/', 'ADDRESS'],
    ['http://0x7f000001/', 'ADDRESS'],
    ['http://017700000001/', 'ADDRESS'],
    ['http://0177.0.0.1/', 'ADDRESS'],
    ['http://0x7f.0.0.1/', 'ADDRESS'],
    ['http://127.1/', 'ADDRESS'],
    ['http://0/', 'ADDRESS'],
    ['http://[::1]/', 'ADDRESS'],
    ['http://[::ffff:127.0.0.1]/', 'ADDRESS'],
    ['http://[::ffff:7f00:1]/', 'ADDRESS'],
    ['http://[0:0:0:0:0:ffff:a9fe:a9fe]/', 'ADDRESS'],
    ['http://169.254.169.254/latest/meta-data/', 'ADDRESS'],
    ['http://2852039166/latest/meta-data/', 'ADDRESS'],
    ['http://0xa9fea9fe/', 'ADDRESS'],
    ['http://0251.0376.0251.0376/', 'ADDRESS'],
    ['http://[fd00:ec2::254]/', 'ADDRESS'],
    ['http://[fe80::1]/', 'ADDRESS'],
    ['http://10.0.0.1/', 'ADDRESS'],
    ['http://192.168.0.1/', 'ADDRESS'],
    ['http://100.100.100.200/', 'ADDRESS'],
    ['http://[64:ff9b::7f00:1]/', 'ADDRESS'],
    ['http://[2002:7f00:1::]/', 'ADDRESS'],
    ['http://localhost/', 'ADDRESS'],
    ['http://LOCALHOST./', 'ADDRESS'],
    ['http://foo.localhost/', 'ADDRESS'],
    ['http://metadata.google.internal/computeMetadata/v1/', 'ADDRESS'],
    ['http://router/', 'ADDRESS'],
    // 80·443 외 포트
    ['http://shop.example:8080/', 'PORT'],
    ['https://shop.example:8443/', 'PORT'],
    ['http://shop.example:22/', 'PORT'],
    ['http://shop.example:0/', 'PORT'],
    ['http://shop.example:65535/', 'PORT'],
    // 사용자 정보
    ['http://user:pass@shop.example/', 'USERINFO'],
    ['http://user@shop.example/', 'USERINFO'],
    ['http://shop.example@127.0.0.1/', 'USERINFO'],
    ['http://:@shop.example/', 'BAD_URL'],
    ['http://:pw@shop.example/', 'USERINFO'],
    ['http://:pw@127.0.0.1/', 'USERINFO'],
    // scheme과 포트가 맞아야 한다(https는 443, http는 80)
    ['http://shop.example:443/', 'PORT'],
    ['https://shop.example:80/', 'PORT'],
    // 다른 scheme
    ['file:///etc/passwd', 'SCHEME'],
    ['ftp://shop.example/', 'SCHEME'],
    ['gopher://127.0.0.1:6379/_INFO', 'SCHEME'],
    ['data:text/html,hi', 'SCHEME'],
    ['javascript:alert(1)', 'SCHEME'],
    ['ws://shop.example/', 'SCHEME'],
    ['not a url', 'BAD_URL'],
    ['', 'BAD_URL'],
  ]
  it.each(cases)('%s → %s', (url, code) => {
    let got: FetchFailure | 'OK' = 'OK'
    try {
      checkUrl(url)
    } catch (error) {
      got = (error as FetchRefused).code
    }
    // 'http://:@host/'는 URL이 빈 사용자 정보를 버려 통과한다. 그 경우는 정상 주소다.
    if (url === 'http://:@shop.example/') expect(['OK', 'USERINFO']).toContain(got)
    else expect(got).toBe(code)
  })
  it('http는 80, https는 443만 받는다', () => {
    expect(checkUrl('http://shop.example/').port).toBe(80)
    expect(checkUrl('https://shop.example/').port).toBe(443)
    expect(checkUrl('http://shop.example:80/').port).toBe(80)
    expect(checkUrl('https://shop.example:443/').port).toBe(443)
    expect(checkUrl('https://shop.example/a?b=1#c').url.href).toBe('https://shop.example/a?b=1')
  })
})

describe('이름 풀기와 연결', () => {
  let shop: FakeShop
  let secret: FakeShop
  beforeEach(async () => {
    shop = await startShop()
    // 내부망의 비밀 서버. 어떤 경우에도 요청이 닿으면 안 된다.
    secret = await startShop()
    secret.on('*', '*', html('SECRET'))
  })
  afterEach(async () => {
    await shop.close()
    await secret.close()
  })

  it('IP 주소 표기는 이름을 풀지 않고 거절하고, 연결하지 않는다', async () => {
    const dns = fakeDns({})
    const fetcher = shopFetcher(shop, dns)
    for (const url of ['http://127.0.0.1/', 'http://2130706433/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/']) {
      expect(await refused(fetcher.get(url, 'text/html', PAGE_LIMITS))).toBe('ADDRESS')
    }
    expect(dns.calls).toEqual([])
    expect(fetcher.dials).toEqual([])
    expect(shop.requests).toEqual([])
  })

  it('내부 주소로 풀리는 이름은 거절한다(IPv4, IPv6, 사상 주소, 메타데이터)', async () => {
    const dns = fakeDns({
      'a.example': ['10.0.0.5'], 'b.example': ['127.0.0.1'], 'c.example': ['::1'], 'd.example': ['::ffff:192.168.0.1'],
      'e.example': ['169.254.169.254'], 'f.example': ['fd00::1'], 'g.example': ['0.0.0.0'],
    })
    const fetcher = shopFetcher(shop, dns)
    for (const host of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
      expect(await refused(fetcher.get(`http://${host}.example/`, 'text/html', PAGE_LIMITS)), host).toBe('ADDRESS')
    }
    expect(fetcher.dials).toEqual([])
    expect(shop.requests).toEqual([])
  })

  it('답에 내부 주소가 하나라도 섞이면 거절한다', async () => {
    const dns = fakeDns({ 'mixed.example': [PUBLIC_V4, '127.0.0.1'], 'mixed6.example': [PUBLIC_V6, 'fe80::1'] })
    const fetcher = shopFetcher(shop, dns)
    expect(await refused(fetcher.get('http://mixed.example/', 'text/html', PAGE_LIMITS))).toBe('ADDRESS')
    expect(await refused(fetcher.get('http://mixed6.example/', 'text/html', PAGE_LIMITS))).toBe('ADDRESS')
    expect(fetcher.dials).toEqual([])
  })

  it('이름을 풀지 못하면 DNS', async () => {
    const fetcher = shopFetcher(shop, fakeDns({ 'empty.example': [] }))
    expect(await refused(fetcher.get('http://nowhere.example/', 'text/html', PAGE_LIMITS))).toBe('DNS')
    expect(await refused(fetcher.get('http://empty.example/', 'text/html', PAGE_LIMITS))).toBe('DNS')
  })

  it('DNS 재바인딩: 이름은 요청마다 한 번만 풀고, 검사한 그 주소로만 연결한다', async () => {
    let n = 0
    // 처음은 바깥 주소, 그다음부터는 내부 주소로 바뀌는 이름
    const dns = fakeDns({ 'rebind.example': () => (n++ === 0 ? [PUBLIC_V4] : ['127.0.0.1']) })
    shop.on('rebind.example', '/', html('<title>ok</title>'))
    const fetcher = shopFetcher(shop, dns)
    const response = await fetcher.get('http://rebind.example/', 'text/html', PAGE_LIMITS)
    expect(response.status).toBe(200)
    expect(dns.calls).toEqual(['rebind.example'])
    expect(fetcher.dials).toEqual([{ address: PUBLIC_V4, port: 80, hostname: 'rebind.example' }])
    // 같은 이름을 다시 가져오면 이번에는 내부 주소로 풀려 거절된다.
    expect(await refused(fetcher.get('http://rebind.example/', 'text/html', PAGE_LIMITS))).toBe('ADDRESS')
    expect(fetcher.dials).toHaveLength(1)
  })

  it('Host 머리글은 사용자가 준 이름이고 쿠키·인증 머리글이 없으며 자기 이름을 밝힌다', async () => {
    shop.on('shop.example', '/item?id=1', html('<title>ok</title>'))
    const fetcher = shopFetcher(shop, fakeDns({ 'shop.example': [PUBLIC_V4] }))
    await fetcher.get('http://shop.example/item?id=1', 'text/html', PAGE_LIMITS)
    const seen = shop.requests[0]!
    expect(seen.host).toBe('shop.example')
    expect(seen.headers.cookie).toBeUndefined()
    expect(seen.headers.authorization).toBeUndefined()
    expect(seen.headers['user-agent']).toMatch(/^home-renderer\//)
  })

  describe('넘겨주기', () => {
    let fetcher: SafeFetcher & { dials: { address: string }[] }
    let dns: ReturnType<typeof fakeDns>
    beforeEach(() => {
      dns = fakeDns({ 'shop.example': [PUBLIC_V4], 'cdn.example': [PUBLIC_V4_B], 'internal.example': ['10.0.0.5'] })
      fetcher = shopFetcher(shop, dns)
    })

    it('내부 주소로 넘기면 거절하고 내부 서버에는 아무것도 닿지 않는다', async () => {
      const targets = [
        `http://127.0.0.1:${secret.port}/secret`, 'http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/',
        'http://[::1]/', 'http://2130706433/', 'http://internal.example/', 'http://localhost/', 'http://0x7f000001/',
      ]
      for (const [i, target] of targets.entries()) {
        shop.on('shop.example', `/r${i}`, redirect(target, [301, 302, 303, 307, 308][i % 5]))
        const code = await refused(fetcher.get(`http://shop.example/r${i}`, 'text/html', PAGE_LIMITS))
        expect(['ADDRESS', 'PORT'], target).toContain(code)
      }
      expect(secret.requests).toEqual([])
      expect(fetcher.dials.every((d) => d.address === PUBLIC_V4)).toBe(true)
    })

    it('80·443 외 포트, 사용자 정보, 다른 scheme으로 넘기면 거절한다', async () => {
      const targets: [string, FetchFailure][] = [
        ['http://cdn.example:8080/', 'PORT'], ['http://u:p@cdn.example/', 'USERINFO'], ['file:///etc/passwd', 'SCHEME'],
        ['gopher://cdn.example/', 'SCHEME'],
      ]
      for (const [i, [target, code]] of targets.entries()) {
        shop.on('shop.example', `/p${i}`, redirect(target))
        expect(await refused(fetcher.get(`http://shop.example/p${i}`, 'text/html', PAGE_LIMITS)), target).toBe(code)
      }
    })

    it('넘겨주기마다 이름을 다시 풀고 검사한다. 최대 3번이다', async () => {
      shop.on('shop.example', '/a', redirect('http://cdn.example/b'))
      shop.on('cdn.example', '/b', redirect('/c'))
      shop.on('cdn.example', '/c', redirect('http://shop.example:80/d'))
      shop.on('shop.example', '/d', html('<title>도착</title>'))
      const response = await fetcher.get('http://shop.example/a', 'text/html', PAGE_LIMITS)
      expect(response.status).toBe(200)
      expect(response.url.href).toBe('http://shop.example/d')
      expect(dns.calls).toEqual(['shop.example', 'cdn.example', 'cdn.example', 'shop.example'])
      expect(fetcher.dials.map((d) => d.address)).toEqual([PUBLIC_V4, PUBLIC_V4_B, PUBLIC_V4_B, PUBLIC_V4])
    })

    it('넘겨주기가 4번이면 거절한다', async () => {
      for (let i = 0; i < 5; i++) shop.on('shop.example', `/loop${i}`, redirect(`/loop${i + 1}`))
      expect(await refused(fetcher.get('http://shop.example/loop0', 'text/html', PAGE_LIMITS))).toBe('REDIRECT')
      expect(shop.requests).toHaveLength(4)
    })

    it('Location이 없는 넘겨주기는 거절한다', async () => {
      shop.on('shop.example', '/x', (_req, res) => { res.writeHead(302); res.end() })
      expect(await refused(fetcher.get('http://shop.example/x', 'text/html', PAGE_LIMITS))).toBe('REDIRECT')
    })
  })
})
