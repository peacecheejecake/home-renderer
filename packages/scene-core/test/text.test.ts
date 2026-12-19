import { describe, expect, it } from 'vitest'
import { cleanText, cutText } from '../src/index.ts'

const points = (s: string | undefined) => Array.from(s ?? '').map((c) => c.codePointAt(0)!.toString(16))
/** 짝 없는 써러게이트가 있는지 */
const loneSurrogate = (s: string) => /\p{Cs}/u.test(s)

describe('바깥 글 한 줄 정리(cleanText)', () => {
  it('제어 문자와 줄·문단 구분 문자는 공백 하나로 바꾼다', () => {
    expect(cleanText('a\u0000b\nc\td\u0085e\u2028f\u2029g', 100)).toBe('a b c d e f g')
    expect(cleanText('  앞뒤   공백  ', 100)).toBe('앞뒤 공백')
  })

  it('방향 문자와 폭 없는 문자를 지운다', () => {
    for (const ch of ['\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069', '\u200e', '\u200f', '\u061c',
      '\u200b', '\u200c', '\u2060', '\ufeff', '\ufff9', '\ufffb']) {
      expect(cleanText(`침${ch}실`, 100), points(ch).join()).toBe('침실')
    }
  })

  it('태그 문자, 한글 채움 문자, 소프트 하이픈, CGJ, 몽골 변이 선택자, 변이 선택자를 지운다', () => {
    const tags = String.fromCodePoint(0xe0001, 0xe0049, 0xe0067, 0xe006e, 0xe007f)
    expect(cleanText(`ok${tags}`, 100)).toBe('ok')
    for (const ch of ['\u3164', '\u115f', '\u1160', '\uffa0', '\u00ad', '\u034f', '\u180b', '\u180e', '\u17b4', '\ufe00', '\ufe0e',
      '\ufe0f', String.fromCodePoint(0xe0100), String.fromCodePoint(0xe01ef), String.fromCodePoint(0x1d173)]) {
      expect(cleanText(`a${ch}b`, 100), points(ch).join()).toBe('ab')
    }
  })

  it('숨은 글자만 있으면 undefined', () => {
    expect(cleanText('\u3164\u3164', 100)).toBeUndefined()
    expect(cleanText('\u115f\u1160 \uffa0', 100)).toBeUndefined()
    expect(cleanText('\u200b\u202e', 100)).toBeUndefined()
    expect(cleanText('   ', 100)).toBeUndefined()
    expect(cleanText(null, 100)).toBeUndefined()
    expect(cleanText({ toString: () => 'x' }, 100)).toBeUndefined()
    expect(cleanText(1200, 100)).toBe('1200')
  })

  it('짝 없는 써러게이트와 비문자를 지운다', () => {
    expect(cleanText('a\ud800b\udc00c', 100)).toBe('abc')
    expect(cleanText('a\uffffb\ufdd0c', 100)).toBe('abc')
  })

  it('정상 한글, 이모지, 결합 문자는 남긴다', () => {
    expect(cleanText('안방 드레스룸 2', 100)).toBe('안방 드레스룸 2')
    // 조합형(NFD) 한글은 NFC로 모아 둔다.
    expect(cleanText('\u1112\u1161\u11ab\u1100\u1173\u11af', 100)).toBe('한글')
    const emoji = ['😀', '❤️', '👨‍👩‍👧', '👩🏽‍💻', '🏳️‍🌈', '1️⃣', '🇰🇷', '👍🏻']
    for (const e of emoji) expect(cleanText(`소파 ${e}`, 100), points(e).join()).toBe(`소파 ${e}`)
    // 결합 문자: 베트남어 성조, 프랑스어 악센트(NFC로 합쳐지지 않는 조합 포함)
    expect(cleanText('Phở bò', 100)).toBe('Phở bò')
    expect(cleanText('q\u0301 a\u0323\u0302', 100)).toBe('q\u0301 \u1ead')
    expect(cleanText('नमस्ते', 100)).toBe('नमस्ते')
  })

  it('이모지에 숨긴 변이 선택자 줄은 지우고 이모지는 남긴다', () => {
    const hidden = Array.from({ length: 30 }, (_, i) => String.fromCodePoint(0xe0100 + i)).join('')
    expect(cleanText(`😀${hidden}`, 100)).toBe('😀')
    expect(cleanText('😀\ufe0f\ufe0f\ufe0f', 100)).toBe('😀\ufe0f')
    // 이모지 사이가 아닌 ZWJ는 지운다.
    expect(cleanText('a\u200db', 100)).toBe('ab')
    expect(cleanText('😀\u200db', 100)).toBe('😀b')
  })

  it('코드 포인트 기준으로 자르고 짝 없는 써러게이트를 남기지 않는다', () => {
    const r = cleanText('가'.repeat(49) + '😀😀', 50)!
    expect(Array.from(r)).toHaveLength(50)
    expect(r.endsWith('…')).toBe(true)
    expect(loneSurrogate(r)).toBe(false)
    for (let max = 1; max <= 12; max++) {
      const cut = cleanText('😀'.repeat(20), max)!
      expect(Array.from(cut).length).toBeLessThanOrEqual(max)
      expect(loneSurrogate(cut)).toBe(false)
    }
    expect(cleanText('가'.repeat(50), 50)).toBe('가'.repeat(50))
  })

  it('cutText는 넘칠 때만 자른다', () => {
    expect(cutText('abc', 3)).toBe('abc')
    expect(cutText('😀😀😀😀', 3)).toBe('😀😀…')
  })
})
