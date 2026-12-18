import { fromLibraryDocument, LibraryError, type LibraryEntryInfo, type LibraryStore } from '@home-renderer/furniture'

/**
 * 서버 라이브러리의 앱 쪽 구현(furniture LibraryStore). 브라우저와 Node에서 모두 돈다(fetch만 쓴다).
 * 앱 연결은 M3-13이 한다. 브라우저에서는 같은 출처로 부르므로 쿠키와 Origin이 저절로 붙는다.
 */
export interface HttpLibraryOptions {
  /** 서버 주소. 같은 출처면 ''(기본) */
  baseUrl?: string
  /** 시험에서 쿠키와 Origin을 붙일 때 바꾼다. */
  fetch?: typeof fetch
}

/** 서버나 네트워크의 오류. 충돌과 형식 오류가 아닌 것은 LibraryError로 바꾸지 않는다(LibraryStore 규약). */
export class LibraryRequestError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'LibraryRequestError'
    this.status = status
  }
}

export function createHttpLibraryStore(options: HttpLibraryOptions = {}): LibraryStore {
  const base = options.baseUrl ?? ''
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init))
  const call = async (method: string, path: string, body?: string) => {
    const res = await doFetch(base + path, {
      method,
      credentials: 'same-origin',
      ...(body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }),
    })
    const data = res.headers.get('content-type')?.startsWith('application/json') ? await res.json() as Record<string, unknown> : null
    return { status: res.status, data }
  }
  const fail = (status: number, data: Record<string, unknown> | null): never => {
    throw new LibraryRequestError(status, `라이브러리 요청이 실패했습니다(${status} ${String(data?.error ?? '')})`)
  }
  const q = (id: string) => `?id=${encodeURIComponent(id)}`

  return {
    async list() {
      const { status, data } = await call('GET', '/api/library')
      if (status !== 200) return fail(status, data)
      return (data!.items as LibraryEntryInfo[]).map((i) => ({ id: i.id, revision: i.revision, updatedAt: i.updatedAt }))
    },
    async load(id) {
      const { status, data } = await call('GET', `/api/library/item${q(id)}`)
      if (status === 404) return undefined
      if (status !== 200) return fail(status, data)
      return { id, revision: data!.revision as string, updatedAt: data!.updatedAt as number, item: fromLibraryDocument(data!.document, id) }
    },
    async save(item, base) {
      // 부른 시점의 내용을 보낸다. 기다리는 동안 item을 고쳐도 저장되는 내용은 바뀌지 않는다.
      const body = JSON.stringify({ item, base })
      const { status, data } = await call('POST', '/api/library/item', body)
      if (status === 409) throw new LibraryError('CONFLICT', `가구 ${item.id}가 그사이 다른 곳에서 바뀌었습니다`)
      if (status === 400 && data?.error === 'INVALID') {
        throw new LibraryError('INVALID', typeof data.message === 'string' ? data.message : '저장할 수 없는 가구입니다')
      }
      if (status !== 200) return fail(status, data)
      return { id: data!.id as string, revision: data!.revision as string, updatedAt: data!.updatedAt as number }
    },
    async delete(id) {
      const { status, data } = await call('DELETE', `/api/library/item${q(id)}`)
      if (status !== 204) fail(status, data)
    },
  }
}
