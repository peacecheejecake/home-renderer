import { HISTORY_LIMITS, HistoryError, type Author, type Commit, type MergeChoice } from '@home-renderer/history/core'
import { z } from 'zod'
import { BIG_BODY_SLOTS, BIG_BODY_TIMING, BODY_LIMIT, BodySlots, readBody } from '../http/io.ts'
import { HttpError, type Reply, type RequestContext, type Route } from '../http/router.ts'
import type { RoomManager } from '../rooms/manager.ts'
import type { AppDeps } from '../routes/deps.ts'
import { MergeRunnerError } from './merge-runner.ts'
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
  /**
   * 병합 경로의 큰 본문(BODY_LIMIT 넘게, 또는 크기를 밝히지 않은 본문)을 동시에 받는 자리. 본문과 읽은 지정은 처리가 끝날 때까지
   * 메모리에 있으므로 자리도 끝까지 잡는다. 기본은 이 경로들만의 BIG_BODY_SLOTS 크기다(옮기기·메모 가져오기와 따로 센다).
   */
  mergeSlots?: BodySlots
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

/**
 * 병합 요청 본문의 한도(byte). 충돌 지정에는 그때 본 양쪽 값이 들어 있어(삭제 충돌은 요소 전체) 기본 한도(16KB)보다 크다.
 * 실시간 연결의 메시지 한도(ROOM_LIMITS.maxMessageBytes)와 같게 둔다.
 */
export const MERGE_BODY_BYTES = 4 * 1024 * 1024
/** 충돌 지정(history MergeChoice). 값의 모양은 다시 계산한 계획과 비교만 하므로 여기서는 크기만 묶는다. */
const mergeChoice = z.strictObject({
  key: z.string().max(1000),
  side: z.enum(['ours', 'theirs']),
  seen: z.strictObject({
    items: z.array(z.strictObject({ kind: z.string().max(40), id, fields: z.array(z.string().max(200)).max(100).nullable() })).max(5000),
    ours: z.array(z.unknown()).max(5000),
    theirs: z.array(z.unknown()).max(5000),
  }),
})
const choices = z.array(mergeChoice).max(10_000)
const mergePreviewInput = z.strictObject({ source: z.strictObject({ branchId: id, commitId: id.optional() }), choices: choices.optional() })
const mergeInput = z.strictObject({
  source: z.strictObject({ branchId: id }), sourceHead: id, expectedHead: id.nullable(), choices, message: message.optional(), requestId,
})

/**
 * 병합 본문을 읽고 fn을 부른다. 크기를 밝힌 작은 본문(BODY_LIMIT 이하)은 자리 없이 그 한도로 읽고,
 * 그 밖은 자리를 잡아 MERGE_BODY_BYTES까지 읽는다. 자리가 없으면 본문을 읽지 않고 429다.
 */
async function withMergeBody<T>(ctx: RequestContext, slots: BodySlots, schema: z.ZodType<T>, fn: (input: T) => Promise<Reply>): Promise<Reply> {
  const declared = Number(ctx.req.headers['content-length'])
  const small = ctx.req.headers['content-length'] !== undefined && Number.isFinite(declared) && declared <= BODY_LIMIT
  const release = small ? () => {} : slots.acquire(ctx.user!.id)
  if (!release) return { status: 429, json: { error: 'BUSY' } }
  try {
    return await fn(await parseBig(ctx, schema, small ? BODY_LIMIT : MERGE_BODY_BYTES))
  } finally {
    release()
  }
}

/** 큰 본문을 읽는다(병합). 형식이 틀리면 400 */
async function parseBig<T>(ctx: RequestContext, schema: z.ZodType<T>, limit: number): Promise<T> {
  if ((ctx.req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
  }
  const body = await readBody(ctx.req, limit, BIG_BODY_TIMING)
  let value: unknown
  try {
    value = JSON.parse(body.toString('utf8'))
  } catch {
    throw new HttpError(400, 'MALFORMED')
  }
  const result = schema.safeParse(value)
  if (!result.success) throw new HttpError(400, 'INVALID')
  return result.data
}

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
    // 병합 계산이 밀렸거나 한도 안에 끝나지 않았다(M5-6). 아무것도 바뀌지 않았으므로 잠시 뒤 다시 할 수 있다.
    if (error instanceof MergeRunnerError) return { status: 503, json: { error: error.code, message: error.message } }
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
  const mergeSlots = options.mergeSlots ?? new BodySlots(BIG_BODY_SLOTS.perUser, BIG_BODY_SLOTS.total)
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
      // 병합 미리보기(M5-6). :branchId가 받는 브랜치다. 받는 쪽 작업본을 보므로 쓰기 권한자만 한다.
      method: 'POST', path: '/api/spaces/:spaceId/branches/:branchId/merge/preview', access: { kind: 'space', action: 'merge' },
      handler(ctx) {
        return withMergeBody(ctx, mergeSlots, mergePreviewInput, (input) => guarded(ctx, history, async () => ({
          status: 200,
          json: await history.previewMerge(ctx.params.spaceId!, ctx.params.branchId!, {
            source: { branchId: input.source.branchId, ...(input.source.commitId !== undefined && { commitId: input.source.commitId }) },
            choices: (input.choices ?? []) as MergeChoice[],
          }),
        })))
      },
    },
    {
      // 병합(M5-6). 새 병합은 201, 다시 보낸 요청과 이미 병합된 경우는 200, 다시 확인할 것은 409(새 미리보기 preview를 붙인다).
      method: 'POST', path: '/api/spaces/:spaceId/branches/:branchId/merge', access: { kind: 'space', action: 'merge' },
      handler(ctx) {
        return withMergeBody(ctx, mergeSlots, mergeInput, (input) => guarded(ctx, history, async () => {
          const result = await history.merge(ctx.params.spaceId!, ctx.params.branchId!, {
            source: input.source, sourceHead: input.sourceHead, expectedHead: input.expectedHead, choices: input.choices as MergeChoice[],
            requestId: input.requestId, author: authorOf(ctx), ...(input.message !== undefined && { message: input.message }),
          })
          if (result.status === 'conflict') {
            return {
              status: 409,
              json: { error: 'CONFLICT', reason: result.reason, branch: result.preview.branch, preview: result.preview },
            }
          }
          return { status: result.status === 'done' && !result.recalled ? 201 : 200, json: result }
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
