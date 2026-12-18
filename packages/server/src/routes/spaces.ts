import { allows, ROLES, type Role } from '@home-renderer/sharing'
import { z } from 'zod'
import { directLocal } from '../http/io.ts'
import { HttpError, type RequestContext, type Route } from '../http/router.ts'
import type { MemberChange } from '../store.ts'
import type { AppDeps } from './deps.ts'
import { withdrawalRoutes } from './withdrawal.ts'

export const SPACE_LIMITS = {
  /** 공간 이름의 최대 글자 수 */
  name: 100,
} as const

/**
 * 공간 이름. 만들기, 이름 바꾸기, 집 옮기기가 함께 쓴다.
 * 줄바꿈이나 제어 문자, 글의 방향을 바꾸는 문자(U+202A~202E, U+2066~2069, U+200E·200F, U+061C)가 있으면
 * 목록에서 다른 이름처럼 보이거나 뒤의 글자 순서가 뒤집혀 보인다.
 */
export const spaceName = z.string().trim().min(1).max(SPACE_LIMITS.name)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]*$/u)

const spaceInput = z.strictObject({ name: spaceName })
const roleInput = z.strictObject({ role: z.enum(ROLES) })

async function parse<T>(ctx: RequestContext, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await ctx.json())
  if (!result.success) throw new HttpError(400, 'INVALID')
  return result.data
}

const memberReply = (result: MemberChange, ok: () => void) => {
  if (result === 'NOT_FOUND') return { status: 404, json: { error: 'NOT_FOUND' } }
  if (result === 'LAST_OWNER') return { status: 409, json: { error: 'LAST_OWNER' } }
  ok()
  return { status: 204 }
}

export function accountRoutes(deps: AppDeps): Route[] {
  const { store, connections, now } = deps
  return [
    {
      method: 'GET', path: '/api/health', access: { kind: 'public' },
      // 바깥에는 살아 있는지만 답한다. release id와 알림 코드는 배포의 건강 확인처럼 이 기기 안에서 바로 부른 요청에만 보인다(M3-17).
      handler: (ctx) => ({ status: 200, json: directLocal(ctx.req) ? { ok: true, ...deps.health?.() } : { ok: true } }),
    },
    {
      method: 'GET', path: '/api/me', access: { kind: 'signedIn' },
      handler(ctx) {
        const user = ctx.user!
        return { status: 200, json: { id: user.id, name: user.name, email: user.email } }
      },
    },
    ...withdrawalRoutes(deps),
    {
      method: 'GET', path: '/api/spaces', access: { kind: 'signedIn' },
      async handler(ctx) {
        const spaces = await store.listSpaces(ctx.user!.id)
        return { status: 200, json: { spaces: spaces.map(({ id, name, role, createdAt }) => ({ id, name, role, createdAt })) } }
      },
    },
    {
      method: 'POST', path: '/api/spaces', access: { kind: 'signedIn' },
      async handler(ctx) {
        const { name } = await parse(ctx, spaceInput)
        const space = await store.createSpace({ name, ownerId: ctx.user!.id, now: now() })
        return { status: 201, json: { id: space.id, name: space.name, role: 'owner', createdAt: space.createdAt } }
      },
    },
    {
      method: 'GET', path: '/api/spaces/:spaceId', access: { kind: 'space', action: 'view' },
      async handler(ctx) {
        const space = await store.getSpace(ctx.params.spaceId!)
        if (!space) return { status: 404, json: { error: 'NOT_FOUND' } }
        return { status: 200, json: { id: space.id, name: space.name, role: ctx.role, createdAt: space.createdAt } }
      },
    },
    {
      method: 'GET', path: '/api/spaces/:spaceId/members', access: { kind: 'space', action: 'viewMembers' },
      async handler(ctx) {
        const members = await store.listMembers(ctx.params.spaceId!)
        // 이메일은 공유를 관리하는 소유자에게만 보인다.
        const withEmail = allows(ctx.role, 'manageSharing')
        return {
          status: 200,
          json: {
            members: members.map((m) => ({
              userId: m.userId, name: m.name, role: m.role, joinedAt: m.joinedAt, ...(withEmail ? { email: m.email } : {}),
              // 탈퇴 유예 중인 사람. 역할이 없고 유예가 끝나면 빠진다. 다시 로그인하면 돌아온다.
              ...(m.withdrawing ? { withdrawing: true } : {}),
            })),
          },
        }
      },
    },
    {
      method: 'PATCH', path: '/api/spaces/:spaceId/members/:userId', access: { kind: 'space', action: 'manageSharing' },
      async handler(ctx) {
        const { role } = await parse(ctx, roleInput)
        const spaceId = ctx.params.spaceId!
        const userId = ctx.params.userId!
        return memberReply(await store.setMemberRole(spaceId, userId, role as Role), () => {
          // 실시간 연결은 편집 권한의 근거로 열렸다. 그 권한이 없어지면 바로 닫는다(RT-6).
          if (!allows(role, 'edit')) connections.closeMember(spaceId, userId)
        })
      },
    },
    {
      method: 'DELETE', path: '/api/spaces/:spaceId/members/:userId', access: { kind: 'space', action: 'manageSharing' },
      async handler(ctx) {
        const spaceId = ctx.params.spaceId!
        const userId = ctx.params.userId!
        // 내보내기는 회수다. 공유가 있으면 같은 쓰기 링크로 다시 들어오지 못하게 함께 막는다(M3-11 기준 5).
        const remove = () => store.removeMember(spaceId, userId)
        const result = deps.sharing ? await deps.sharing.revokeMember(spaceId, userId, ctx.user!.id, remove) : await remove()
        return memberReply(result, () => connections.closeMember(spaceId, userId))
      },
    },
    {
      // 스스로 나가기. 마지막 소유자는 나갈 수 없다(M3-5 기준 5).
      method: 'POST', path: '/api/spaces/:spaceId/leave', access: { kind: 'space', action: 'view' },
      async handler(ctx) {
        if (ctx.principal.kind !== 'user') return { status: 404, json: { error: 'NOT_FOUND' } }
        const spaceId = ctx.params.spaceId!
        const userId = ctx.principal.userId
        return memberReply(await store.removeMember(spaceId, userId), () => connections.closeMember(spaceId, userId))
      },
    },
  ]
}
