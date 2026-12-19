import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isDeniedAddress, parseDenyList } from '../../src/fetch/address.ts'
import { loadProductImportConfig } from '../../src/fetch/config.ts'
import { FetchRefused, PAGE_LIMITS, type FetchFailure } from '../../src/fetch/fetcher.ts'
import { ConfigError } from '../../src/config.ts'
import { fakeDns, html, PUBLIC_V4, PUBLIC_V6, redirect, shopFetcher, startShop, type FakeShop } from './harness.ts'

/**
 * 운영자가 막는 주소(HOME_RENDERER_FETCH_DENY, M4-13 보안 공격 조치).
 * 집 컴퓨터 서버에서 공유기 WAN 주소(공인 주소)는 바깥 주소 검사를 통과하므로 따로 막아야 한다.
 */

/** 공유기 WAN 주소라고 치는 공인 주소. 연결은 dial이 이 기기로 돌린다. */
const WAN = '121.134.5.6'
const WAN6_NET = '2001:2d8:1234::/48'

async function refused(promise: Promise<unknown>): Promise<FetchFailure> {
  try {
    await promise
  } catch (error) {
    if (error instanceof FetchRefused) return error.code
    throw error
  }
  throw new Error('거절되지 않았다')
}

describe('막을 주소 목록 읽기', () => {
  it('IP 주소와 CIDR를 쉼표나 공백으로 가른다', () => {
    const deny = parseDenyList(` ${WAN}, 211.0.0.0/8  ${WAN6_NET}\n2606:4700::1 `)
    expect(deny.entries).toEqual([WAN, '211.0.0.0/8', WAN6_NET, '2606:4700::1'])
    expect(isDeniedAddress(WAN, deny)).toBe(true)
    expect(isDeniedAddress('121.134.5.7', deny)).toBe(false)
    expect(isDeniedAddress('211.234.1.2', deny)).toBe(true)
    expect(isDeniedAddress('2001:2d8:1234:ffff::1', deny)).toBe(true)
    expect(isDeniedAddress('2001:2d8:1235::1', deny)).toBe(false)
    expect(isDeniedAddress('2606:4700:0::1', deny)).toBe(true)
    // IPv4 사상 IPv6도 안의 IPv4로 본다(바깥 주소 검사에서도 거절되지만 두 겹으로).
    expect(isDeniedAddress(`::ffff:${WAN}`, deny)).toBe(true)
    expect(isDeniedAddress('not-an-ip', deny)).toBe(false)
  })

  it('사상 IPv6로 적은 항목은 안의 IPv4로 막는다', () => {
    const deny = parseDenyList(`::ffff:${WAN}, ::ffff:211.0.0.0/104, ::ffff:7a00:1`)
    expect(isDeniedAddress(WAN, deny)).toBe(true)
    expect(isDeniedAddress(`::ffff:${WAN}`, deny)).toBe(true)
    expect(isDeniedAddress('211.234.1.2', deny)).toBe(true)
    expect(isDeniedAddress('122.0.0.1', deny)).toBe(true)
    expect(isDeniedAddress('121.134.5.7', deny)).toBe(false)
    expect(deny.v6).toEqual([])
    // ::ffff:0:0/96은 IPv4 전체라 /0처럼 받지 않는다.
    expect(() => parseDenyList('::ffff:0:0/96')).toThrow('::ffff:0:0/96')
  })

  it('빈 값이면 빈 목록이다', () => {
    expect(parseDenyList('').entries).toEqual([])
    expect(parseDenyList(' , ').entries).toEqual([])
  })

  it.each([
    'example.com', '121.134.5', '121.134.5.256', '121.134.5.6/33', '121.134.5.6/', '121.134.5.6/0', '::/0', '2001:db8::/129',
    'fe80::1%en0', '121.134.5.6/8x', '1.2.3.4/-1', '010.0.0.1',
  ])('잘못된 항목 %s는 거절한다', (entry) => {
    expect(() => parseDenyList(`${WAN}, ${entry}`)).toThrow(entry)
  })

  it('설정이 잘못되면 시작을 거절한다(가져오기가 꺼져 있어도)', () => {
    for (const env of [
      { HOME_RENDERER_FETCH_DENY: 'router.home' },
      { HOME_RENDERER_FETCH_DENY: '1.2.3.4/40', HOME_RENDERER_PRODUCT_IMPORT: 'on' },
      { HOME_RENDERER_FETCH_DENY: '1.2.3.4;5.6.7.8', HOME_RENDERER_PRODUCT_IMPORT: 'off' },
    ]) {
      expect(() => loadProductImportConfig(env)).toThrow(ConfigError)
      expect(() => loadProductImportConfig(env)).toThrow(/HOME_RENDERER_FETCH_DENY/)
    }
    const config = loadProductImportConfig({ HOME_RENDERER_FETCH_DENY: `${WAN},${WAN6_NET}`, HOME_RENDERER_PRODUCT_IMPORT: 'on' })
    expect(config.enabled).toBe(true)
    expect(config.deny.entries).toEqual([WAN, WAN6_NET])
    expect(loadProductImportConfig({}).deny.entries).toEqual([])
  })
})

describe('막은 주소로는 연결하지 않는다', () => {
  let shop: FakeShop
  beforeEach(async () => {
    shop = await startShop()
    for (const host of ['shop.example', 'wan.example', 'mixed.example', 'wan6.example', 'mixed6.example', WAN, '[2001:2d8:1234::1]']) {
      shop.on(host, '*', html('<title>공유기 관리 화면</title>'))
    }
  })
  afterEach(async () => {
    await shop.close()
  })

  const deny = parseDenyList(`${WAN}, ${WAN6_NET}`)

  it('주소 글로 준 막은 주소는 이름을 풀지 않고 거절한다', async () => {
    const dns = fakeDns({})
    const fetcher = shopFetcher(shop, dns, { deny })
    for (const url of [`http://${WAN}/`, `https://${WAN}/`, 'http://[2001:2d8:1234::1]/']) {
      expect(await refused(fetcher.get(url, 'text/html', PAGE_LIMITS)), url).toBe('ADDRESS')
    }
    expect(dns.calls).toEqual([])
    expect(fetcher.dials).toEqual([])
    expect(shop.requests).toEqual([])
  })

  it('막은 주소로 풀리는 이름은 거절한다(답에 하나라도 섞여도)', async () => {
    const dns = fakeDns({
      'wan.example': [WAN], 'mixed.example': [PUBLIC_V4, WAN], 'wan6.example': ['2001:2d8:1234:1::5'], 'mixed6.example': [PUBLIC_V6, '2001:2d8:1234::9'],
    })
    const fetcher = shopFetcher(shop, dns, { deny })
    for (const host of ['wan', 'mixed', 'wan6', 'mixed6']) {
      expect(await refused(fetcher.get(`http://${host}.example/`, 'text/html', PAGE_LIMITS)), host).toBe('ADDRESS')
    }
    expect(fetcher.dials).toEqual([])
    expect(shop.requests).toEqual([])
  })

  it('넘겨준 곳이 막은 주소면 거절하고 그곳에는 닿지 않는다', async () => {
    const dns = fakeDns({ 'shop.example': [PUBLIC_V4], 'wan.example': [WAN] })
    const fetcher = shopFetcher(shop, dns, { deny })
    shop.on('shop.example', '/to-ip', redirect(`http://${WAN}/admin`))
    shop.on('shop.example', '/to-name', redirect('http://wan.example/admin'))
    shop.on('shop.example', '/to-v6', redirect('http://[2001:2d8:1234::1]/admin'))
    for (const path of ['/to-ip', '/to-name', '/to-v6']) {
      expect(await refused(fetcher.get(`http://shop.example${path}`, 'text/html', PAGE_LIMITS)), path).toBe('ADDRESS')
    }
    // 처음 상점에만 세 번 닿았다.
    expect(shop.requests.map((r) => `${r.host} ${r.path}`)).toEqual(['shop.example /to-ip', 'shop.example /to-name', 'shop.example /to-v6'])
    expect(fetcher.dials.map((d) => d.address)).toEqual([PUBLIC_V4, PUBLIC_V4, PUBLIC_V4])
  })

  it('사상 IPv6로 적은 항목도 IPv4 주소와 그 주소로 풀리는 이름을 막는다', async () => {
    const dns = fakeDns({ 'wan.example': [WAN] })
    const fetcher = shopFetcher(shop, dns, { deny: parseDenyList(`::ffff:${WAN}`) })
    expect(await refused(fetcher.get(`http://${WAN}/`, 'text/html', PAGE_LIMITS))).toBe('ADDRESS')
    expect(await refused(fetcher.get('http://wan.example/', 'text/html', PAGE_LIMITS))).toBe('ADDRESS')
    expect(fetcher.dials).toEqual([])
    expect(shop.requests).toEqual([])
  })

  it('막지 않은 바깥 주소는 그대로 가져온다', async () => {
    const fetcher = shopFetcher(shop, fakeDns({ 'shop.example': [PUBLIC_V4] }), { deny })
    expect((await fetcher.get('http://shop.example/', 'text/html', PAGE_LIMITS)).status).toBe(200)
    // 목록이 없으면 WAN 주소도 바깥 주소로 통과한다(그래서 목록이 필요하다).
    const open = shopFetcher(shop, fakeDns({ 'wan.example': [WAN] }))
    expect((await open.get('http://wan.example/', 'text/html', PAGE_LIMITS)).status).toBe(200)
  })
})
