import type { LibrarySuggestionDraft } from '@home-renderer/furniture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiApi, AiJobView } from '../src/state/ai/api.ts'
import { AI_FEATURE_VIEWS } from '../src/state/ai/features.ts'
import { AiJobs } from '../src/state/ai/jobs.ts'
import {
  PAGE_FEATURE, failureText, importErrorText, linkAvailability, linkAvailabilityText, linkUrl, mergeDrafts, readPage, waitText,
} from '../src/state/ai/product-link.ts'
import { OfflineError, ServerError } from '../src/state/server/api.ts'

/** 링크로 채우기(M4-12b)의 앱 쪽 계산 */

describe('주소 정리', () => {
  it('앞에 http(s)가 없으면 https로 보고, 붙여 넣은 글 속 주소만 꺼낸다', () => {
    expect(linkUrl('  shop.example/desk?id=1 ')).toBe('https://shop.example/desk?id=1')
    expect(linkUrl('원목 책상 최저가! https://shop.example/a?b=1 지금 구매')).toBe('https://shop.example/a?b=1')
    expect(linkUrl('http://shop.example')).toBe('http://shop.example/')
  })

  it('http(s)가 아니거나, 이름에 점이 없거나, 비었거나, 너무 길면 null', () => {
    for (const bad of ['', '   ', 'ftp://shop.example/x', 'javascript:alert(1)', 'localhost', 'https://intranet/x', `https://a.example/${'x'.repeat(2000)}`]) {
      expect(linkUrl(bad), bad).toBeNull()
    }
  })
})

describe('쓸 수 있는지와 까닭', () => {
  const signedIn = { status: 'signedIn' as const, user: { id: 'u', name: null, email: null } as never }
  it('서버 없음, 로그인, 꺼짐 순으로 본다', () => {
    expect(linkAvailability(false, signedIn, true)).toEqual({ state: 'noServer' })
    expect(linkAvailability(true, { status: 'checking' }, null)).toEqual({ state: 'checking' })
    expect(linkAvailability(true, { status: 'offline' }, null)).toEqual({ state: 'offline' })
    expect(linkAvailability(true, { status: 'signedOut' }, null)).toEqual({ state: 'signedOut' })
    expect(linkAvailability(true, signedIn, null)).toEqual({ state: 'checking' })
    expect(linkAvailability(true, signedIn, 'error')).toEqual({ state: 'offline' })
    expect(linkAvailability(true, signedIn, false)).toEqual({ state: 'disabled' })
    expect(linkAvailability(true, signedIn, true)).toEqual({ state: 'ok' })
  })

  it('ok가 아니면 까닭을 보인다', () => {
    expect(linkAvailabilityText({ state: 'ok' })).toBeNull()
    expect(linkAvailabilityText({ state: 'noServer' })).toContain('서버에 이어지지 않은 이 기기')
    expect(linkAvailabilityText({ state: 'disabled' })).toContain('켜지 않았습니다')
    expect(linkAvailabilityText({ state: 'signedOut' })).toContain('로그인')
  })
})

describe('안내 문장', () => {
  it('가져올 수 없음: 까닭과 스크린샷·다시 시도 안내', () => {
    expect(failureText({ ok: false, reason: 'ROBOTS', hint: 'SCREENSHOT' })).toMatchObject({ screenshot: true, retry: false, text: expect.stringContaining('robots.txt') })
    expect(failureText({ ok: false, reason: 'BLOCKED', hint: 'SCREENSHOT' }).text).toContain('피해 가져오지는 않습니다')
    expect(failureText({ ok: false, reason: 'RATE', hint: 'RETRY' })).toMatchObject({ screenshot: false, retry: true })
  })

  it('요청 오류: 꺼짐, 주소, 사람·도메인 제한, 동시 수, 끊김', () => {
    expect(importErrorText(new ServerError(503, 'IMPORT_DISABLED'))).toContain('켜지 않았습니다')
    expect(importErrorText(new ServerError(400, 'INVALID_URL', { reason: 'ADDRESS' }))).toContain('내부망')
    expect(importErrorText(new ServerError(400, 'INVALID_URL', { reason: 'PORT' }))).toContain('포트')
    expect(importErrorText(new ServerError(400, 'INVALID_URL', { reason: 'BAD_URL' }))).toBe('주소 형식이 맞지 않습니다.')
    expect(importErrorText(new ServerError(429, 'RATE', { scope: 'user', retryAfterMs: 125_000 }))).toBe('한 시간에 가져올 수 있는 횟수를 모두 썼습니다. 3분 뒤 다시 할 수 있습니다.')
    expect(importErrorText(new ServerError(429, 'RATE', { scope: 'domain', retryAfterMs: 4_200 }))).toContain('5초 뒤')
    expect(importErrorText(new ServerError(429, 'BUSY'))).toContain('이미 가져오는 중')
    expect(importErrorText(new ServerError(401, 'SIGNED_OUT'))).toContain('로그인')
    expect(importErrorText(new OfflineError('x'))).toContain('닿지 못했습니다')
  })

  it('남은 시간 글은 잘못된 값이면 1분으로 본다', () => {
    expect(waitText(500)).toBe('1초')
    expect(waitText(60_000)).toBe('1분')
    expect(waitText(undefined)).toBe('1분')
    expect(waitText(-5)).toBe('1분')
  })
})

describe('제안 합치기와 결과 읽기', () => {
  it('글 정리 결과가 같은 필드의 메타데이터 제안을 대신한다', () => {
    const base: LibrarySuggestionDraft[] = [
      { field: 'name', value: '페이지 제목', source: 'document', confidence: 0.3 },
      { field: 'link', value: 'https://shop.example/a', source: 'document', confidence: 1 },
    ]
    const merged = mergeDrafts(base, [{ field: 'name', value: '정리한 이름', source: 'ai', confidence: 0.8 }])
    expect(merged.map((d) => [d.field, d.value])).toEqual([['link', 'https://shop.example/a'], ['name', '정리한 이름']])
  })

  it('형식이 맞지 않는 결과는 화면 문장으로 던진다', () => {
    expect(() => readPage({ version: 1, response: { product: 'x' } })).toThrow('글 정리 결과의 형식이 맞지 않습니다')
    expect(readPage({ version: 1, response: { product: null } })).toEqual({ product: null })
  })

  it('작업 목록은 결과를 양식에서 본다고 알린다', () => {
    const view = AI_FEATURE_VIEWS[PAGE_FEATURE]!
    expect(view).toMatchObject({ title: '상품 페이지 글 정리', sends: '상품 페이지 글' })
    expect(view.elsewhere).toContain('링크로 채우기')
  })
})

describe('작업 기록', () => {
  const store = new Map<string, string>()
  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size },
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('forgetOptions인 요청은 옵션(페이지 글)을 이 브라우저 기록에 남기지 않는다', async () => {
    const job: AiJobView = {
      id: 'j1', feature: 'PAGE', state: 'queued', source: 'upload', spaceId: null, createdAt: 1, startedAt: null, finishedAt: null,
      reused: false, maxUsd: 0.01, costUsd: 0, uncertainCost: false,
    }
    const api = { create: async () => job, jobs: async () => [job] } as unknown as AiApi
    const jobs = new AiJobs(api, () => 'u1')
    const text = '시험 수납장 페이지 글 비밀'
    await jobs.start({ feature: 'PAGE', home: { kind: 'local', homeId: 'h' }, images: [], options: { text }, upload: true, forgetOptions: true },
      { feature: 'PAGE', source: { kind: 'upload', inputs: [] }, options: { text } })
    expect([...store.values()].join('')).not.toContain('비밀')
    expect(jobs.requestOf('j1')).toMatchObject({ feature: 'PAGE', images: [] })
    expect(jobs.requestOf('j1')!.options).toBeUndefined()
    jobs.dispose?.()
  })
})
