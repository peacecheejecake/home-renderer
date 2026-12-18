import { z } from 'zod'
import type { Principal } from '../access.ts'
import { readBody } from '../http/io.ts'
import { HttpError, type Reply, type RequestContext, type Route } from '../http/router.ts'
import { HASH, ImageError, LIBRARY_IMAGE_LIMITS, SPACE_IMAGE_LIMITS, type ImageLimits } from './format.ts'
import type { ImageOwner } from './records.ts'
import type { ImageService } from './service.ts'

/** 한 번에 주소를 받거나 붙일 수 있는 이미지 수 */
export const IMAGE_BATCH_LIMIT = 500

/**
 * 사용자마다 시간 창 안에 올릴 수 있는 바이트 수(계획 2.11: 업로드 용량을 제한한다).
 * 서버 하나라 메모리로 센다. 다시 시작하면 처음부터 센다.
 */
export class UploadBudget {
  readonly #used = new Map<string, { start: number; bytes: number }>()
  readonly bytes: number
  readonly windowMs: number
  readonly now: () => number

  constructor(bytes: number, windowMs: number, now: () => number = Date.now) {
    this.bytes = bytes
    this.windowMs = windowMs
    this.now = now
  }

  #entry(key: string) {
    const t = this.now()
    let entry = this.#used.get(key)
    if (!entry || t - entry.start >= this.windowMs) {
      if (this.#used.size > 10_000) for (const [k, v] of this.#used) if (t - v.start >= this.windowMs) this.#used.delete(k)
      entry = { start: t, bytes: 0 }
      this.#used.set(key, entry)
    }
    return entry
  }

  /** 세지 않고 이만큼 더 올릴 수 있는지만 본다. 본문을 받기 전에 거절할 때 쓴다. */
  fits(key: string, bytes: number): boolean {
    return this.#entry(key).bytes + bytes <= this.bytes
  }

  /** 이만큼 더 올려도 되면 세고 true */
  take(key: string, bytes: number): boolean {
    const entry = this.#entry(key)
    if (entry.bytes + bytes > this.bytes) return false
    entry.bytes += bytes
    return true
  }
}

/**
 * 동시에 받는 업로드 수. 업로드 하나를 끝까지 메모리에 모은 뒤 검사하므로(최대 20MB) 동시 요청 수로 메모리를 묶는다.
 * 시간당 용량(UploadBudget)은 받은 뒤에 세므로 동시 요청을 막지 못한다.
 */
export class UploadSlots {
  readonly #byUser = new Map<string, number>()
  #total = 0
  readonly perUser: number
  readonly total: number

  constructor(perUser: number, total: number) {
    this.perUser = perUser
    this.total = total
  }

  /** 자리가 있으면 잡고 놓는 함수를 돌려준다. 없으면 null */
  acquire(key: string): (() => void) | null {
    const mine = this.#byUser.get(key) ?? 0
    if (mine >= this.perUser || this.#total >= this.total) return null
    this.#byUser.set(key, mine + 1)
    this.#total++
    let released = false
    return () => {
      if (released) return
      released = true
      this.#total--
      const left = (this.#byUser.get(key) ?? 1) - 1
      if (left === 0) this.#byUser.delete(key)
      else this.#byUser.set(key, left)
    }
  }
}

export interface ImageRouteOptions {
  images: ImageService
  budget: UploadBudget
  /** 기본: 사람마다 3개, 서버 전체 16개 */
  slots?: UploadSlots
}

const idsInput = z.strictObject({ ids: z.array(z.string().max(200)).max(IMAGE_BATCH_LIMIT) })

const STATUS: Record<ImageError['code'], number> = {
  UNSUPPORTED_TYPE: 415, TYPE_MISMATCH: 415, CORRUPT: 400, METADATA: 422, TOO_LARGE: 413, HASH_MISMATCH: 400, PHOTO_DELETED: 409,
}

async function parseIds(ctx: RequestContext): Promise<string[]> {
  const result = idsInput.safeParse(await ctx.json())
  if (!result.success) throw new HttpError(400, 'INVALID')
  return result.data.ids
}

async function upload(ctx: RequestContext, options: Required<ImageRouteOptions>, owner: ImageOwner, limits: ImageLimits): Promise<Reply> {
  const release = options.slots.acquire(ctx.user!.id)
  if (!release) return { status: 429, json: { error: 'BUSY' } }
  try {
    return await receive(ctx, options, owner, limits)
  } finally {
    release()
  }
}

async function receive(ctx: RequestContext, options: Required<ImageRouteOptions>, owner: ImageOwner, limits: ImageLimits): Promise<Reply> {
  const userId = ctx.user!.id
  const declared = Number(ctx.req.headers['content-length'])
  if (Number.isFinite(declared) && !options.budget.fits(userId, declared)) return { status: 429, json: { error: 'RATE' } }
  // 끝까지 받은 뒤에 검사하고 저장한다. 받는 중에 끊기면 아무것도 남지 않아 같은 파일을 다시 올릴 수 있다(M3-6 기준 2).
  const bytes = await readBody(ctx.req, limits.maxBytes)
  if (bytes.length === 0) return { status: 400, json: { error: 'EMPTY' } }
  if (!options.budget.take(userId, bytes.length)) return { status: 429, json: { error: 'RATE' } }
  const hash = ctx.req.headers['x-image-sha256']
  try {
    const result = await options.images.upload(owner, bytes, limits, {
      ...(typeof ctx.req.headers['content-type'] === 'string' ? { type: ctx.req.headers['content-type'] } : {}),
      ...(typeof hash === 'string' ? { hash } : {}),
    })
    return {
      status: result.created ? 201 : 200,
      json: { id: result.id, type: result.type, size: result.size, width: result.width, height: result.height },
    }
  } catch (error) {
    if (error instanceof ImageError) return { status: STATUS[error.code], json: { error: error.code } }
    throw error
  }
}

/**
 * 이미지 파일 응답. 서명과 만료를 확인한 뒤 이 owner에 이어진 이미지만 보낸다.
 * 캐시: 공용 캐시에는 남기지 않고(private), 브라우저도 쓸 때마다 서버에 확인한다(no-cache, ETag).
 * 그래서 권한을 회수하면 다음 요청부터 거절된다(M3-6 기준 4). 확인만 하므로 같은 사진을 다시 받지는 않는다.
 */
async function serve(ctx: RequestContext, images: ImageService, owner: ImageOwner): Promise<Reply> {
  const hash = ctx.params.hash!
  if (!HASH.test(hash)) return { status: 404, json: { error: 'NOT_FOUND' } }
  const principal: Principal = ctx.principal
  const check = images.checkUrl(owner, hash, principal, ctx.url.searchParams)
  // 서명을 먼저 본다. 서명은 이 owner에 이어진 이미지에만 내주므로, 해시만 알아서는 있는지도 알 수 없다(M3-6 기준 3).
  if (check === 'invalid') return { status: 403, json: { error: 'BAD_SIGNATURE' } }
  if (check === 'expired') return { status: 403, json: { error: 'EXPIRED' } }
  const etag = `"${hash}"`
  if (owner.kind === 'space' && images.records.status(owner.spaceId, hash) === 'deleted') {
    return { status: 410, json: { error: 'DELETED' } }
  }
  if (ctx.req.headers['if-none-match'] === etag && images.records.linked(owner, hash)) {
    return { status: 304, headers: { etag, 'cache-control': 'private, no-cache' } }
  }
  const found = await images.read(owner, hash)
  if (!found) return { status: 404, json: { error: 'NOT_FOUND' } }
  return {
    status: 200,
    body: found.bytes,
    headers: {
      'content-type': found.record.type,
      'cache-control': 'private, no-cache',
      etag,
      // 주소를 직접 열어도 문서로 다뤄지지 않게 한다.
      'content-security-policy': "default-src 'none'; sandbox",
      'content-disposition': 'inline',
    },
  }
}

/** 주소 묶음. 이어지지 않은 id와 형식이 틀린 id는 똑같이 missing이다. */
function urls(images: ImageService, owner: ImageOwner, ids: string[], principal: Principal) {
  const result: Record<string, { status: 'ok'; url: string } | { status: 'deleted' | 'missing' }> = {}
  for (const id of ids) {
    const url = images.url(owner, id, principal)
    if (url) result[id] = { status: 'ok', url }
    else result[id] = { status: owner.kind === 'space' ? images.status(owner.spaceId, id) === 'deleted' ? 'deleted' : 'missing' : 'missing' }
  }
  return result
}

/** 공간 이미지와 라이브러리 사진의 경로(M3-6) */
export function imageRoutes(input: ImageRouteOptions): Route[] {
  const options: Required<ImageRouteOptions> = { slots: new UploadSlots(3, 16), ...input }
  const { images } = options
  const space = (ctx: RequestContext): ImageOwner => ({ kind: 'space', spaceId: ctx.params.spaceId! })
  const library = (ctx: RequestContext): ImageOwner => ({ kind: 'library', userId: ctx.user!.id })
  return [
    {
      // 본문은 이미지 바이트 그대로다. Content-Type은 image/png, image/jpeg, application/octet-stream 중 하나이고,
      // X-Image-SHA256에 앱이 구한 해시를 넣으면 서버의 해시와 비교한다.
      method: 'POST', path: '/api/spaces/:spaceId/images', access: { kind: 'space', action: 'edit' },
      handler: (ctx) => upload(ctx, options, space(ctx), SPACE_IMAGE_LIMITS),
    },
    {
      // 읽기 링크는 이 경로를 쓰지 못한다(viewImages). 링크가 고른 이미지의 주소는 커밋 응답에 함께 온다(M3-11).
      method: 'POST', path: '/api/spaces/:spaceId/images/urls', access: { kind: 'space', action: 'viewImages' },
      async handler(ctx) {
        return { status: 200, json: { images: urls(images, space(ctx), await parseIds(ctx), ctx.principal) } }
      },
    },
    {
      // 가구를 놓을 때 사본의 사진을 공간에 잇는다. 내 라이브러리에 있는 사진만 이어진다.
      method: 'POST', path: '/api/spaces/:spaceId/images/attach', access: { kind: 'space', action: 'edit' },
      async handler(ctx) {
        return { status: 200, json: { attached: images.attach(ctx.params.spaceId!, ctx.user!.id, await parseIds(ctx)) } }
      },
    },
    {
      method: 'GET', path: '/api/spaces/:spaceId/images/:hash', access: { kind: 'space', action: 'view' },
      handler: (ctx) => serve(ctx, images, space(ctx)),
    },
    {
      method: 'DELETE', path: '/api/spaces/:spaceId/images/:hash', access: { kind: 'space', action: 'purgeImage' },
      async handler(ctx) {
        const hash = ctx.params.hash!
        if (!HASH.test(hash) || !await images.purge(ctx.params.spaceId!, hash, ctx.user!.id)) {
          return { status: 404, json: { error: 'NOT_FOUND' } }
        }
        return { status: 204 }
      },
    },
    {
      // 지운 사진의 삭제 표시를 푼다. 그 뒤로는 같은 사진을 다시 올리거나 붙일 수 있다.
      method: 'DELETE', path: '/api/spaces/:spaceId/images/:hash/deleted', access: { kind: 'space', action: 'purgeImage' },
      handler(ctx) {
        const hash = ctx.params.hash!
        if (!HASH.test(hash) || !images.undelete(ctx.params.spaceId!, hash)) return { status: 404, json: { error: 'NOT_FOUND' } }
        return { status: 204 }
      },
    },
    {
      method: 'POST', path: '/api/library/images', access: { kind: 'signedIn' },
      handler: (ctx) => upload(ctx, options, library(ctx), LIBRARY_IMAGE_LIMITS),
    },
    {
      method: 'POST', path: '/api/library/images/urls', access: { kind: 'signedIn' },
      async handler(ctx) {
        return { status: 200, json: { images: urls(images, library(ctx), await parseIds(ctx), ctx.principal) } }
      },
    },
    {
      method: 'GET', path: '/api/library/images/:hash', access: { kind: 'signedIn' },
      handler: (ctx) => serve(ctx, images, library(ctx)),
    },
  ]
}
