import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformError } from '../src/index.ts'
import { createWebLinkOpener, createWebLoginOpener, isWebUrl } from '../src/web/navigation.ts'

afterEach(() => vi.unstubAllGlobals())

/** 끝나지 않는 약속인지: 다른 일이 다 돈 뒤에도 그대로인지 본다. */
async function pending(promise: Promise<unknown>) {
  let settled = false
  promise.then(() => { settled = true }, () => { settled = true })
  await new Promise((resolve) => setTimeout(resolve, 10))
  return !settled
}

const REFUSED = ['javascript:alert(1)', ' JavaScript:alert(1)', '\tjava\nscript:alert(1)', 'data:text/html,<p>x', 'file:///etc/passwd', 'capacitor://localhost/', 'blob:https://a.example/1', 'http://[::1', '', '  ']

describe('주소 검사', () => {
  it('http·https 주소와 상대 주소만 받는다', () => {
    for (const url of ['https://shop.example/a?b=1#c', 'http://127.0.0.1:5331/x', '/auth/login?returnTo=%2F%23%2Fjoin', '?a=1', '//other.example/path']) expect(isWebUrl(url), url).toBe(true)
    for (const url of REFUSED) expect(isWebUrl(url), url).toBe(false)
  })
})

describe('웹 로그인 열기', () => {
  it('이 창을 로그인 주소로 옮기고, 페이지를 떠나므로 끝나지 않는다', async () => {
    const assign = vi.fn()
    const result = createWebLoginOpener(assign).openLogin('/auth/login?returnTo=%2F')
    expect(assign).toHaveBeenCalledExactlyOnceWith('/auth/login?returnTo=%2F')
    expect(await pending(result)).toBe(true)
  })

  it('http·https가 아닌 주소는 옮기지 않고 LINK_REFUSED로 실패한다', async () => {
    const assign = vi.fn()
    for (const url of REFUSED) {
      const error = await createWebLoginOpener(assign).openLogin(url).catch((e: unknown) => e)
      expect(error, url).toBeInstanceOf(PlatformError)
      expect((error as PlatformError).code).toBe('LINK_REFUSED')
    }
    expect(assign).not.toHaveBeenCalled()
  })

  it('옮기지 못하면 그 오류로 실패한다', async () => {
    const failure = new DOMException('막힘', 'SecurityError')
    const result = createWebLoginOpener(() => { throw failure }).openLogin('/auth/login')
    await expect(result).rejects.toBe(failure)
  })

  it('기본 구현은 location.assign을 부른다', () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { assign })
    void createWebLoginOpener().openLogin('https://login.example/start')
    expect(assign).toHaveBeenCalledExactlyOnceWith('https://login.example/start')
  })
})

describe('웹 링크 열기', () => {
  it('새 탭에서 이 페이지를 알리지 않고 연다', () => {
    const open = vi.fn()
    expect(createWebLinkOpener(open).openExternal('https://shop.example/item/1')).toBe(true)
    expect(open).toHaveBeenCalledExactlyOnceWith('https://shop.example/item/1', '_blank', 'noopener,noreferrer')
  })

  it('http·https가 아닌 주소는 열지 않고 false다', () => {
    const open = vi.fn()
    for (const url of REFUSED) expect(createWebLinkOpener(open).openExternal(url), url).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  it('기본 구현은 window.open을 부른다', () => {
    const open = vi.fn(() => null)
    vi.stubGlobal('window', { open })
    expect(createWebLinkOpener().openExternal('http://shop.example/')).toBe(true)
    expect(open).toHaveBeenCalledExactlyOnceWith('http://shop.example/', '_blank', 'noopener,noreferrer')
  })
})
