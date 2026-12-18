import { HISTORY_LIMITS, HistoryError, type Author, type Commit } from '@home-renderer/history/core'
import { z } from 'zod'
import { HttpError, type Reply, type RequestContext, type Route } from '../http/router.ts'
import type { RoomManager } from '../rooms/manager.ts'
import type { AppDeps } from '../routes/deps.ts'
import type { HistoryService } from './service.ts'
import type { SpaceTrash } from './trash.ts'

export interface HistoryRouteOptions {
  history: HistoryService
  trash: SpaceTrash
  rooms: RoomManager
  /**
   * 읽기 링크로 커밋을 볼 때의 응답(M3-11 linkCommitView). 사진, 평면도 배경 등 링크가 고르지 않은 것을 뺀다.
   * 없으면 읽기 링크의 커밋 요청은 403이다(빼지 못한 장면을 보내지 않는다).
   */
  linkView?: (ctx: RequestContext, found: { commit: Commit; scene: unknown }) => Promise<Reply> | Reply
}

/** 경로 변수와 같은 id 형식(router의 PARAM). 본문으로 받는 id도 같게 본다. */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
/** 클라이언트가 만드는 요청 id. 다시 보낸 요청을 알아보는 데만 쓴다. */
const requestId = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/)
// 길이와 형식은 history의 검사(messageProblem, branchNameProblem)가 이유와 함께 거절한다. 여기서는 본문이 끝없이 크지 않게만 막는다.
const message = z.string().max(HISTORY_LIMITS.message * 4)
const target = z.strictObject({ commitId: id, branchId: id })

const createBranchInput = z.strictObject({ name: z.string().max(HISTORY_LIMITS.branchName * 4), from: id, requestId })
const commitInput = z.strictObject({ message, requestId })
const previewInput = z.strictObject({ target, message: message.optional() })
const revertInput = z.strictObject({ target, expectedHead: id.nullable(), message: message.optional(), requestId })

async function parse<T>(ctx: RequestContext, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await ctx.json())
  if (!result.success) throw new HttpError(400, 'INVALID')
  return result.data
}

const authorOf = (ctx: RequestContext): Author => ({ userId: ctx.user!.id, name: ctx.user!.name })

/** 읽기 링크에 보내는 작성자. 링크 방문자에게는 사용자 id를 보내지 않고 이름과 에이전트 이름만 보낸다. */
export type LinkAuthor = Omit<Author, 'userId'>
export const linkAuthor = (author: Author): LinkAuthor =>
  ({ name: author.name, ...(author.agent !== undefined && { agent: author.agent }) })

/** 읽기 링크에 보내는 커밋. 작성자와 공동 작성자의 사용자 id를 뺀다. */
export const linkCommit = (commit: Commit) =>
  ({ ...commit, author: linkAuthor(commit.author), coAuthors: commit.coAuthors.map(linkAuthor) })

const STATUS: Record<HistoryError['code'], number> = { NOT_FOUND: 404, CONFLICT: 409, INVALID: 422, DUPLICATE: 409 }

/** HistoryError를 응답으로 바꾼다. CONFLICT에는 지금 브랜치를 붙여 다시 확인받게 한다(M3-10 기준 5). */
async function guarded(ctx: RequestContext, history: HistoryService, fn: () => Promise<Reply>): Promise<Reply> {
  try {
    return await fn()
  } catch (error) {
    if (!(error instanceof HistoryError)) throw error
    const json: Record<string, unknown> = { error: error.code, message: error.message }
    const branchId = ctx.params.branchId
    if (error.code === 'CONFLICT' && branchId) {
      const branch = await history.stores.forSpace(ctx.params.spaceId!).getBranch(branchId)
      if (branch) json.branch = branch
    }
    return { status: STATUS[error.code], json }
  }
}

/**
 * 이력 경로(M3-10). 커밋을 고치거나 지우는 경로는 없다(기준 7). 공간 삭제만 휴지통으로 보내며 유예 안에 복구할 수 있다.
 * 브랜치 경로의 :branchId는 실시간 경로(/branches/:branchId/live)와 같은 id다.
 */
export function historyRoutes(options: HistoryRouteOptions): (deps: AppDeps) => Route[] {
  const { history, trash, rooms } = options
  return (deps) => [
    {
      method: 'GET', path: '/api/spaces/:spaceId/branches', access: { kind: 'space', action: 'viewHistory' },
      async handler(ctx) {
        const branches = await history.listBranches(ctx.params.spaceId!)
        if (!ctx.link) return { status: 200, json: { branches } }
        return { status: 200, json: { branches: branches.map((b) => ({ ...b, createdBy: b.createdBy && linkAuthor(b.createdBy) })) } }
      },
    },
    {
      method: 'POST', path: '/api/spaces/:spaceId/branches', access: { kind: 'space', action: 'createBranch' },
      async handler(ctx) {
        const input = await parse(ctx, createBranchInput)
        return guarded(ctx, history, async () =>
          ({ status: 201, json: { branch: await history.createBranch(ctx.params.spaceId!, input, authorOf(ctx)) } }))
      },
    },
    {
      method: 'DELETE', path: '/api/spaces/:spaceId/branches/:branchId', access: { kind: 'space', action: 'deleteBranch' },
      async handler(ctx) {
        return guarded(ctx, history, async () =>
          ({ status: 200, json: await history.deleteBranch(ctx.params.spaceId!, ctx.params.branchId!) }))
      },
    },
    {
      // 커밋 목록. from(커밋 id)부터 첫 부모를 따라 최신 순으로 limit개(1~200). 다음 쪽은 응답의 next로 부른다.
      method: 'GET', path: '/api/spaces/:spaceId/commits', access: { kind: 'space', action: 'viewHistory' },
      async handler(ctx) {
        const from = id.safeParse(ctx.url.searchParams.get('from'))
        const limitText = ctx.url.searchParams.get('limit') ?? '50'
        if (!from.success || !/^\d{1,4}$/.test(limitText)) return { status: 400, json: { error: 'INVALID' } }
        const page = await history.listCommits(ctx.params.spaceId!, from.data, Number(limitText))
        return { status: 200, json: ctx.link ? { ...page, commits: page.commits.map(linkCommit) } : page }
      },
    },
    {
      // 커밋과 저장된 장면 원본. 옛 스키마는 앱이 readStoredScene으로 바꿔 읽는다.
      method: 'GET', path: '/api/spaces/:spaceId/commits/:commitId', access: { kind: 'space', action: 'viewHistory' },
      async handler(ctx) {
        const found = await history.getCommit(ctx.params.spaceId!, ctx.params.commitId!)
        if (!found) return { status: 404, json: { error: 'NOT_FOUND' } }
        if (ctx.link) return options.linkView ? options.linkView(ctx, found) : { status: 403, json: { error: 'FORBIDDEN' } }
        return { status: 200, json: found }
      },
    },
    {
      method: 'POST', path: '/api/spaces/:spaceId/branches/:branchId/commits', access: { kind: 'space', action: 'commit' },
      async handler(ctx) {
        const input = await parse(ctx, commitInput)
        return guarded(ctx, history, async () => {
          const result = await history.commit(ctx.params.spaceId!, ctx.params.branchId!, { ...input, author: authorOf(ctx) })
          return { status: result.status === 'created' && !('recalled' in result) ? 201 : 200, json: result }
        })
      },
    },
    {
      method: 'POST', path: '/api/spaces/:spaceId/branches/:branchId/revert/preview', access: { kind: 'space', action: 'revert' },
      async handler(ctx) {
        const input = await parse(ctx, previewInput)
        return guarded(ctx, history, async () => ({
          status: 200,
          json: await history.previewRevert(ctx.params.spaceId!, ctx.params.branchId!, {
            target: input.target, author: authorOf(ctx), ...(input.message !== undefined && { message: input.message }),
          }),
        }))
      },
    },
    {
      method: 'POST', path: '/api/spaces/:spaceId/branches/:branchId/revert', access: { kind: 'space', action: 'revert' },
      async handler(ctx) {
        const input = await parse(ctx, revertInput)
        return guarded(ctx, history, async () => ({
          status: 200,
          json: await history.revert(ctx.params.spaceId!, ctx.params.branchId!, {
            target: input.target, expectedHead: input.expectedHead, requestId: input.requestId, author: authorOf(ctx),
            ...(input.message !== undefined && { message: input.message }),
          }),
        }))
      },
    },
    {
      // 공간을 휴지통에 넣는다. 접속자의 연결은 바로 닫힌다. 유예 기간(purgeAfter) 안에 복구할 수 있다.
      method: 'DELETE', path: '/api/spaces/:spaceId', access: { kind: 'space', action: 'deleteSpace' },
      async handler(ctx) {
        const spaceId = ctx.params.spaceId!
        const members = await deps.store.listMembers(spaceId)
        const { purgeAfter } = trash.trash(spaceId, ctx.user!.id)
        await rooms.closeSpace(spaceId, 'FORBIDDEN')
        for (const m of members) deps.connections.closeMember(spaceId, m.userId)
        return { status: 200, json: { purgeAfter } }
      },
    },
    {
      method: 'GET', path: '/api/trash', access: { kind: 'signedIn' },
      handler(ctx) {
        return { status: 200, json: { spaces: trash.list(ctx.user!.id) } }
      },
    },
    {
      // 휴지통의 공간을 되살린다. 그 공간의 소유자만. 아니거나 없거나 유예가 지났으면 모두 404다.
      method: 'POST', path: '/api/trash/:spaceId/restore', access: { kind: 'signedIn' },
      handler(ctx) {
        if (!trash.restore(ctx.params.spaceId!, ctx.user!.id)) return { status: 404, json: { error: 'NOT_FOUND' } }
        return { status: 204 }
      },
    },
  ]
}
