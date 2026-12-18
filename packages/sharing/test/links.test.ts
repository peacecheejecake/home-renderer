import { describe, expect, it } from 'vitest'
import {
  ACTIONS, DEFAULT_SHARE_OPTIONS, READ_LINK_ACTIONS, linkAllows, linkStatus, readShareFragment, shareUrl,
} from '../src/index.ts'

const TOKEN = 'A'.repeat(20) + '-_' + 'z'.repeat(21)

describe('읽기 링크의 동작 제한(SH-2, SH-6)', () => {
  it('기본값은 보기와 이력 보기만 된다. 이미지 주소, 메모, 쓰기는 안 된다', () => {
    const allowed = ACTIONS.filter((a) => linkAllows(DEFAULT_SHARE_OPTIONS, a))
    expect(allowed.sort()).toEqual(['view', 'viewHistory'])
    expect([...READ_LINK_ACTIONS].sort()).toEqual(['view', 'viewHistory'])
  })

  it('메모를 넣기로 고르면 메모 읽기만 더해진다', () => {
    const allowed = ACTIONS.filter((a) => linkAllows({ photos: true, underlay: true, memos: true }, a))
    expect(allowed.sort()).toEqual(['view', 'viewHistory', 'viewMemos'])
  })

  it('기본값은 모두 뺀다', () => {
    expect(DEFAULT_SHARE_OPTIONS).toEqual({ photos: false, underlay: false, memos: false })
    expect(Object.isFrozen(DEFAULT_SHARE_OPTIONS)).toBe(true)
  })
})

describe('공유 주소', () => {
  it('토큰은 조각(#)에 들어가고 다시 꺼낼 수 있다', () => {
    const url = shareUrl('https://home.example', TOKEN)
    expect(url).toBe(`https://home.example/#share=${TOKEN}`)
    // 경로와 쿼리에는 토큰이 없다(서버로 가는 부분)
    expect(url.slice(0, url.indexOf('#'))).toBe('https://home.example/')
    expect(readShareFragment(url.slice(url.indexOf('#')))).toBe(TOKEN)
    expect(readShareFragment(`#x=1&share=${TOKEN}`)).toBe(TOKEN)
  })

  it('형식이 다른 토큰은 받지 않는다', () => {
    expect(() => shareUrl('https://home.example', 'short')).toThrow()
    for (const hash of ['', '#', '#share=', `#share=${TOKEN}x`, `#share=${TOKEN.slice(1)}!`, `#other=${TOKEN}`, `#share=${TOKEN}=x`]) {
      expect(readShareFragment(hash), hash).toBeNull()
    }
  })

  it('상태는 폐기, 만료, 살아 있음 순으로 본다', () => {
    expect(linkStatus({ revokedAt: 5, expiresAt: null }, 10)).toBe('revoked')
    expect(linkStatus({ revokedAt: null, expiresAt: 10 }, 10)).toBe('expired')
    expect(linkStatus({ revokedAt: null, expiresAt: 11 }, 10)).toBe('active')
    expect(linkStatus({ revokedAt: null, expiresAt: null }, 10)).toBe('active')
  })
})
