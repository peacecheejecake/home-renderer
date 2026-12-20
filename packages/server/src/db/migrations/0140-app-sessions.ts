import type { Migration } from '../migrate.ts'

/**
 * 웹뷰 앱 로그인(M5-13, 계획 2.9). 번호는 0140번대다.
 * - sessions.kind: web은 브라우저 쿠키 세션, app은 앱 세션 토큰(Authorization: Bearer). 값이 새어도 다른 쪽으로는 쓸 수 없게 나눈다.
 *   같은 표에 두어 로그아웃, 모든 기기 로그아웃, 탈퇴, 복구가 앱 세션에도 그대로 걸린다.
 * - app_login_attempts: 시스템 브라우저에서 시작한 앱 로그인. 시작한 브라우저의 쿠키(binding)와 앱이 만든 PKCE challenge,
 *   앱이 돌려받을 state와 주소를 둔다. 확인 단계에서 꺼내며 지운다.
 * - app_login_codes: 확인 뒤 앱 주소로 보낸 한 번 쓰는 코드. 확인한 브라우저 세션에 매여 그 세션이 끝나면 함께 지워진다.
 * 토큰과 코드는 해시만 둔다.
 */
export const appSessions: Migration = {
  id: '0140-app-sessions',
  sql: `
ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'web' CHECK (kind IN ('web', 'app'));

CREATE TABLE app_login_attempts (
  attempt_hash TEXT PRIMARY KEY,
  binding_hash TEXT NOT NULL,
  challenge TEXT NOT NULL,
  state TEXT NOT NULL,
  redirect TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX app_login_attempts_expiry ON app_login_attempts (expires_at);

CREATE TABLE app_login_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX app_login_codes_expiry ON app_login_codes (expires_at);
CREATE INDEX app_login_codes_session ON app_login_codes (session_id);
CREATE INDEX app_login_codes_user ON app_login_codes (user_id);
`,
}
