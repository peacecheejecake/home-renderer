import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformError } from '../src/index.ts'
import { createNativeLoginOpener } from '../src/native/auth.ts'
import type { ListenerHandle, NativeDeps } from '../src/native/deps.ts'
import { createNativeLifecycle } from '../src/native/lifecycle.ts'
import { createNativeLinkOpener, SHARE_CANCELED } from '../src/native/links.ts'
import { CHUNK_BYTES, createNativeFileSaver, SHARE_DIR } from '../src/native/saver.ts'
import { createNativeSecretStore } from '../src/native/secrets.ts'

afterEach(() => vi.useRealTimers())

const REDIRECT = 'homerenderer://auth/callback'
const LOGIN = 'https://home.example/auth/app/start?challenge=c&state=s&redirect=x'

/** 플러그인 가짜. 등록한 듣는 함수를 이름별로 모아 시험이 부를 수 있게 한다. */
function fakeDeps(platform: 'ios' | 'android' = 'android') {
  const listeners = new Map<string, Set<(event: never) => void>>()
  const removed: string[] = []
  const on = (name: string, f: (event: never) => void): Promise<ListenerHandle> => {
    if (!listeners.has(name)) listeners.set(name, new Set())
    listeners.get(name)!.add(f)
    return Promise.resolve({ remove: async () => { listeners.get(name)!.delete(f); removed.push(name) } })
  }
  const emit = (name: string, event?: unknown) => { for (const f of [...listeners.get(name) ?? []]) f(event as never) }
  const files = new Map<string, string>()
  const deps = {
    platform,
    app: { getLaunchUrl: vi.fn(async () => undefined as { url: string } | undefined), addListener: vi.fn(on) },
    browser: { open: vi.fn(async (_: { url: string }) => {}), addListener: vi.fn(on) },
    share: { share: vi.fn(async (_: unknown) => ({})) },
    filesystem: {
      writeFile: vi.fn(async ({ path, data }: { path: string; data: string }) => { files.set(path, data); return {} }),
      appendFile: vi.fn(async ({ path, data }: { path: string; data: string }) => { files.set(path, files.get(path)! + data) }),
      rmdir: vi.fn(async ({ path }: { path: string }) => { for (const k of [...files.keys()]) if (k.startsWith(`${path}/`)) files.delete(k) }),
      getUri: vi.fn(async ({ path }: { path: string }) => ({ uri: `file:///cache/${path}` })),
    },
    secureStore: { get: vi.fn(async (_: { key: string }) => ({ value: null as string | null })), set: vi.fn(async (_: unknown) => {}), delete: vi.fn(async (_: unknown) => {}) },
    loginSession: { open: vi.fn(async (_: { url: string; redirect: string }) => ({ url: null as string | null })) },
  } satisfies NativeDeps
  return { deps, emit, files, removed, listeners }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('네이티브 로그인 창', () => {
  it('iOS는 로그인 창(ASWebAuthenticationSession)에 돌아올 주소를 함께 주고, 돌아온 주소로 끝난다', async () => {
    const { deps } = fakeDeps('ios')
    deps.loginSession.open.mockResolvedValue({ url: `${REDIRECT}?code=a&state=s` })
    const result = await createNativeLoginOpener(deps, REDIRECT).openLogin(LOGIN)
    expect(deps.loginSession.open).toHaveBeenCalledExactlyOnceWith({ url: LOGIN, redirect: REDIRECT })
    expect(result).toEqual({ url: `${REDIRECT}?code=a&state=s` })
  })

  it('iOS에서 창을 닫거나 다른 주소가 오면 null이다', async () => {
    const { deps } = fakeDeps('ios')
    const opener = createNativeLoginOpener(deps, REDIRECT)
    expect(await opener.openLogin(LOGIN)).toBeNull()
    deps.loginSession.open.mockResolvedValue({ url: 'homerenderer://other?code=a&state=s' })
    expect(await opener.openLogin(LOGIN)).toBeNull()
  })

  it('Android는 Custom Tab으로 열고, 돌아올 주소가 앱을 열면 그 주소로 끝난다. 다른 주소는 무시한다', async () => {
    const { deps, emit } = fakeDeps('android')
    const result = createNativeLoginOpener(deps, REDIRECT).openLogin(LOGIN)
    await settle()
    expect(deps.browser.open).toHaveBeenCalledExactlyOnceWith({ url: LOGIN })
    emit('appUrlOpen', { url: 'https://home.example/#/share' })
    emit('appUrlOpen', { url: `${REDIRECT}x?code=a&state=s` })
    emit('appUrlOpen', { url: `${REDIRECT}?code=a&state=s` })
    expect(await result).toEqual({ url: `${REDIRECT}?code=a&state=s` })
  })

  it('Android에서 창을 닫으면 잠깐 기다린 뒤 null이고, 그사이 돌아온 주소가 오면 그것으로 끝난다', async () => {
    vi.useFakeTimers()
    const { deps, emit } = fakeDeps('android')
    const opener = createNativeLoginOpener(deps, REDIRECT, 1000)
    const closed = opener.openLogin(LOGIN)
    emit('browserFinished')
    await vi.advanceTimersByTimeAsync(999)
    let done = false
    void closed.then(() => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await closed).toBeNull()

    const late = opener.openLogin(LOGIN)
    emit('browserFinished')
    await vi.advanceTimersByTimeAsync(500)
    emit('appUrlOpen', { url: `${REDIRECT}?code=b&state=s` })
    expect(await late).toEqual({ url: `${REDIRECT}?code=b&state=s` })
    // 앞 시도의 늦은 타이머가 뒤 시도를 끝내지 않는다.
    const next = opener.openLogin(LOGIN)
    await vi.advanceTimersByTimeAsync(2000)
    emit('appUrlOpen', { url: `${REDIRECT}?code=c&state=s` })
    expect(await next).toEqual({ url: `${REDIRECT}?code=c&state=s` })
  })

  it('새로 열면 앞서 기다리던 시도는 null로 끝난다', async () => {
    const { deps, emit } = fakeDeps('android')
    const opener = createNativeLoginOpener(deps, REDIRECT)
    const first = opener.openLogin(LOGIN)
    const second = opener.openLogin(LOGIN)
    expect(await first).toBeNull()
    emit('appUrlOpen', { url: `${REDIRECT}?code=a&state=s` })
    expect(await second).toEqual({ url: `${REDIRECT}?code=a&state=s` })
  })

  it('브라우저를 열지 못하면 실패하고 다음 응답을 기다리지 않는다', async () => {
    const { deps } = fakeDeps('android')
    deps.browser.open.mockRejectedValueOnce(new Error('no browser'))
    await expect(createNativeLoginOpener(deps, REDIRECT).openLogin(LOGIN)).rejects.toThrow('no browser')
  })

  it('http·https 절대 주소가 아니거나 돌아올 주소가 없으면 열지 않는다', async () => {
    for (const platform of ['ios', 'android'] as const) {
      const { deps } = fakeDeps(platform)
      for (const url of ['/auth/app/start', 'javascript:alert(1)', 'homerenderer://x', 'capacitor://localhost/x']) {
        await expect(createNativeLoginOpener(deps, REDIRECT).openLogin(url)).rejects.toMatchObject({ code: 'LINK_REFUSED' })
      }
      await expect(createNativeLoginOpener(deps, null).openLogin(LOGIN)).rejects.toBeInstanceOf(PlatformError)
      expect(deps.browser.open).not.toHaveBeenCalled()
      expect(deps.loginSession.open).not.toHaveBeenCalled()
    }
  })

  it('앱을 연 주소를 알려 준다', async () => {
    const { deps } = fakeDeps('android')
    const opener = createNativeLoginOpener(deps, REDIRECT)
    expect(await opener.launchUrl()).toBeNull()
    deps.app.getLaunchUrl.mockResolvedValue({ url: `${REDIRECT}?code=a&state=s` })
    expect(await opener.launchUrl()).toBe(`${REDIRECT}?code=a&state=s`)
  })
})

describe('네이티브 링크와 공유', () => {
  it('바깥 링크는 http·https 절대 주소만 앱 안 브라우저 창으로 연다', () => {
    const { deps } = fakeDeps()
    const links = createNativeLinkOpener(deps)
    expect(links.openExternal('https://shop.example/a')).toBe(true)
    for (const url of ['javascript:alert(1)', '/x', 'file:///etc/passwd', '']) expect(links.openExternal(url), url).toBe(false)
    expect(deps.browser.open).toHaveBeenCalledExactlyOnceWith({ url: 'https://shop.example/a' })
  })

  it('주소를 OS 공유 창으로 보내고, 닫으면 cancelled, 다른 실패는 SHARE_FAILED다', async () => {
    const { deps } = fakeDeps()
    const links = createNativeLinkOpener(deps)
    expect(links.canShareLink()).toBe(true)
    expect(await links.shareLink({ url: 'https://home.example/#share=t', title: '집' })).toBe('shared')
    expect(deps.share.share).toHaveBeenLastCalledWith({ url: 'https://home.example/#share=t', title: '집', dialogTitle: '집' })
    deps.share.share.mockRejectedValueOnce(new Error(SHARE_CANCELED))
    expect(await links.shareLink({ url: 'https://home.example/' })).toBe('cancelled')
    deps.share.share.mockRejectedValueOnce({ message: SHARE_CANCELED })
    expect(await links.shareLink({ url: 'https://home.example/' })).toBe('cancelled')
    deps.share.share.mockRejectedValueOnce(new Error('boom'))
    await expect(links.shareLink({ url: 'https://home.example/' })).rejects.toMatchObject({ code: 'SHARE_FAILED' })
    await expect(links.shareLink({ url: 'capacitor://localhost/#share=t' })).rejects.toMatchObject({ code: 'LINK_REFUSED' })
  })
})

describe('네이티브 파일 저장', () => {
  it('파일을 캐시에 조각으로 써서 원래 바이트 그대로 공유 창에 넘긴다', async () => {
    const { deps, files } = fakeDeps()
    const bytes = new Uint8Array(CHUNK_BYTES * 2 + 5).map((_, i) => (i * 7) % 256)
    const saver = createNativeFileSaver(deps)
    expect(await saver.share({ data: new Blob([bytes]), name: '우리 집-2026.hrbackup', title: '백업' })).toBe('shared')
    expect(deps.filesystem.writeFile).toHaveBeenCalledTimes(1)
    expect(deps.filesystem.appendFile).toHaveBeenCalledTimes(2)
    const [path, data] = [...files.entries()][0]!
    expect(path).toMatch(new RegExp(`^${SHARE_DIR}/\\d+/우리 집-2026\\.hrbackup$`))
    expect(Uint8Array.from(atob(data), (c) => c.charCodeAt(0))).toEqual(bytes)
    expect(deps.share.share).toHaveBeenCalledExactlyOnceWith({ files: [`file:///cache/${path}`], title: '백업', dialogTitle: '백업' })
  })

  it('빈 파일도 만들어 넘기고, 앞서 공유한 파일은 지운다', async () => {
    const { deps, files } = fakeDeps()
    const saver = createNativeFileSaver(deps)
    await saver.share({ data: new Blob([]), name: 'a.json' })
    await new Promise((resolve) => setTimeout(resolve, 2))
    await saver.share({ data: new Blob(['{}']), name: 'b.json' })
    expect([...files.keys()]).toHaveLength(1)
    expect([...files.keys()][0]).toMatch(/b\.json$/)
    expect(deps.filesystem.rmdir).toHaveBeenCalledWith({ path: SHARE_DIR, directory: 'CACHE', recursive: true })
  })

  it('공유 창을 닫으면 cancelled, 파일을 못 쓰면 STORAGE_FAILED, 공유가 실패하면 SHARE_FAILED다', async () => {
    const { deps } = fakeDeps()
    const saver = createNativeFileSaver(deps)
    deps.share.share.mockRejectedValueOnce(new Error(SHARE_CANCELED))
    expect(await saver.share({ data: new Blob(['x']), name: 'x.txt' })).toBe('cancelled')
    deps.filesystem.writeFile.mockRejectedValueOnce(new Error('disk'))
    await expect(saver.share({ data: new Blob(['x']), name: 'x.txt' })).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
    deps.share.share.mockRejectedValueOnce(new Error('boom'))
    await expect(saver.share({ data: new Blob(['x']), name: 'x.txt' })).rejects.toMatchObject({ code: 'SHARE_FAILED' })
  })

  it('내려받기도 공유 창으로 보낸다(웹뷰는 내려받기 파일을 남기지 않는다)', async () => {
    const { deps } = fakeDeps()
    const saver = createNativeFileSaver(deps)
    expect(saver.canShare({ data: new Blob(['x']), name: 'x.txt' })).toBe(true)
    saver.download({ data: new Blob(['x']), name: 'x.txt' })
    await vi.waitFor(() => expect(deps.share.share).toHaveBeenCalledTimes(1))
  })
})

describe('네이티브 생명주기와 비밀값', () => {
  it('pause·resume을 멈춤·다시 시작으로 알리고, 그만 들으면 지운다', async () => {
    const { deps, emit, removed } = fakeDeps()
    const life = createNativeLifecycle(deps)
    const paused = vi.fn()
    const resumed = vi.fn()
    const stopPause = life.onPause(paused)
    const stopResume = life.onResume(resumed)
    emit('pause')
    emit('resume')
    expect(paused).toHaveBeenCalledTimes(1)
    expect(resumed).toHaveBeenCalledExactlyOnceWith({ restored: false })
    stopPause()
    stopResume()
    await settle()
    expect(removed.sort()).toEqual(['pause', 'resume'])
    emit('pause')
    emit('resume')
    expect(paused).toHaveBeenCalledTimes(1)
    expect(resumed).toHaveBeenCalledTimes(1)
  })

  it('비밀값은 안전한 저장소 플러그인에 두고, 실패는 STORAGE_FAILED다', async () => {
    const { deps } = fakeDeps()
    const store = createNativeSecretStore(deps.secureStore)
    deps.secureStore.get.mockResolvedValueOnce({ value: 'tok' })
    expect(await store.get('app-session')).toBe('tok')
    expect(await store.get('app-session')).toBeNull()
    await store.set('app-session', 'v')
    await store.delete('app-session')
    expect(deps.secureStore.set).toHaveBeenCalledWith({ key: 'app-session', value: 'v' })
    expect(deps.secureStore.delete).toHaveBeenCalledWith({ key: 'app-session' })
    deps.secureStore.set.mockRejectedValueOnce(new Error('keychain'))
    await expect(store.set('a', 'b')).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
  })
})
