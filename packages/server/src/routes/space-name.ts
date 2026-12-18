import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { HttpError, type RequestContext, type Route } from '../http/router.ts'
import { SPACE_LIMITS } from './spaces.ts'

// 줄바꿈이나 제어 문자가 있으면 목록에서 다른 이름처럼 보인다.
const nameInput = z.strictObject({
  name: z.string().trim().min(1).max(SPACE_LIMITS.name).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u),
})

async function parse<T>(ctx: RequestContext, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await ctx.json())
  if (!result.success) throw new HttpError(400, 'INVALID')
  return result.data
}

/**
 * 서버 집(공간)의 이름 바꾸기(M3-15). 쓰기 권한자가 한다. 에이전트의 rename_home(M3-16)과 같은 권한('edit')이다.
 * 판정은 권한 선언(access)으로 authorize가 한다. 그래서 읽기 링크와 읽기 권한자는 403, 볼 수 없는 공간은 404다.
 * 이름은 장면이 아니라 공간의 자료라 커밋과 실행 취소에 들지 않는다.
 */
export function spaceNameRoutes(options: { db: DatabaseSync }): Route[] {
  const update = options.db.prepare('UPDATE spaces SET name = ? WHERE id = ?')
  return [
    {
      method: 'PATCH', path: '/api/spaces/:spaceId', access: { kind: 'space', action: 'edit' },
      async handler(ctx) {
        const { name } = await parse(ctx, nameInput)
        const spaceId = ctx.params.spaceId!
        if (Number(update.run(name, spaceId).changes) === 0) return { status: 404, json: { error: 'NOT_FOUND' } }
        return { status: 200, json: { id: spaceId, name } }
      },
    },
  ]
}
