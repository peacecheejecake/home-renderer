import { LINK_LIMITS, SHARE_NOTICES } from '@home-renderer/sharing'
import { z } from 'zod'
import { clientAddress, parseCookies, RateLimiter, serializeCookie } from '../http/io.ts'
import { HttpError, type Reply, type RequestContext, type Route } from '../http/router.ts'
import { memosInSpace } from '../memos/store.ts'
import type { AppDeps } from '../routes/deps.ts'
import { readShareCookie, ShareError, writeShareCookie, type SharingService } from './service.ts'
import { linkMemo } from './view.ts'

export interface SharingRouteOptions {
  sharing: SharingService
  /** 링크 열기의 주소별 제한(1분에 몇 번). 추측 시도를 막는다(M3-11 기준 7). 기본 20 */
  openPerMinute?: number
  /** 기록. 토큰은 넘기지 않는다. */
  log?: (event: string, detail?: Record<string, unknown>) => void
}

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const expiresAt = z.number().int().nullable()
const label = z.string().max(LINK_LIMITS.label * 4).nullable()
const createInput = z.strictObject({
  kind: z.enum(['read', 'write']),
  label: label.optional(),
  expiresAt: expiresAt.optional(),
  include: z.strictObject({ photos: z.boolean(), underlay: z.boolean(), memos: z.boolean() }).partial().optional(),
})
const updateInput = z.strictObject({ expiresAt: expiresAt.optional(), label: label.optional() })
  .refine((v) => v.expiresAt !== undefined || v.label !== undefined)
const revokeInput = z.strictObject({ removeJoined: z.boolean().optional() })
// 형식이 틀린 토큰도 모르는 토큰과 같게 NOT_FOUND로 답하려고 여기서는 길이만 본다.
const openInput = z.strictObject({ token: z.string().max(200) })
const forgetInput = z.strictObject({ spaceId: id.optional() })

/** exactOptionalPropertyTypes: 빠진 항목은 undefined 대신 아예 없게 한다. */
const definedOnly = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> }

async function parse<T>(ctx: RequestContext, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await ctx.json())
  if (!result.success) throw new HttpError(400, 'INVALID')
  return result.data
}

const STATUS: Record<ShareError['code'], number> = { INVALID: 422, TOO_MANY: 409, NOT_FOUND: 404, GONE: 410, REVOKED: 403 }

async function guarded(fn: () => Promise<Reply> | Reply): Promise<Reply> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ShareError) return { status: STATUS[error.code], json: { error: error.code } }
    throw error
  }
}

/**
 * 공유 경로(M3-11).
 * - 소유자: 링크 만들기·목록·만료일 바꾸기·폐기, 회수한 사람 목록과 다시 허용
 * - 받은 사람: 링크 열기(토큰은 POST 본문으로만 받는다), 로그인 뒤 쓰기 링크로 들어오기, 연 링크 목록, 잊기
 * 토큰은 주소에 넣지 않는다. 앱은 공유 주소의 조각(#)에서 토큰을 꺼내 /api/share/open에 보내고 주소에서 지운다.
 * 서버는 토큰을 HttpOnly 공유 쿠키로 바꿔 둔다. 그래서 토큰은 서버 기록, 오류, 이동 주소, Referer에 나타나지 않는다.
 */
export function sharingRoutes(options: SharingRouteOptions): (deps: AppDeps) => Route[] {
  const { sharing } = options
  const log = options.log ?? (() => {})
  return (deps) => {
    const limiter = new RateLimiter(options.openPerMinute ?? 20, 60_000, deps.now)
    const address = (ctx: RequestContext) => clientAddress(ctx.req, deps.config.trustProxy)
    /** 쿠키의 토큰 중 있는 링크의 것. 추측 제한에 걸리면 null */
    const rawOf = (ctx: RequestContext) => readShareCookie(parseCookies(ctx.req.headers.cookie).get(deps.cookies.share))
    const tokensOf = (ctx: RequestContext) => sharing.screen(rawOf(ctx), address(ctx))
    const rate: Reply = { status: 429, json: { error: 'RATE' } }
    const cookie = (tokens: readonly string[]) => {
      const value = writeShareCookie(tokens)
      return serializeCookie(deps.cookies.share, value, {
        secure: deps.config.secureCookies, maxAge: value === '' ? 0 : deps.config.sessionTtlMs / 1000,
      })
    }
    /** 구성원 내보내기: 저장소에서 빼고 그 공간의 실시간 연결을 닫는다(RT-6) */
    const remove = (spaceId: string) => async (userId: string) => {
      const result = await deps.store.removeMember(spaceId, userId)
      if (result === 'OK') deps.connections.closeMember(spaceId, userId)
      return result
    }

    return [
      // ---- 소유자
      {
        method: 'GET', path: '/api/spaces/:spaceId/links', access: { kind: 'space', action: 'manageSharing' },
        handler: (ctx) => ({ status: 200, json: { links: sharing.listLinks(ctx.params.spaceId!), notice: SHARE_NOTICES } }),
      },
      {
        // 토큰은 이 응답에만 한 번 나온다. 서버에는 해시만 남는다.
        method: 'POST', path: '/api/spaces/:spaceId/links', access: { kind: 'space', action: 'manageSharing' },
        async handler(ctx) {
          const input = await parse(ctx, createInput)
          if (input.label && input.label.trim().length > LINK_LIMITS.label) return { status: 422, json: { error: 'INVALID' } }
          return guarded(() => {
            const { link, token } = sharing.createLink(ctx.params.spaceId!, {
              kind: input.kind,
              ...(input.label !== undefined && { label: input.label }),
              ...(input.expiresAt !== undefined && { expiresAt: input.expiresAt }),
              ...(input.include !== undefined && { options: definedOnly(input.include) }),
            }, ctx.user!.id)
            return { status: 201, json: { link, token } }
          })
        },
      },
      {
        method: 'PATCH', path: '/api/spaces/:spaceId/links/:linkId', access: { kind: 'space', action: 'manageSharing' },
        async handler(ctx) {
          const input = await parse(ctx, updateInput)
          if (input.label && input.label.trim().length > LINK_LIMITS.label) return { status: 422, json: { error: 'INVALID' } }
          return guarded(() => ({
            status: 200,
            json: {
              link: sharing.updateLink(ctx.params.spaceId!, ctx.params.linkId!, {
                ...(input.expiresAt !== undefined && { expiresAt: input.expiresAt }),
                ...(input.label !== undefined && { label: input.label }),
              }),
            },
          }))
        },
      },
      {
        // 폐기. 쓰기 링크는 그 링크로 들어온 사람을 함께 내보내는 것이 기본이다(계획 2.5).
        method: 'POST', path: '/api/spaces/:spaceId/links/:linkId/revoke', access: { kind: 'space', action: 'manageSharing' },
        async handler(ctx) {
          const input = await parse(ctx, revokeInput)
          const spaceId = ctx.params.spaceId!
          return guarded(async () => {
            const result = await sharing.revokeLink(spaceId, ctx.params.linkId!, ctx.user!.id, input.removeJoined ?? true, remove(spaceId))
            return { status: 200, json: { ...result, notice: SHARE_NOTICES.revoke } }
          })
        },
      },
      {
        method: 'GET', path: '/api/spaces/:spaceId/blocks', access: { kind: 'space', action: 'manageSharing' },
        handler: (ctx) => ({ status: 200, json: { blocks: sharing.listBlocks(ctx.params.spaceId!) } }),
      },
      {
        // 회수한 사람을 다시 허용한다. 구성원으로 되돌리지는 않는다. 살아 있는 쓰기 링크로 다시 들어와야 한다.
        method: 'DELETE', path: '/api/spaces/:spaceId/blocks/:userId', access: { kind: 'space', action: 'manageSharing' },
        handler(ctx) {
          if (!sharing.unblock(ctx.params.spaceId!, ctx.params.userId!)) return { status: 404, json: { error: 'NOT_FOUND' } }
          return { status: 204 }
        },
      },

      {
        // 한 공간의 메모 읽기. 구성원은 쓰기 이상이고, 읽기 링크는 메모를 넣기로 고른 경우에만 열린다(viewMemos, SH-6).
        // 쓰기·완료·위치·가져오기는 메모 경로(M3-12)에서 writeMemo로만 된다. 읽기 링크에는 작성자 이름만 보낸다.
        method: 'GET', path: '/api/spaces/:spaceId/memos', access: { kind: 'space', action: 'viewMemos' },
        async handler(ctx) {
          const memos = await memosInSpace(sharing.db, deps.store, ctx.params.spaceId!)
          return { status: 200, json: { memos: ctx.link ? memos.map(linkMemo) : memos } }
        },
      },

      // ---- 받은 사람
      {
        // 이 브라우저가 연 읽기 링크와 로그인 뒤 들어올 쓰기 링크 수. 쿠키에서 죽은 링크를 함께 지운다.
        method: 'GET', path: '/api/share', access: { kind: 'public' },
        handler(ctx) {
          const tokens = tokensOf(ctx)
          if (tokens === null) return rate
          const reads = sharing.readLinks(tokens)
          const pending = tokens.filter((t) => sharing.pendingWrite(t))
          const keep = tokens.filter((t) => pending.includes(t) || reads.some((r) => r.token === t))
          return {
            status: 200,
            json: {
              links: reads.map(({ spaceId, spaceName, options: o }) => ({ spaceId, name: spaceName, options: o })),
              pendingWrite: pending.length,
            },
            ...(keep.length !== rawOf(ctx).length ? { cookies: [cookie(keep)] } : {}),
          }
        },
      },
      {
        // 공유 주소를 연다. POST라 메신저의 미리보기(GET)로는 아무 일도 일어나지 않는다.
        method: 'POST', path: '/api/share/open', access: { kind: 'public' },
        async handler(ctx) {
          if (!limiter.hit(address(ctx))) return rate
          const { token } = await parse(ctx, openInput)
          const kept = tokensOf(ctx)
          if (kept === null || sharing.screen([token], address(ctx)) === null) return rate
          const others = kept.filter((t) => t !== token)
          const userId = ctx.user?.id ?? null
          try {
            const result = sharing.open(token, userId)
            if (result.kind === 'read') {
              return {
                status: 200,
                json: { kind: 'read', spaceId: result.link.spaceId, name: result.spaceName, options: result.link.options },
                cookies: [cookie([token, ...others])],
              }
            }
            if (!result.signedIn) {
              // 로그인한 뒤 /api/share/join으로 들어온다. 그때까지 토큰은 쿠키에만 둔다.
              return { status: 200, json: { kind: 'write', signedIn: false }, cookies: [cookie([token, ...others])] }
            }
            log('share.joined', { spaceId: result.spaceId, userId })
            return {
              status: 200,
              json: { kind: 'write', signedIn: true, spaceId: result.spaceId, name: result.spaceName, role: result.role },
              cookies: [cookie(others)],
            }
          } catch (error) {
            if (error instanceof ShareError) {
              log('share.open.rejected', { reason: error.code })
              return { status: STATUS[error.code], json: { error: error.code } }
            }
            throw error
          }
        },
      },
      {
        // 로그인 전에 연 쓰기 링크로 들어온다. 쿠키의 쓰기 링크는 결과와 관계없이 지운다.
        method: 'POST', path: '/api/share/join', access: { kind: 'signedIn' },
        handler(ctx) {
          const tokens = tokensOf(ctx)
          if (tokens === null) return rate
          const joined: { spaceId: string; name: string; role: string }[] = []
          const refused: { error: string }[] = []
          const keep: string[] = []
          for (const token of tokens) {
            if (sharing.readLinks([token]).length > 0) {
              keep.push(token)
              continue
            }
            try {
              const result = sharing.join(token, ctx.user!.id)
              joined.push({ spaceId: result.spaceId, name: result.spaceName, role: result.role })
              log('share.joined', { spaceId: result.spaceId, userId: ctx.user!.id })
            } catch (error) {
              if (!(error instanceof ShareError)) throw error
              // 죽은 읽기 링크도 여기서 NOT_FOUND로 지워진다. 그것은 알리지 않는다.
              if (error.code !== 'NOT_FOUND' || sharing.pendingWrite(token)) refused.push({ error: error.code })
            }
          }
          return { status: 200, json: { joined, refused }, ...(keep.length !== rawOf(ctx).length ? { cookies: [cookie(keep)] } : {}) }
        },
      },
      {
        // 이 브라우저에서 읽기 링크를 잊는다. spaceId가 없으면 모두.
        method: 'POST', path: '/api/share/forget', access: { kind: 'public' },
        async handler(ctx) {
          const { spaceId } = await parse(ctx, forgetInput)
          const tokens = tokensOf(ctx)
          if (tokens === null) return rate
          const drop = new Set(sharing.readLinks(tokens).filter((r) => spaceId === undefined || r.spaceId === spaceId).map((r) => r.token))
          const keep = spaceId === undefined ? [] : tokens.filter((t) => !drop.has(t))
          return { status: 204, cookies: [cookie(keep)] }
        },
      },
    ]
  }
}
