import { z } from 'zod'
import { readBody } from '../http/io.ts'
import { HttpError, type RequestContext, type Route } from '../http/router.ts'
import type { AppDeps } from '../routes/deps.ts'
import type { AgentBatches } from './batches.ts'
import type { AgentDeps } from './host.ts'
import { MCP_PATH } from './mcp.ts'
import { AGENT_TOKEN_LIMITS, type AgentTokenStore } from './tokens.ts'

const BODY_LIMIT = 16 * 1024
const DAY = 24 * 60 * 60 * 1000
const id = z.string().min(1).max(100).regex(/^[\w-]+$/)
const plain = z.string().trim().min(1).max(AGENT_TOKEN_LIMITS.name).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u)

const createBody = z.strictObject({
  name: plain,
  homes: z.union([z.literal('all'), z.array(id).min(1).max(AGENT_TOKEN_LIMITS.homes)]),
  access: z.enum(['read', 'write']),
  photos: z.boolean(),
  library: z.enum(['none', 'read', 'write']),
  expiresInDays: z.number().int().min(1).max(AGENT_TOKEN_LIMITS.maxDays),
})

async function readJsonBody<T>(ctx: RequestContext, schema: z.ZodType<T>): Promise<T> {
  const type = (ctx.req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
  if (type !== 'application/json') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
  let data: unknown
  try {
    data = JSON.parse((await readBody(ctx.req, BODY_LIMIT)).toString('utf8'))
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'MALFORMED')
  }
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw new HttpError(422, 'INVALID')
  return parsed.data
}

/** 로그인한 사람만. 에이전트 토큰으로는 토큰을 만들거나 회수하지 못한다(기준 8). 토큰은 /mcp로만 들어오지만 한 번 더 막는다. */
function owner(ctx: RequestContext): string {
  if (ctx.principal.kind !== 'user' || ctx.principal.scope !== undefined || ctx.principal.agent) throw new HttpError(403, 'FORBIDDEN')
  return ctx.principal.userId
}

export interface AgentRouteOptions {
  tokens: AgentTokenStore
  batches: AgentBatches
  deps: AgentDeps
  /** 에이전트에게 알려 줄 서버 주소(설정의 publicOrigin) */
  publicOrigin: string
}

/**
 * 에이전트 토큰과 에이전트 묶음의 HTTP 경로(M3-16). 앱의 화면(M3-15)이 쓴다.
 * - POST /api/agent-tokens: 만든다. 비밀값은 이 응답에만 있다
 * - GET /api/agent-tokens: 내 토큰 목록(비밀값 없음)
 * - DELETE /api/agent-tokens/:tokenId: 회수한다. 다음 요청부터 막힌다
 * - GET /api/spaces/:spaceId/branches/:branchId/agent-batches: 에이전트 묶음(에이전트 이름, 바뀐 요소, 이전·새 값)
 * - POST /api/spaces/:spaceId/branches/:branchId/agent-batches/:batchId/undo: 묶음째 되돌린다. 그 뒤 사람이 고친 값은 남긴다
 */
export function agentRoutes(options: AgentRouteOptions) {
  const { tokens, batches, deps } = options
  return (app: AppDeps): Route[] => [
    {
      method: 'POST', path: '/api/agent-tokens', access: { kind: 'signedIn' },
      async handler(ctx) {
        const userId = owner(ctx)
        const body = await readJsonBody(ctx, createBody)
        let homes: 'all' | string[] = 'all'
        if (body.homes !== 'all') {
          homes = [...new Set(body.homes)]
          // 구성원이 아닌 집은 고를 수 없다. 없는 집과 같게 답한다.
          for (const spaceId of homes) if (await app.store.memberRole(spaceId, userId) === null) throw new HttpError(422, 'UNKNOWN_HOME')
        }
        const now = app.now()
        const made = tokens.create(userId, {
          name: body.name, homes, access: body.access, photos: body.photos, library: body.library, expiresAt: now + body.expiresInDays * DAY,
        }, now)
        if (!made) throw new HttpError(409, 'LIMIT')
        return { status: 201, json: { token: made.token, secret: made.secret, mcpUrl: `${options.publicOrigin}${MCP_PATH}` } }
      },
    },
    {
      method: 'GET', path: '/api/agent-tokens', access: { kind: 'signedIn' },
      handler(ctx) {
        return { status: 200, json: { tokens: tokens.list(owner(ctx)), mcpUrl: `${options.publicOrigin}${MCP_PATH}` } }
      },
    },
    {
      method: 'DELETE', path: '/api/agent-tokens/:tokenId', access: { kind: 'signedIn' },
      handler(ctx) {
        const ok = tokens.revoke(owner(ctx), ctx.params.tokenId!, app.now())
        return ok ? { status: 204 } : { status: 404, json: { error: 'NOT_FOUND' } }
      },
    },
    {
      method: 'GET', path: '/api/spaces/:spaceId/branches/:branchId/agent-batches', access: { kind: 'space', action: 'edit' },
      async handler(ctx) {
        const { spaceId, branchId } = ctx.params as { spaceId: string; branchId: string }
        const room = await deps.rooms.open(spaceId, branchId)
        if (!room) return { status: 404, json: { error: 'NOT_FOUND' } }
        const before = ctx.url.searchParams.get('before')
        const limit = ctx.url.searchParams.get('limit')
        const number = (v: string | null) => (v !== null && /^\d{1,15}$/.test(v) ? Number(v) : undefined)
        const list = batches.list(spaceId, branchId, {
          epoch: room.view.epoch,
          ...(number(before) !== undefined && { before: number(before)! }),
          ...(number(limit) !== undefined && { limit: number(limit)! }),
        })
        return { status: 200, json: { batches: list } }
      },
    },
    {
      method: 'POST', path: '/api/spaces/:spaceId/branches/:branchId/agent-batches/:batchId/undo', access: { kind: 'space', action: 'edit' },
      async handler(ctx) {
        const { spaceId, branchId, batchId } = ctx.params as { spaceId: string; branchId: string; batchId: string }
        const userId = owner(ctx)
        const record = batches.find(spaceId, branchId, batchId)
        if (!record) return { status: 404, json: { error: 'NOT_FOUND' } }
        // 토큰의 주인이나 공간의 소유자만 되돌린다. 다른 쓰기 권한자는 그 값을 직접 고친다.
        if (record.userId !== userId && ctx.role !== 'owner') return { status: 403, json: { error: 'FORBIDDEN' } }
        const room = await deps.rooms.open(spaceId, branchId)
        if (!room) return { status: 404, json: { error: 'NOT_FOUND' } }
        const outcome = await batches.undo(room, record, {
          userId, actor: { type: 'user' }, clientId: `server:agent-undo:${userId}`,
          label: `되돌리기: ${record.confirm.label}`.slice(0, 120),
        })
        if (!outcome.ok) {
          const status = outcome.code === 'NOT_FOUND' ? 404 : 409
          return { status, json: { error: outcome.code } }
        }
        return { status: 200, json: { applied: outcome.applied, seq: outcome.seq, notes: outcome.notes } }
      },
    },
  ]
}
