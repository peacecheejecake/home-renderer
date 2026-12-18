import type { Route } from '../http/router.ts'

/**
 * 로그인 상태(M3-13). 로그인하지 않았어도 200으로 답한다. 앱은 첫 화면마다 이것을 묻는데,
 * /api/me의 401은 브라우저가 콘솔 오류로 남겨 로그인하지 않은 사람에게도 오류처럼 보이기 때문이다.
 */
export function sessionRoutes(): Route[] {
  return [
    {
      method: 'GET', path: '/api/session', access: { kind: 'public' },
      handler(ctx) {
        const user = ctx.user
        return { status: 200, json: { user: user ? { id: user.id, name: user.name, email: user.email } : null } }
      },
    },
  ]
}
