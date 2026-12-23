import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServerApi } from '../src/state/server/api.ts'
import { ServerImages } from '../src/state/server/server-images.ts'

/**
 * 웹뷰 앱(M5-14)의 서버 이미지: 앱 출처의 <img>는 토큰을 붙일 수 없어 토큰을 붙인 fetch로 받아 blob 주소로 보인다.
 * 웹은 같은 출처의 서버 주소를 그대로 쓴다.
 */
afterEach(() => vi.unstubAllGlobals())

const IMAGE = '/api/spaces/s/images/abc'

function stubObjectUrls() {
  let n = 0
  const made: Blob[] = []
  vi.stubGlobal('URL', Object.assign(Object.create(URL), URL, {
    createObjectURL: (blob: Blob) => { made.push(blob); return `blob:test/${++n}` },
  }))
  return made
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 2))
  expect(check()).toBe(true)
}

describe('ServerApi.imageSrc', () => {
  it('웹은 서버 주소를 그대로 준다', async () => {
    const fetch = vi.fn()
    expect(await new ServerApi({ fetch }).imageSrc(`${IMAGE}?sig=1`)).toBe(`${IMAGE}?sig=1`)
    expect(await new ServerApi({ baseUrl: 'https://h.example', fetch }).imageSrc(IMAGE)).toBe(`https://h.example${IMAGE}`)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('앱은 받은 내용의 blob 주소를 주고, 서명만 다른 같은 이미지는 다시 받지 않는다', async () => {
    const made = stubObjectUrls()
    const fetch = vi.fn(async (_url: string | URL | Request) => new Response(new Blob(['jpeg'], { type: 'image/jpeg' })))
    const api = new ServerApi({ baseUrl: 'https://h.example', fetch, objectUrls: true })
    const [a, b] = await Promise.all([api.imageSrc(`${IMAGE}?sig=1`), api.imageSrc(`${IMAGE}?sig=2`)])
    expect(a).toBe('blob:test/1')
    expect(b).toBe(a)
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`https://h.example${IMAGE}?sig=1`, { credentials: 'same-origin' })
    expect(await made[0]!.text()).toBe('jpeg')
    expect(await api.imageSrc('/api/spaces/s/images/def?sig=1')).toBe('blob:test/2')
  })

  it('받지 못한 것은 기억하지 않고 다음에 다시 받는다. 4xx는 ServerError, 끊김은 OfflineError다', async () => {
    stubObjectUrls()
    const fetch = vi.fn<(url: string | URL | Request) => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError('net'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(new Blob(['x'])))
    const api = new ServerApi({ fetch, objectUrls: true })
    await expect(api.imageSrc(IMAGE)).rejects.toMatchObject({ name: 'OfflineError' })
    await expect(api.imageSrc(IMAGE)).rejects.toMatchObject({ status: 404 })
    expect(await api.imageSrc(IMAGE)).toBe('blob:test/1')
  })
})

describe('앱의 서버 집 이미지(ServerImages)', () => {
  /** 주소 묻기(/urls)는 JSON으로, 이미지 받기는 바이트로 답하는 가짜 서버 */
  function server(image: () => Response | Promise<Response>) {
    return vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/images/urls')) {
        return Response.json({ images: { a: { status: 'ok', url: `${IMAGE}?sig=1` }, gone: { status: 'deleted' }, missing: { status: 'missing' } } })
      }
      return image()
    })
  }

  it('blob 주소를 주고, 지워진 사진과 없는 사진은 null이다', async () => {
    stubObjectUrls()
    const images = new ServerImages(new ServerApi({ fetch: server(() => new Response(new Blob(['x']))), objectUrls: true }), 's')
    for (const id of ['a', 'gone', 'missing']) images.get(id)
    await until(() => images.get('a') !== undefined)
    expect(images.get('a')).toBe('blob:test/1')
    expect(images.get('gone')).toBeNull()
    expect(images.deleted('gone')).toBe(true)
    expect(images.get('missing')).toBeNull()
  })

  it('서버가 이미지를 주지 않으면(403 등) 없는 사진으로 보인다', async () => {
    stubObjectUrls()
    const images = new ServerImages(new ServerApi({ fetch: server(() => new Response(null, { status: 403 })), objectUrls: true }), 's')
    images.get('a')
    await until(() => images.get('a') !== undefined)
    expect(images.get('a')).toBeNull()
  })

  it('이미지를 받다 끊기면 읽는 중으로 두고 잠시 뒤 다시 묻는다', async () => {
    stubObjectUrls()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      let fail = true
      const fetch = server(() => {
        if (fail) throw new TypeError('net')
        return new Response(new Blob(['x']))
      })
      const images = new ServerImages(new ServerApi({ fetch, objectUrls: true }), 's')
      expect(images.get('a')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(0)
      expect(images.get('a')).toBeUndefined()
      fail = false
      await vi.advanceTimersByTimeAsync(5_000)
      expect(images.get('a')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(0)
      await vi.waitFor(() => expect(images.get('a')).toBe('blob:test/1'))
    } finally {
      vi.useRealTimers()
    }
  })
})
