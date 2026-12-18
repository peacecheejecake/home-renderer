import type { Migration } from '../migrate.ts'

/**
 * 사용자, 로그인, 세션, 공간, 구성원(M3-5).
 * - 사용자는 로그인 제공자와 그 제공자의 sub로 구분한다. 이메일은 바뀔 수 있어 식별자로 쓰지 않는다(계획 2.5).
 * - 탈퇴한 사용자의 행은 지우지 않고 개인정보 칸만 비운다. 커밋과 메모의 작성자 id가 계속 가리킬 수 있어야 하기 때문이다.
 * - 토큰(세션, 로그인 state)은 해시만 둔다. DB가 새어도 그대로 쓸 수 없게 하기 위해서다.
 */
export const accounts: Migration = {
  id: '0001-accounts',
  sql: `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  provider TEXT,
  subject TEXT,
  email TEXT,
  name TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK ((provider IS NULL) = (subject IS NULL)),
  CHECK (deleted_at IS NULL OR (provider IS NULL AND email IS NULL AND name IS NULL))
) STRICT;
CREATE UNIQUE INDEX users_identity ON users (provider, subject) WHERE subject IS NOT NULL;

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE login_attempts (
  state_hash TEXT PRIMARY KEY,
  binding_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  return_to TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX login_attempts_expiry ON login_attempts (expires_at);

CREATE TABLE spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_by TEXT REFERENCES users (id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE members (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id),
  role TEXT NOT NULL CHECK (role IN ('reader', 'writer', 'owner')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, user_id)
) STRICT;
CREATE INDEX members_user ON members (user_id);
`,
}
