import { describe, expect, it } from 'vitest'
import { parseRobots } from '../../src/fetch/robots.ts'
import { loadProductImportConfig } from '../../src/fetch/config.ts'

/** robots.txt 해석(RFC 9309) */
describe('robots.txt 해석', () => {
  const allows = (text: string, path: string, name = 'home-renderer') => parseRobots(text, name).allows(path)

  it('규칙이 없거나 빈 Disallow면 모두 허용', () => {
    expect(allows('', '/a')).toBe(true)
    expect(allows('User-agent: *\nDisallow:\n', '/a')).toBe(true)
  })

  it('가장 길게 맞는 규칙이 이기고, 같으면 Allow', () => {
    const text = 'User-agent: *\nDisallow: /shop\nAllow: /shop/items\nDisallow: /shop/items/secret\n'
    expect(allows(text, '/shop/cart')).toBe(false)
    expect(allows(text, '/shop/items/1')).toBe(true)
    expect(allows(text, '/shop/items/secret/1')).toBe(false)
    expect(allows('User-agent: *\nDisallow: /a\nAllow: /a\n', '/a')).toBe(true)
  })

  it('*와 $', () => {
    const text = 'User-agent: *\nDisallow: /*.php$\nDisallow: /*?sort=\nDisallow: /p*/x\n'
    expect(allows(text, '/index.php')).toBe(false)
    expect(allows(text, '/index.php?a=1')).toBe(true)
    expect(allows(text, '/list?sort=price')).toBe(false)
    expect(allows(text, '/list?page=2')).toBe(true)
    expect(allows(text, '/pa/b/x')).toBe(false)
    expect(allows('User-agent: *\nDisallow: /$\n', '/')).toBe(false)
    expect(allows('User-agent: *\nDisallow: /$\n', '/a')).toBe(true)
  })

  it('우리 이름의 묶음이 있으면 * 묶음을 보지 않는다. 대소문자는 가리지 않고 같은 이름 묶음은 합친다', () => {
    const text = 'User-agent: *\nDisallow: /\n\nUser-agent: Home-Renderer\nDisallow: /private\n\nuser-agent: home-renderer\nDisallow: /cart\n'
    expect(allows(text, '/item')).toBe(true)
    expect(allows(text, '/private/1')).toBe(false)
    expect(allows(text, '/cart')).toBe(false)
    expect(allows(text, '/item', 'other-bot')).toBe(false)
  })

  it('여러 user-agent 줄이 한 묶음이고, 주석과 다른 줄은 무시한다', () => {
    const text = '# 주석\nUser-agent: googlebot\nUser-agent: *\nCrawl-delay: 5\nDisallow: /x # 막음\nSitemap: https://a/s.xml\n'
    expect(allows(text, '/x/1')).toBe(false)
    expect(allows(text, '/y')).toBe(true)
  })

  it('퍼센트 인코딩의 대소문자를 맞춘다', () => {
    expect(allows('User-agent: *\nDisallow: /%e3%81%82\n', '/%E3%81%82')).toBe(false)
  })

  it('ASCII가 아닌 규칙은 퍼센트 인코딩해 URL 경로와 비교한다(RFC 9309 2.2.2)', () => {
    const text = 'User-agent: *\nDisallow: /상품\nAllow: /상품/공개\n'
    expect(allows(text, new URL('https://x.example/상품/1').pathname)).toBe(false)
    expect(allows(text, new URL('https://x.example/상품/공개/1').pathname)).toBe(true)
    expect(allows(text, '/%ec%83%81%ed%92%88/1')).toBe(false)
    expect(allows(text, '/다른/1')).toBe(true)
    expect(allows('User-agent: *\nDisallow: /%EC%83%81%ED%92%88\n', new URL('https://x.example/상품').pathname)).toBe(false)
  })

  it('robots.txt 자체는 언제나 받는다', () => {
    expect(allows('User-agent: *\nDisallow: /\n', '/robots.txt')).toBe(true)
  })
})

describe('설정', () => {
  it('기본은 꺼짐이고 on일 때만 켠다', () => {
    expect(loadProductImportConfig({}).enabled).toBe(false)
    expect(loadProductImportConfig({ HOME_RENDERER_PRODUCT_IMPORT: 'off' }).enabled).toBe(false)
    expect(loadProductImportConfig({ HOME_RENDERER_PRODUCT_IMPORT: ' ON ' }).enabled).toBe(true)
    expect(() => loadProductImportConfig({ HOME_RENDERER_PRODUCT_IMPORT: '1' })).toThrow(/on 또는 off/)
  })
})
