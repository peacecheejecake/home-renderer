import { z } from 'zod'
import { BIG_BODY_TIMING, BodySlots, readBody, type BodyTiming } from '../http/io.ts'
import { HttpError, type Reply, type RequestContext, type Route } from '../http/router.ts'
import { ImageError, inspectImage, SPACE_IMAGE_LIMITS } from '../images/format.ts'
import { UploadBudget } from '../images/routes.ts'
import type { DiskGate } from '../ops/disk.ts'
import { AiRequestError, type AiJobInput, type AiService } from './service.ts'

/**
 * AI 작업 경로(M4-3, 계획 2.1). 모두 로그인한 사람의 경로다. 공간 이미지를 쓰는 작업은 처리기가 그 공간의 'edit' 권한을
 * authorize로 확인한다(본문의 공간 id라 경로 선언으로는 할 수 없다). 다른 사람의 작업과 입력은 없는 것과 같다(404).
 * - POST /api/ai/inputs: 이 기기의 집의 분석 입력 올리기. 본문은 이미지 바이트(M3-6 이미지 검사를 그대로 쓴다)
 * - DELETE /api/ai/inputs/:inputId: 쓰지 않은 입력 지우기
 * - POST /api/ai/estimate: 예상 비용(최대·보통)과 재사용 여부, 이번 달 남은 금액
 * - POST /api/ai/jobs: 작업 만들기. 같은 입력의 결과가 있으면 200과 끝난 작업, 아니면 202
 * - GET /api/ai/jobs, GET /api/ai/jobs/:jobId: 내 작업
 * - DELETE /api/ai/jobs/:jobId: 취소
 * - GET /api/ai/usage: 쓸 수 있는지(status)와 이번 달 사용량
 */
export interface AiRouteOptions {
  ai: AiService
  /** 디스크가 부족하면 입력을 받지 않는다(507, M3-17) */
  disk?: DiskGate
  /** 입력 업로드의 동시 수. 기본 사람마다 2, 서버 전체 4 */
  slots?: BodySlots
  /** 사람마다 한 시간에 올릴 수 있는 바이트. 기본 200MB */
  budget?: UploadBudget
  bodyTiming?: BodyTiming
}

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const jobInput = z.strictObject({
  feature: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('space'), spaceId: id, images: z.array(z.string().max(200)).min(1).max(20) }),
    // 이미지 없이 글만 보내는 기능(상품 페이지 글 PAGE)은 입력이 없다. 이미지 수는 기능마다 다시 본다(IMAGE_COUNT).
    z.strictObject({ kind: z.literal('upload'), inputs: z.array(id).max(20) }),
  ]),
  options: z.unknown().optional(),
  rerun: z.boolean().optional(),
})

const IMAGE_STATUS: Record<ImageError['code'], number> = {
  UNSUPPORTED_TYPE: 415, TYPE_MISMATCH: 415, CORRUPT: 400, METADATA: 422, TOO_LARGE: 413, HASH_MISMATCH: 400, PHOTO_DELETED: 409,
}

const ALWAYS: DiskGate = { allowsUploads: () => true }

function userOf(ctx: RequestContext) {
  if (ctx.principal.kind !== 'user') throw new HttpError(401, 'SIGNED_OUT')
  return ctx.principal
}

async function handle(fn: () => Promise<Reply> | Reply): Promise<Reply> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof AiRequestError) return { status: error.status, json: { error: error.code, ...error.extra } }
    throw error
  }
}

async function parseJob(ctx: RequestContext): Promise<AiJobInput> {
  const result = jobInput.safeParse(await ctx.json())
  if (!result.success) throw new HttpError(400, 'INVALID')
  return result.data as AiJobInput
}

export function aiRoutes(options: AiRouteOptions): Route[] {
  const { ai } = options
  const disk = options.disk ?? ALWAYS
  const slots = options.slots ?? new BodySlots(2, 4)
  const budget = options.budget ?? new UploadBudget(200 * 1024 * 1024, 60 * 60 * 1000)
  const timing = options.bodyTiming ?? BIG_BODY_TIMING
  const signedIn = { kind: 'signedIn' } as const

  async function upload(ctx: RequestContext): Promise<Reply> {
    const userId = userOf(ctx).userId
    ai.checkInputSlot(userId)
    if (!disk.allowsUploads()) return { status: 507, json: { error: 'DISK_FULL' } }
    const release = slots.acquire(userId)
    if (!release) return { status: 429, json: { error: 'BUSY' } }
    try {
      const declared = Number(ctx.req.headers['content-length'])
      if (Number.isFinite(declared) && !budget.fits(userId, declared)) return { status: 429, json: { error: 'RATE' } }
      const bytes = await readBody(ctx.req, SPACE_IMAGE_LIMITS.maxBytes, timing)
      if (bytes.length === 0) return { status: 400, json: { error: 'EMPTY' } }
      if (!budget.take(userId, bytes.length)) return { status: 429, json: { error: 'RATE' } }
      const hash = ctx.req.headers['x-image-sha256']
      let image
      try {
        // 공간 이미지와 같은 검사(형식, 메타데이터 거절, 크기). 이 기기의 집 이미지도 앱이 같은 규칙으로 만든다.
        image = inspectImage(bytes, SPACE_IMAGE_LIMITS, {
          ...(typeof ctx.req.headers['content-type'] === 'string' ? { type: ctx.req.headers['content-type'] } : {}),
          ...(typeof hash === 'string' ? { hash } : {}),
        })
      } catch (error) {
        if (error instanceof ImageError) return { status: IMAGE_STATUS[error.code], json: { error: error.code } }
        throw error
      }
      // 검사와 저장 사이에 다른 요청이 자리를 채웠을 수 있어 한 번 더 본다.
      ai.checkInputSlot(userId)
      const saved = await ai.saveInput(userId, bytes, image)
      return { status: 201, json: { id: saved.id, hash: image.hash, type: image.type, size: image.size, width: image.width, height: image.height } }
    } finally {
      release()
    }
  }

  return [
    { method: 'POST', path: '/api/ai/inputs', access: signedIn, handler: (ctx) => handle(() => upload(ctx)) },
    {
      method: 'DELETE', path: '/api/ai/inputs/:inputId', access: signedIn,
      handler: (ctx) => handle(async () => (await ai.deleteInput(userOf(ctx).userId, ctx.params.inputId!))
        ? { status: 204 } : { status: 404, json: { error: 'NOT_FOUND' } }),
    },
    {
      method: 'POST', path: '/api/ai/estimate', access: signedIn,
      handler: (ctx) => handle(async () => ({ status: 200, json: await ai.estimate(userOf(ctx), await parseJob(ctx)) })),
    },
    {
      method: 'POST', path: '/api/ai/jobs', access: signedIn,
      handler: (ctx) => handle(async () => {
        const created = await ai.create(userOf(ctx), await parseJob(ctx))
        return { status: created.reused ? 200 : 202, json: { job: created.job } }
      }),
    },
    {
      method: 'GET', path: '/api/ai/jobs', access: signedIn,
      handler: (ctx) => ({ status: 200, json: { jobs: ai.list(userOf(ctx).userId) } }),
    },
    {
      method: 'GET', path: '/api/ai/jobs/:jobId', access: signedIn,
      handler(ctx) {
        const job = ai.get(userOf(ctx).userId, ctx.params.jobId!)
        return job ? { status: 200, json: { job } } : { status: 404, json: { error: 'NOT_FOUND' } }
      },
    },
    {
      method: 'DELETE', path: '/api/ai/jobs/:jobId', access: signedIn,
      async handler(ctx) {
        const job = await ai.cancel(userOf(ctx).userId, ctx.params.jobId!)
        return job ? { status: 200, json: { job } } : { status: 404, json: { error: 'NOT_FOUND' } }
      },
    },
    {
      method: 'GET', path: '/api/ai/usage', access: signedIn,
      handler: (ctx) => ({ status: 200, json: ai.usage(userOf(ctx).userId) }),
    },
  ]
}
