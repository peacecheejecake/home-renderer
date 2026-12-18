import type { Migration } from '../migrate.ts'

/**
 * 공유 링크, 링크로 들어온 사람, 회수한 사람(M3-11).
 * - 링크 토큰은 해시만 둔다. 만들 때 한 번만 보여 주고, 잃으면 새로 만든다(계획 2.11).
 * - 링크는 지우지 않고 폐기 시각을 남긴다. 누가 그 링크로 들어왔는지 계속 보여 주기 위해서다.
 * - include_*는 읽기 링크에 함께 보낼 것(SH-6). 기본은 모두 뺀다. 쓰기 링크로 들어온 사람은 구성원이라 늘 0이다.
 * - commit_id는 특정 커밋에 고정한 링크(SH-5, P1)의 자리다. 지금은 늘 NULL이고 링크는 main의 마지막 커밋을 따른다.
 * - share_joins는 사람마다 마지막으로 들어온 쓰기 링크다. 링크를 폐기하며 함께 내보낼 사람을 여기서 찾는다.
 * - share_blocks는 회수한 사람이다. 막힌 사람은 어느 쓰기 링크로도 다시 들어오지 못하고, 소유자가 지우면 다시 들어올 수 있다.
 */
export const sharing: Migration = {
  id: '0040-sharing',
  sql: `
CREATE TABLE share_links (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('read', 'write')),
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  include_photos INTEGER NOT NULL DEFAULT 0 CHECK (include_photos IN (0, 1)),
  include_underlay INTEGER NOT NULL DEFAULT 0 CHECK (include_underlay IN (0, 1)),
  include_memos INTEGER NOT NULL DEFAULT 0 CHECK (include_memos IN (0, 1)),
  commit_id TEXT,
  created_by TEXT REFERENCES users (id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT REFERENCES users (id),
  CHECK (kind = 'read' OR (include_photos = 0 AND include_underlay = 0 AND include_memos = 0 AND commit_id IS NULL))
) STRICT;
CREATE INDEX share_links_space ON share_links (space_id, created_at);

CREATE TABLE share_joins (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id),
  link_id TEXT NOT NULL REFERENCES share_links (id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, user_id)
) STRICT;
CREATE INDEX share_joins_link ON share_joins (link_id);

CREATE TABLE share_blocks (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id),
  blocked_at INTEGER NOT NULL,
  blocked_by TEXT REFERENCES users (id),
  PRIMARY KEY (space_id, user_id)
) STRICT;
`,
}
