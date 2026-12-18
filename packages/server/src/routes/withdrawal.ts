import { serializeCookie } from '../http/io.ts'
import type { Route } from '../http/router.ts'
import type { AppDeps } from './deps.ts'

/**
 * 탈퇴(A안, 2026-12-18 사용자 확정). 탈퇴하면 혼자 소유한 공간과 함께 유예(공간 삭제와 같은 기간) 뒤에 지운다.
 * 유예 안에 다시 로그인하면 탈퇴와 삭제 예약이 모두 취소되고, 앱은 GET /api/me/withdrawal의 notice로 그것을 알린다.
 */
export function withdrawalRoutes(deps: AppDeps): Route[] {
  const { store, connections, now, config, cookies } = deps
  return [
    {
      // 탈퇴 전 미리보기와 탈퇴 취소 안내
      method: 'GET', path: '/api/me/withdrawal', access: { kind: 'signedIn' },
      async handler(ctx) {
        const userId = ctx.user!.id
        const [preview, notice] = await Promise.all([store.withdrawalPreview(userId, now()), store.withdrawalNotice(userId)])
        return { status: 200, json: { preview, notice } }
      },
    },
    {
      // 탈퇴 취소 안내를 봤다
      method: 'DELETE', path: '/api/me/withdrawal/notice', access: { kind: 'signedIn' },
      async handler(ctx) {
        await store.dismissWithdrawalNotice(ctx.user!.id)
        return { status: 204 }
      },
    },
    {
      // 탈퇴(M3-5 기준 5, A안). 세션, 실시간 연결, 에이전트 토큰, 구성원 역할이 바로 끊기고 혼자 소유한 공간은 삭제가 예약된다.
      method: 'DELETE', path: '/api/me', access: { kind: 'signedIn' },
      async handler(ctx) {
        const user = ctx.user!
        const result = await store.requestWithdrawal(user.id, now())
        if (!result.ok) return { status: 404, json: { error: 'NOT_FOUND' } }
        connections.closeUser(user.id)
        // 삭제를 예약한 공간은 없는 공간처럼 보이므로 다른 구성원의 연결도 닫는다(공간을 휴지통에 넣을 때와 같다).
        // 방(RoomManager)은 닫지 않는다. 계정 경로는 방을 모르고, 연결이 모두 닫히면 방은 비어 idle로 닫힌다.
        // 닫기 전에 처리 줄에 들어와 있던 묶음은 그때 권한이 있던 사람의 편집이라 적용돼도 된다. 공간은 지우지 않고
        // 예약만 했으므로 탈퇴를 취소하면 그 편집도 그대로 남고, 유예가 끝나면 공간과 함께 지워진다.
        for (const spaceId of result.spaceIds) connections.closeSpace(spaceId)
        return {
          status: 200,
          json: { purgeAfter: result.purgeAfter, spaceIds: result.spaceIds },
          cookies: [serializeCookie(cookies.session, '', { secure: config.secureCookies, maxAge: 0 })],
        }
      },
    },
  ]
}
