import { isLibraryError, type LibraryStore } from '@home-renderer/furniture'
import type { DatabaseSync } from 'node:sqlite'
import { readBody } from '../http/io.ts'
import { HttpError, type RequestContext, type Route } from '../http/router.ts'
import { createSqliteLibraryStore, SERVER_LIBRARY_LIMITS } from './store.ts'

/** 가구 id는 경로 변수 형식(영문, 숫자)보다 넓어서(furniture id: 1~200자) 쿼리로 받는다. */
function itemId(ctx: RequestContext): string {
  const id = ctx.url.searchParams.get('id')
  if (id === null || id.length < 1 || id.length > 200) throw new HttpError(400, 'INVALID')
  return id
}

async function readSave(ctx: RequestContext): Promise<{ item: unknown; base: string | null }> {
  const type = (ctx.req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
  if (type !== 'application/json') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
  // 문서 한도에 감싼 값({item, base})의 여유를 더한다. 한도는 저장소가 다시 확인한다.
  const body = await readBody(ctx.req, SERVER_LIBRARY_LIMITS.documentBytes + 4096)
  let data: unknown
  try {
    data = JSON.parse(body.toString('utf8'))
  } catch {
    throw new HttpError(400, 'MALFORMED')
  }
  const { item, base, ...rest } = (data ?? {}) as { item?: unknown; base?: unknown }
  if (typeof data !== 'object' || data === null || Object.keys(rest).length > 0 || item === undefined
    || (base !== null && (typeof base !== 'string' || base.length > 100))) {
    throw new HttpError(400, 'INVALID')
  }
  return { item, base }
}

/**
 * 로그인한 사람의 가구 라이브러리 경로(M3-6). 남의 라이브러리를 가리키는 변수가 없어 자기 것만 다룬다.
 * 읽기는 저장된 문서를 그대로 돌려주고, 앱(createHttpLibraryStore)이 furniture의 fromLibraryDocument로 해석한다.
 * 그래서 손상(DAMAGED)과 더 새로운 형식(NEWER_FORMAT)을 브라우저 구현과 같은 방식으로 알린다.
 */
export function libraryRoutes(options: { db: DatabaseSync; now: () => number }): Route[] {
  const storeOf = (ctx: RequestContext): LibraryStore => createSqliteLibraryStore(options.db, ctx.user!.id, options.now)
  const rawOf = options.db.prepare('SELECT revision, updated_at, body FROM library_items WHERE user_id = ? AND item_id = ?')
  return [
    {
      method: 'GET', path: '/api/library', access: { kind: 'signedIn' },
      async handler(ctx) {
        return { status: 200, json: { items: await storeOf(ctx).list() } }
      },
    },
    {
      method: 'GET', path: '/api/library/item', access: { kind: 'signedIn' },
      handler(ctx) {
        const row = rawOf.get(ctx.user!.id, itemId(ctx)) as { revision: string; updated_at: number; body: string } | undefined
        if (!row) return { status: 404, json: { error: 'NOT_FOUND' } }
        let document: unknown = null
        try {
          document = JSON.parse(row.body)
        } catch {
          // 읽지 못한 문서는 null로 보내 앱이 손상(DAMAGED)으로 다루게 한다.
        }
        return { status: 200, json: { revision: row.revision, updatedAt: row.updated_at, document } }
      },
    },
    {
      method: 'POST', path: '/api/library/item', access: { kind: 'signedIn' },
      async handler(ctx) {
        const { item, base } = await readSave(ctx)
        try {
          const info = await storeOf(ctx).save(item as never, base)
          return { status: 200, json: info }
        } catch (error) {
          if (isLibraryError(error, 'CONFLICT')) return { status: 409, json: { error: 'CONFLICT' } }
          if (isLibraryError(error, 'INVALID')) return { status: 400, json: { error: 'INVALID', message: error.message } }
          throw error
        }
      },
    },
    {
      method: 'DELETE', path: '/api/library/item', access: { kind: 'signedIn' },
      async handler(ctx) {
        await storeOf(ctx).delete(itemId(ctx))
        return { status: 204 }
      },
    },
  ]
}
