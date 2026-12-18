import { MEMO_LIMITS, MemoError, type MemoStore } from '@home-renderer/memo/core'
import type { DatabaseSync } from 'node:sqlite'
import { WebSocket } from 'ws'
import { z } from 'zod'
import { BIG_BODY_SLOTS, BIG_BODY_TIMING, BodySlots, readBody, type BodyTiming } from '../http/io.ts'
import { HttpError, type LiveRoute, type Reply, type RequestContext, type Route } from '../http/router.ts'
import { CLOSE_FORBIDDEN, type LiveHandler } from '../live.ts'
import { authorize } from '../access.ts'
import type { ServerStore } from '../store.ts'
import type { MemoBranches } from './branches.ts'
import { MemoHub } from './hub.ts'
import { createServerMemoStore, MEMO_SPACE_LIMIT, MemoAccessError, type ServerMemoStore } from './store.ts'

/**
 * 메모 HTTP 경로와 실시간 알림 경로(M3-12).
 *
 * 메모 id는 클라이언트가 만들어 경로 변수 형식보다 넓으므로(1~200자) 쿼리로 받는다. 그래서 공간 경로(:spaceId)가 아니라
 * 로그인 경로로 두고, 공간 권한은 저장소(createServerMemoStore)가 메모가 속한 공간으로 판정한다.
 *
 * 오류 본문은 { error }이며 메모 모듈의 오류 코드와 같다. 남의 메모 수정·삭제 거절만 FORBIDDEN 대신 NOT_AUTHOR(403)이다.
 */

/** 서버가 보내는 실시간 메시지. 받는 쪽은 ids를 자기 권한으로 다시 읽는다. */
export type MemoLiveMessage =
  /** 연결이 준비되었다. 끊긴 사이의 변경을 놓쳤을 수 있으므로 받는 쪽은 전부 다시 읽는다. */
  | { type: 'ready' }
  /** 이 공간의 메모가 바뀌었다(만들기, 고치기, 완료, 위치, 지우기, 가져오기). */
  | { type: 'memos'; ids: string[] }

/** 메모 알림 경로. 메모를 볼 수 있는 사람(쓰기 권한자)만 연결한다. */
export const MEMO_LIVE_ROUTE: LiveRoute = { path: '/api/spaces/:spaceId/memos/live', access: { kind: 'space', action: 'writeMemo' } }

/** 알림이 이만큼 밀린 연결은 끊는다. 다시 연결하면 전부 다시 읽으므로 잃는 것이 없다. */
const SLOW_BYTES = 256 * 1024
/** 응답 없는 연결을 찾는 간격. 비정상으로 끊긴 연결이 알림 대상에 계속 남지 않게 한다. */
const PING_MS = 30_000
/** 메모 하나의 요청 본문 한도. 본문(4000자, UTF-8로 최대 12KB)과 기대 본문, 위치를 담는다. */
const ONE_BYTES = 64 * 1024
/** 가져오기 요청 본문 한도. 한 번에 한 집의 메모 한도까지 받는다. */
const RESTORE_BYTES = 32 * 1024 * 1024

export interface MemoServiceOptions {
  db: DatabaseSync
  accounts: ServerStore
  /** 기본은 roomBranches(db). M3-10이 커밋을 아는 구현을 넘긴다. */
  branches?: MemoBranches
  now?: () => number
  hub?: MemoHub
  /**
   * 알림 연결의 세션과 권한을 다시 확인하는 간격(ms). 기본은 응답 확인과 같은 30초.
   * 알림 연결은 받는 메시지가 없어 장면 연결처럼 메시지마다 확인할 수 없으므로 주기로 본다.
   */
  recheckMs?: number
  /** 가져오기(큰 본문)를 동시에 받는 수. 집 옮기기와 같은 것을 넘겨 서버 전체로 묶는다. 기본은 이 서비스만의 것 */
  slots?: BodySlots
  /** 가져오기 본문을 받는 시간 제한. 기본 BIG_BODY_TIMING */
  bodyTiming?: BodyTiming
}

export interface MemoService {
  readonly hub: MemoHub
  /** createServerApp의 routes에 더한다. */
  routes(): Route[]
  /** createServerApp의 liveRoutes에 더한다. */
  readonly live: { route: LiveRoute; handler: LiveHandler }
  /** 서버 쪽에서 메모를 다루는 저장소(M3-16 MCP). principal의 권한으로 읽고 쓴다. */
  storeFor(
    principal: Parameters<typeof createServerMemoStore>[0]['principal'],
    context?: { branchOf?: (spaceId: string) => string; spaceOf?: (id: string) => string | undefined },
  ): ServerMemoStore
}

const branchSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const idSchema = z.string().min(1).max(MEMO_LIMITS.name)
const createBody = z.strictObject({
  memo: z.object({ id: z.unknown(), homeId: z.unknown(), target: z.unknown(), place: z.unknown(), text: z.unknown() }),
  branch: branchSchema.optional(),
})
const updateBody = z.strictObject({
  patch: z.strictObject({ text: z.unknown().optional(), target: z.unknown().optional(), place: z.unknown().optional() }),
  expect: z.strictObject({ text: z.string().optional() }).optional(),
  branch: branchSchema.optional(),
})
const doneBody = z.strictObject({ done: z.boolean() })
const placeBody = z.strictObject({ place: z.unknown(), branch: branchSchema.optional() })
const restoreBody = z.strictObject({ memos: z.array(z.unknown()).max(MEMO_SPACE_LIMIT) })

async function readJsonBody<T>(ctx: RequestContext, schema: z.ZodType<T>, limit: number, timing?: BodyTiming): Promise<T> {
  const type = (ctx.req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
  if (type !== 'application/json') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
  const body = await readBody(ctx.req, limit, timing)
  let data: unknown
  try {
    data = JSON.parse(body.toString('utf8'))
  } catch {
    throw new HttpError(400, 'MALFORMED')
  }
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw new HttpError(422, 'INVALID')
  return parsed.data
}

function memoId(ctx: RequestContext): string {
  const parsed = idSchema.safeParse(ctx.url.searchParams.get('id'))
  if (!parsed.success) throw new HttpError(422, 'INVALID')
  return parsed.data
}

/** 메모 오류를 HTTP 응답으로. 메모 오류가 아니면 그대로 던져 500이 된다. */
function failure(error: unknown): Reply {
  if (error instanceof MemoAccessError) return { status: 403, json: { error: error.reason === 'NOT_AUTHOR' ? 'NOT_AUTHOR' : 'FORBIDDEN' } }
  if (!(error instanceof MemoError)) throw error
  switch (error.code) {
    case 'NOT_FOUND': return { status: 404, json: { error: 'NOT_FOUND' } }
    case 'DUPLICATE': return { status: 409, json: { error: 'DUPLICATE' } }
    case 'CONFLICT': return { status: 409, json: { error: 'CONFLICT', current: error.current ?? null } }
    case 'INVALID': return { status: 422, json: { error: 'INVALID', message: error.message } }
    case 'FORBIDDEN': return { status: 403, json: { error: 'FORBIDDEN' } }
    default: throw error
  }
}

async function attempt(fn: () => Promise<Reply>): Promise<Reply> {
  try {
    return await fn()
  } catch (error) {
    return failure(error)
  }
}

export function createMemoService(options: MemoServiceOptions): MemoService {
  const hub = options.hub ?? new MemoHub()
  const slots = options.slots ?? new BodySlots(BIG_BODY_SLOTS.perUser, BIG_BODY_SLOTS.total)
  const storeFor: MemoService['storeFor'] = (principal, context = {}) => createServerMemoStore({
    db: options.db, accounts: options.accounts, principal, hub,
    ...(options.branches ? { branches: options.branches } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(context.branchOf ? { branchOf: context.branchOf } : {}),
    ...(context.spaceOf ? { spaceOf: context.spaceOf } : {}),
  })
  /** 요청의 저장소. 쿼리의 space는 id만 받는 호출에서 메모가 속한 집이다(같은 id가 볼 수 있는 두 집에 있을 때). */
  const of = (ctx: RequestContext, branch?: string): MemoStore => {
    const space = ctx.url.searchParams.get('space')
    if (space !== null && !idSchema.safeParse(space).success) throw new HttpError(422, 'INVALID')
    return storeFor(ctx.principal, {
      ...(branch === undefined ? {} : { branchOf: () => branch }),
      ...(space === null ? {} : { spaceOf: () => space }),
    })
  }

  const handler: LiveHandler = (socket, ctx) => {
    const send = (message: MemoLiveMessage) => socket.send(JSON.stringify(message))
    let alive = true
    const stop = hub.listenSpace(ctx.spaceId, (ids) => {
      if (socket.readyState !== WebSocket.OPEN) return
      if (socket.bufferedAmount > SLOW_BYTES) {
        socket.terminate()
        return
      }
      send({ type: 'memos', ids: [...ids] })
    })
    const timer = setInterval(() => {
      if (!alive) {
        socket.terminate()
        return
      }
      alive = false
      socket.ping()
    }, PING_MS)
    timer.unref()
    // 세션이 만료됐거나(로그아웃·회수는 LiveConnections가 바로 닫는다) 권한이 없어졌으면 닫는다.
    // 닫기 전에 closed(FORBIDDEN)를 보내 앱이 다시 연결하지 않고 다시 읽게 한다.
    let checking = false
    const recheck = setInterval(() => {
      if (checking || socket.readyState !== WebSocket.OPEN) return
      checking = true
      ctx.recheck().then((role) => role, () => null).then((role) => {
        checking = false
        if (role !== null || socket.readyState !== WebSocket.OPEN) return
        try {
          socket.send(JSON.stringify({ type: 'closed', reason: 'FORBIDDEN' }))
        } catch {
          // 닫히는 중이면 아래 close가 정리한다.
        }
        socket.close(CLOSE_FORBIDDEN, 'FORBIDDEN')
        setTimeout(() => socket.terminate(), 1000).unref()
      })
    }, options.recheckMs ?? PING_MS)
    recheck.unref()
    socket.on('pong', () => { alive = true })
    socket.once('close', () => {
      stop()
      clearInterval(timer)
      clearInterval(recheck)
    })
    // 보내는 쪽은 아무것도 보내지 않는다. 받은 것은 버린다.
    socket.on('message', () => {})
    send({ type: 'ready' })
  }

  return {
    hub,
    storeFor,
    live: { route: MEMO_LIVE_ROUTE, handler },
    routes: () => [
      {
        method: 'GET', path: '/api/memos', access: { kind: 'signedIn' },
        async handler(ctx) {
          const space = ctx.url.searchParams.get('space')
          if (space !== null && !idSchema.safeParse(space).success) throw new HttpError(422, 'INVALID')
          const memos = await of(ctx).list(space === null ? {} : { homeId: space })
          return { status: 200, json: { memos } }
        },
      },
      {
        method: 'GET', path: '/api/memos/spaces', access: { kind: 'signedIn' },
        async handler(ctx) {
          return { status: 200, json: { spaces: await storeFor(ctx.principal).spaces() } }
        },
      },
      {
        method: 'GET', path: '/api/memos/item', access: { kind: 'signedIn' },
        async handler(ctx) {
          const memo = await of(ctx).get(memoId(ctx))
          return memo ? { status: 200, json: { memo } } : { status: 404, json: { error: 'NOT_FOUND' } }
        },
      },
      {
        method: 'POST', path: '/api/memos', access: { kind: 'signedIn' },
        async handler(ctx) {
          const body = await readJsonBody(ctx, createBody, ONE_BYTES)
          return attempt(async () => {
            const { id, homeId, target, place, text } = body.memo
            const memo = await of(ctx, body.branch).create({ id, homeId, target, place, text } as never)
            return { status: 200, json: { memo } }
          })
        },
      },
      {
        method: 'PATCH', path: '/api/memos/item', access: { kind: 'signedIn' },
        async handler(ctx) {
          const id = memoId(ctx)
          const body = await readJsonBody(ctx, updateBody, ONE_BYTES)
          return attempt(async () => ({ status: 200, json: { memo: await of(ctx, body.branch).update(id, body.patch as never, body.expect as { text?: string } | undefined) } }))
        },
      },
      {
        method: 'POST', path: '/api/memos/item/done', access: { kind: 'signedIn' },
        async handler(ctx) {
          const id = memoId(ctx)
          const body = await readJsonBody(ctx, doneBody, ONE_BYTES)
          return attempt(async () => ({ status: 200, json: { memo: await of(ctx).setDone(id, body.done) } }))
        },
      },
      {
        method: 'POST', path: '/api/memos/item/place', access: { kind: 'signedIn' },
        async handler(ctx) {
          const id = memoId(ctx)
          const body = await readJsonBody(ctx, placeBody, ONE_BYTES)
          return attempt(async () => ({ status: 200, json: { memo: await of(ctx, body.branch).setPlace(id, body.place as never) } }))
        },
      },
      {
        method: 'DELETE', path: '/api/memos/item', access: { kind: 'signedIn' },
        async handler(ctx) {
          const id = memoId(ctx)
          return attempt(async () => {
            await of(ctx).remove(id)
            return { status: 204 }
          })
        },
      },
      {
        method: 'POST', path: '/api/memos/restore', access: { kind: 'signedIn' },
        async handler(ctx) {
          // 큰 본문을 읽기 전에 그 집에 메모를 쓸 수 있는지 먼저 본다. 가져오기는 한 번에 한 집만 받는다.
          const space = ctx.url.searchParams.get('space')
          if (space === null || !idSchema.safeParse(space).success) throw new HttpError(422, 'INVALID')
          const decision = await authorize(options.accounts, ctx.principal, space, 'writeMemo')
          if (!decision.ok) return { status: decision.status, json: { error: decision.error } }
          // 읽은 본문은 가져오기가 끝날 때까지 메모리에 있으므로 동시에 받는 수의 자리를 끝까지 잡는다.
          const release = slots.acquire(ctx.user!.id)
          if (!release) return { status: 429, json: { error: 'BUSY' } }
          try {
            const body = await readJsonBody(ctx, restoreBody, RESTORE_BYTES, options.bodyTiming ?? BIG_BODY_TIMING)
            if (body.memos.some((m) => (m as { homeId?: unknown } | null)?.homeId !== space)) {
              return { status: 422, json: { error: 'INVALID', message: '가져오는 메모가 모두 이 집의 것이어야 합니다' } }
            }
            return await attempt(async () => ({ status: 200, json: await storeFor(ctx.principal).restore(body.memos as never) }))
          } finally {
            release()
          }
        },
      },
    ],
  }
}
