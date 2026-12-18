/**
 * 서버(packages/server)와 주고받는 HTTP 요청. 앱과 서버는 같은 출처다(개발은 Vite proxy, 운영은 같은 주소).
 * 그래서 로그인 쿠키와 Origin은 브라우저가 붙이며, 이 파일은 쿠키를 다루지 않는다.
 * Node 시험에서는 fetch를 바꿔 끼운다.
 */

export interface ServerUser {
  id: string
  name: string | null
  email: string | null
}

export type ServerRole = 'reader' | 'writer' | 'owner'

export interface ServerSpace {
  id: string
  name: string
  role: ServerRole
  createdAt: number
}

export interface ServerMove {
  requestId: string
  spaceId: string
  state: 'pending' | 'done'
  commitId: string | null
  createdAt: number
  finishedAt: number | null
}

/** 이미지 주소 묶음의 한 항목(M3-6). missing은 이 공간·라이브러리에 없는 것이다. */
export type ImageUrlStatus = { status: 'ok'; url: string } | { status: 'deleted' | 'missing' }

/** 서버가 오류로 답했다. code는 서버의 error 값이다(예: METADATA, MISSING_IMAGES). */
export class ServerError extends Error {
  readonly status: number
  readonly code: string
  readonly data: Record<string, unknown>
  constructor(status: number, code: string, data: Record<string, unknown> = {}) {
    super(`서버 요청이 실패했습니다(${status} ${code})`)
    this.name = 'ServerError'
    this.status = status
    this.code = code
    this.data = data
  }
}

/** 서버에 닿지 못했다(네트워크 끊김, 서버 꺼짐, 프록시 오류). 이어서 다시 시도할 수 있다. */
export class OfflineError extends Error {
  override name = 'OfflineError'
}

export const isServerError = (error: unknown, code?: string): error is ServerError =>
  error instanceof ServerError && (code === undefined || error.code === code)

/**
 * 다시 해 보면 될 수 있는 실패인지. 끊김, 서버 오류(5xx), 한도(429)는 그렇다.
 * 이미지가 맞지 않거나(4xx) 권한이 없는 것은 다시 해도 같다.
 */
export const isRetryable = (error: unknown) =>
  error instanceof OfflineError || (error instanceof ServerError && (error.status >= 500 || error.status === 429))

export interface ServerApiOptions {
  /** 같은 출처면 ''(기본) */
  baseUrl?: string
  fetch?: typeof fetch
}

export class ServerApi {
  readonly baseUrl: string
  readonly fetch: typeof fetch

  constructor(options: ServerApiOptions = {}) {
    this.baseUrl = options.baseUrl ?? ''
    const given = options.fetch
    this.fetch = given ?? ((input, init) => fetch(input, init))
  }

  /** 응답 본문(JSON)을 돌려준다. 2xx가 아니면 ServerError, 닿지 못하면 OfflineError */
  async call(method: string, path: string, init: { json?: unknown; body?: Blob; headers?: Record<string, string> } = {}): Promise<Record<string, unknown>> {
    let res: Response
    try {
      res = await this.fetch(this.baseUrl + path, {
        method,
        credentials: 'same-origin',
        ...(init.json !== undefined
          ? { body: JSON.stringify(init.json), headers: { 'content-type': 'application/json', ...init.headers } }
          : init.body ? { body: init.body, headers: { ...init.headers } } : {}),
      })
    } catch (cause) {
      throw new OfflineError('서버에 닿지 못했습니다', { cause })
    }
    const isJson = res.headers.get('content-type')?.startsWith('application/json')
    const data = isJson ? await res.json().catch(() => null) as Record<string, unknown> | null : null
    if (!res.ok) {
      // 개발 서버의 프록시는 서버가 꺼져 있으면 5xx를 HTML이나 빈 본문으로 준다. 끊김과 같게 본다.
      if (!data && res.status >= 500) throw new OfflineError(`서버가 응답하지 않습니다(${res.status})`)
      throw new ServerError(res.status, typeof data?.error === 'string' ? data.error : 'UNKNOWN', data ?? {})
    }
    return data ?? {}
  }

  /** 로그인한 사람. 로그인하지 않았으면 null */
  async session(): Promise<ServerUser | null> {
    const data = await this.call('GET', '/api/session')
    return (data.user as ServerUser | null) ?? null
  }

  /** 로그인 화면 주소. 이 주소로 페이지를 옮기면 로그인 뒤 returnTo(앱 안 경로)로 돌아온다. */
  loginUrl(returnTo: string): string {
    return `${this.baseUrl}/auth/login?returnTo=${encodeURIComponent(returnTo)}`
  }

  async logout(): Promise<void> {
    await this.call('POST', '/auth/logout')
  }

  async spaces(): Promise<ServerSpace[]> {
    return (await this.call('GET', '/api/spaces')).spaces as ServerSpace[]
  }

  /** 공간 하나. 없거나 볼 수 없으면 ServerError(404·403) */
  async space(spaceId: string): Promise<ServerSpace> {
    return await this.call('GET', `/api/spaces/${encodeURIComponent(spaceId)}`) as unknown as ServerSpace
  }

  async moves(): Promise<ServerMove[]> {
    return (await this.call('GET', '/api/moves')).moves as ServerMove[]
  }

  /** 옮기기를 시작한다. 같은 requestId면 같은 공간이다. 옮기던 공간을 지웠으면 ServerError(GONE) */
  async startMove(requestId: string, name: string): Promise<ServerMove> {
    return await this.call('POST', '/api/moves', { json: { requestId, name } }) as unknown as ServerMove
  }

  async putMoveScene(spaceId: string, requestId: string, scene: unknown): Promise<string> {
    const data = await this.call('POST', `/api/spaces/${spaceId}/move/scene`, { json: { requestId, scene } })
    return data.sceneToken as string
  }

  async finishMove(spaceId: string, requestId: string, sceneToken: string): Promise<ServerMove> {
    return await this.call('POST', `/api/spaces/${spaceId}/move/finish`, { json: { requestId, sceneToken } }) as unknown as ServerMove
  }

  /** 커밋과 저장된 장면 원본 */
  async commit(spaceId: string, commitId: string): Promise<{ commit: Record<string, unknown>; scene: unknown }> {
    return await this.call('GET', `/api/spaces/${spaceId}/commits/${commitId}`) as { commit: Record<string, unknown>; scene: unknown }
  }

  /** 공간(spaceId)이나 내 라이브러리(null)의 이미지 주소. 없는 것은 missing이다. */
  async imageUrls(spaceId: string | null, ids: readonly string[]): Promise<Record<string, ImageUrlStatus>> {
    const result: Record<string, ImageUrlStatus> = {}
    // 서버는 한 번에 500개까지 받는다(IMAGE_BATCH_LIMIT).
    for (let at = 0; at < ids.length; at += 500) {
      const data = await this.call('POST', `${imageBase(spaceId)}/urls`, { json: { ids: ids.slice(at, at + 500) } })
      Object.assign(result, data.images)
    }
    return result
  }

  /** 이미지를 올리고 서버의 id를 돌려준다. 메타데이터가 있으면 ServerError(METADATA) */
  async uploadImage(spaceId: string | null, blob: Blob, hash?: string): Promise<string> {
    const headers: Record<string, string> = { 'content-type': blob.type || 'application/octet-stream' }
    if (hash) headers['x-image-sha256'] = hash
    const data = await this.call('POST', imageBase(spaceId), { body: blob, headers })
    return data.id as string
  }

  /** 내 라이브러리의 사진을 공간에 잇는다(가구를 놓을 때). 이어진 id를 돌려준다. */
  async attachImages(spaceId: string, ids: readonly string[]): Promise<string[]> {
    const attached: string[] = []
    for (let at = 0; at < ids.length; at += 500) {
      const data = await this.call('POST', `/api/spaces/${spaceId}/images/attach`, { json: { ids: ids.slice(at, at + 500) } })
      attached.push(...data.attached as string[])
    }
    return attached
  }
}

const imageBase = (spaceId: string | null) => (spaceId === null ? '/api/library/images' : `/api/spaces/${spaceId}/images`)
