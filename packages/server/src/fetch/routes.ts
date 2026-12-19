import { z } from 'zod'
import { HttpError, type RequestContext, type Route } from '../http/router.ts'
import { ProductImportError, type ProductImportService } from './service.ts'

/**
 * 상품 주소 가져오기 경로(M4-12). 가져온 것은 로그인한 사람의 가구 라이브러리(제안 초안과 라이브러리 사진)라 공간에 매이지 않는다.
 * 라이브러리 경로와 같이 signedIn 선언으로 등록되어 공통 요청 처리(Origin, 세션, 권한 선언)를 거친다.
 * - GET /api/library/import: 200 { enabled }. 앱이 '링크로 채우기'를 누르기 전에 꺼져 있는지 알린다(M4-12b)
 * - POST /api/library/import { url }: 200 { result }(가져올 수 없음도 200의 ok:false), 400 INVALID·INVALID_URL,
 *   429 RATE(scope, retryAfterMs)·BUSY, 503 IMPORT_DISABLED
 */
const body = z.strictObject({ url: z.string().min(1).max(2000) })

export function productImportRoutes(options: { imports: ProductImportService }): Route[] {
  return [
    {
      method: 'GET', path: '/api/library/import', access: { kind: 'signedIn' },
      handler(ctx: RequestContext) {
        if (ctx.principal.kind !== 'user') throw new HttpError(401, 'SIGNED_OUT')
        return { status: 200, json: { enabled: options.imports.enabled } }
      },
    },
    {
      method: 'POST', path: '/api/library/import', access: { kind: 'signedIn' },
      async handler(ctx: RequestContext) {
        if (ctx.principal.kind !== 'user') throw new HttpError(401, 'SIGNED_OUT')
        // 꺼져 있으면 본문을 읽기 전에 답한다.
        if (!options.imports.enabled) return { status: 503, json: { error: 'IMPORT_DISABLED' } }
        const parsed = body.safeParse(await ctx.json())
        if (!parsed.success) return { status: 400, json: { error: 'INVALID' } }
        try {
          return { status: 200, json: { result: await options.imports.importProduct(ctx.principal.userId, parsed.data.url) } }
        } catch (error) {
          if (error instanceof ProductImportError) return { status: error.status, json: { error: error.code, ...error.extra } }
          throw error
        }
      },
    },
  ]
}
