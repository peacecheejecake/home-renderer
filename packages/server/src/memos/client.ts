import { MemoError, parseMemo, sameMemo, type Memo, type MemoStore } from '@home-renderer/memo/core'

/**
 * 서버 메모의 앱 쪽 구현(memo MemoStore). 브라우저와 Node에서 모두 돈다(fetch와 WebSocket만 쓴다).
 * 앱 화면 연결은 M3-15가 한다. 브라우저에서는 같은 출처로 부르므로 쿠키와 Origin이 저절로 붙는다.
 *
 * - 저장소 하나는 서버 집(공간) 하나에 묶인다. 모든 요청에 그 집을 붙이고, 다른 집의 메모는 읽거나 바꾸지 않는다
 *   (만들기·가져오기는 INVALID, 목록은 빈 목록). 메모의 열쇠는 (집, id)라 두 집에 같은 id가 있을 수 있기 때문이다.
 *   여러 집을 보는 화면은 집마다 저장소를 따로 만든다. 볼 수 있는 집 목록은 GET /api/memos/spaces가 준다.
 * - 작성자와 작성 당시 커밋은 서버가 정한다. 보낸 author, origin.commitId는 쓰지 않는다.
 * - 작성 당시 브랜치와 위치를 계산한 브랜치는 branch()로 알린다(없으면 create의 origin.branchId, 그것도 없으면 main).
 *   서버는 그 집에 있는 브랜치만 기록한다.
 * - 네트워크가 끊기면 retryFor 동안 같은 요청을 다시 보낸다. 모든 요청이 다시 보내도 한 번만 반영되도록 되어 있다
 *   (만들기는 클라이언트가 정한 id로, 고치기는 기대 본문으로). 그래도 실패하면 STORAGE로 알리고, 화면은 쓰던 글과 id를 지켜
 *   다시 보낸다(MemoComposer). 그래서 끊긴 동안 쓴 메모도 다시 연결되면 한 번만 저장된다.
 * - subscribe는 이 집의 알림 연결(/api/spaces/:spaceId/memos/live)을 연다. 연결될 때마다 빈 ids로 알려
 *   끊긴 사이의 변경을 다시 읽게 한다. 권한이 없어져 닫히면 빈 ids로 한 번 알리고 다시 연결하지 않는다.
 */
export interface HttpMemoOptions {
  /** 이 저장소가 다루는 서버 집(공간) id */
  spaceId: string
  /** 서버 주소. 같은 출처면 ''(기본) */
  baseUrl?: string
  /** 시험에서 쿠키와 Origin을 붙일 때 바꾼다. */
  fetch?: typeof fetch
  /** 알림 연결을 만든다. 기본은 전역 WebSocket. 시험에서 쿠키와 Origin을 붙일 때 바꾼다. */
  connect?: (url: string) => MemoSocket
  /** 이 집에서 지금 보고 있는 브랜치 */
  branch?: () => string | undefined
  /** 네트워크 오류와 서버 재시작(502~504)을 다시 시도하는 시간(ms). 기본 30초 */
  retryFor?: number
}

/** 브라우저 WebSocket과 ws 패키지가 함께 갖춘 부분 */
export interface MemoSocket {
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number }) => void) | null
  onerror: ((event: unknown) => void) | null
  close(code?: number): void
}

/** 권한이 없어져 서버가 닫은 연결의 코드(server live.ts CLOSE_FORBIDDEN). 다시 연결하지 않는다. */
const CLOSE_FORBIDDEN = 4403
const RETRY_STATUS = new Set([502, 503, 504])

export function createHttpMemoStore(options: HttpMemoOptions): MemoStore {
  const spaceId = options.spaceId
  const base = options.baseUrl ?? ''
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init))
  const connect = options.connect ?? ((url: string) => new WebSocket(url) as unknown as MemoSocket)
  const retryFor = options.retryFor ?? 30_000
  const branch = () => options.branch?.() ?? 'main'
  const listeners = new Set<(ids: string[]) => void>()
  const space = `space=${encodeURIComponent(spaceId)}`

  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> | null; retried: boolean }> {
    const deadline = Date.now() + retryFor
    let delay = 200
    let retried = false
    for (;;) {
      let failure: unknown
      try {
        const res = await doFetch(base + path, {
          method,
          credentials: 'same-origin',
          ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
        })
        if (!RETRY_STATUS.has(res.status)) {
          const data = res.headers.get('content-type')?.startsWith('application/json') ? await res.json() as Record<string, unknown> : null
          return { status: res.status, data, retried }
        }
        failure = new Error(`서버 응답 ${res.status}`)
      } catch (error) {
        failure = error
      }
      if (Date.now() + delay > deadline) {
        throw new MemoError('STORAGE', '서버에 연결하지 못했습니다', { cause: failure })
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
      delay = Math.min(delay * 2, 2000)
      retried = true
    }
  }

  function fail(status: number, data: Record<string, unknown> | null): never {
    const code = typeof data?.error === 'string' ? data.error : ''
    if (status === 401) throw new MemoError('FORBIDDEN', '로그인해야 메모를 볼 수 있습니다')
    if (status === 403) {
      throw new MemoError('FORBIDDEN', code === 'NOT_AUTHOR' ? '남이 쓴 메모는 바꿀 수 없습니다' : '이 집에서 메모를 쓸 권한이 없습니다')
    }
    if (status === 404) throw new MemoError('NOT_FOUND', '메모나 집이 없습니다')
    if (status === 409 && code === 'CONFLICT') {
      const current = data?.current ? parseMemo(data.current) : undefined
      throw new MemoError('CONFLICT', '그사이 다른 곳에서 이 메모를 고쳤습니다', current ? { current } : {})
    }
    if (status === 409) throw new MemoError('DUPLICATE', '같은 id의 다른 메모가 있습니다')
    if (status === 400 || status === 413 || status === 415 || status === 422) {
      throw new MemoError('INVALID', typeof data?.message === 'string' ? data.message : '메모 형식이 맞지 않습니다')
    }
    throw new MemoError('STORAGE', `메모 요청이 실패했습니다(${status} ${code})`)
  }

  async function memoOf(method: string, path: string, body?: unknown): Promise<Memo> {
    const { status, data } = await call(method, path, body)
    if (status !== 200) return fail(status, data)
    return parseMemo(data!.memo)
  }

  const item = (path: string, id: string) => `/api/memos/item${path}?id=${encodeURIComponent(id)}&${space}`

  function otherHome(homeId: unknown): never {
    throw new MemoError('INVALID', `이 저장소는 집 ${spaceId}의 메모만 다룹니다: ${String(homeId)}`)
  }

  // 알림 연결. 듣는 쪽이 있는 동안만 연다.
  let socket: MemoSocket | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let delay = 500
  let forbidden = false

  const emit = (ids: string[]) => {
    for (const listener of [...listeners]) listener([...ids])
  }

  function wsUrl(): string {
    const origin = base || ((globalThis as { location?: { origin: string } }).location?.origin ?? '')
    return `${origin.replace(/^http/, 'ws')}/api/spaces/${encodeURIComponent(spaceId)}/memos/live`
  }

  function open() {
    if (listeners.size === 0 || forbidden) return
    let next: MemoSocket
    try {
      next = connect(wsUrl())
    } catch {
      return retry()
    }
    socket = next
    next.onmessage = (event) => {
      let message: { type?: unknown; ids?: unknown }
      try {
        message = JSON.parse(String(event.data)) as typeof message
      } catch {
        return
      }
      if (message.type === 'ready') {
        delay = 500
        emit([])
      } else if (message.type === 'memos' && Array.isArray(message.ids)) {
        emit(message.ids.filter((id): id is string => typeof id === 'string'))
      }
    }
    next.onerror = () => {}
    next.onclose = (event) => {
      if (socket !== next) return
      socket = null
      if (event.code === CLOSE_FORBIDDEN) {
        // 이 집의 메모를 더 볼 수 없다. 화면이 다시 읽어 비우게 한다.
        forbidden = true
        emit([])
        return
      }
      retry()
    }
  }

  function retry() {
    if (listeners.size === 0) return
    timer = setTimeout(() => {
      timer = null
      open()
    }, delay)
    delay = Math.min(delay * 2, 10_000)
  }

  function stopWatching() {
    if (timer) clearTimeout(timer)
    timer = null
    const old = socket
    socket = null
    old?.close(1000)
  }

  const store: MemoStore = {
    async list(query) {
      if (query?.homeId !== undefined && query.homeId !== spaceId) return []
      const { status, data } = await call('GET', `/api/memos?${space}`)
      if (status !== 200) return fail(status, data)
      return (data!.memos as unknown[]).map((m) => parseMemo(m))
    },
    async get(id) {
      const { status, data } = await call('GET', item('', id))
      if (status === 404 || status === 422) return undefined
      if (status !== 200) return fail(status, data)
      return parseMemo(data!.memo)
    },
    async create(input) {
      if (input.homeId !== spaceId) otherHome(input.homeId)
      // 부른 시점의 값을 보낸다. 기다리는 동안 input을 고쳐도 보내는 내용은 바뀌지 않는다.
      const memo = { id: input.id, homeId: input.homeId, target: input.target, place: input.place, text: input.text }
      // 지금 보는 브랜치를 먼저 쓴다. 지운 메모를 되살릴 때 화면이 옛 origin을 넘겨도 옛 브랜치가 적히지 않게 한다.
      const branchId = options.branch?.() ?? input.origin?.branchId ?? 'main'
      return memoOf('POST', '/api/memos', { memo, branch: branchId })
    },
    async update(id, patch, expect) {
      const body = {
        patch: { ...patch },
        ...(expect === undefined ? {} : { expect: { ...expect } }),
        ...(patch.target !== undefined || patch.place !== undefined ? { branch: branch() } : {}),
      }
      const { status, data, retried } = await call('PATCH', item('', id), body)
      if (status === 200) return parseMemo(data!.memo)
      // 앞선 시도가 저장되고 응답만 잃었으면 내 글이 기대 본문과 달라 충돌로 보인다. 저장된 것이 보낸 값과 같으면 성공이다.
      if (retried && status === 409 && data?.error === 'CONFLICT' && data.current) {
        const current = parseMemo(data.current)
        const mine = (patch.text === undefined || current.text === patch.text)
          && (patch.target === undefined || sameMemo(current.target, patch.target))
        if (mine) return current
      }
      return fail(status, data)
    },
    async setDone(id, done) {
      return memoOf('POST', item('/done', id), { done })
    },
    async setPlace(id, place) {
      return memoOf('POST', item('/place', id), { place, branch: branch() })
    },
    async remove(id) {
      const { status, data } = await call('DELETE', item('', id))
      if (status !== 204) fail(status, data)
    },
    async restore(memos) {
      // 한 저장소 = 한 집이라 한 요청으로 보낸다. 다른 집의 메모가 섞이면 통째로 거절한다.
      if (memos.length === 0) return { skipped: [] }
      const stray = memos.find((m) => m?.homeId !== spaceId)
      if (stray) otherHome(stray.homeId)
      const { status, data } = await call('POST', `/api/memos/restore?${space}`, { memos })
      if (status !== 200) fail(status, data)
      return { skipped: (data?.skipped as string[] | undefined) ?? [] }
    },
    subscribe(listener) {
      const first = listeners.size === 0
      listeners.add(listener)
      if (first) {
        forbidden = false
        open()
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return
        stopWatching()
      }
    },
  }
  return store
}
