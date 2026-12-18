import type { Migration } from '../migrate.ts'

/**
 * 서버 MCP(M3-16): 에이전트 토큰, 처리한 요청, 에이전트 묶음.
 * - agent_tokens: 토큰은 해시로만 둔다(token_hash). 만들 때 한 번만 보여준다. 회수는 revoked_at을 적고 행은 남긴다
 *   (앱에서 언제 무엇을 회수했는지 보이게). all_homes가 1이면 주인이 구성원인 모든 집(앞으로 생길 집 포함), 0이면 agent_token_spaces의 집만.
 *   access는 토큰이 주는 가장 센 역할(read=reader, write=writer)이며 매 요청 주인의 지금 역할과 약한 쪽을 쓴다.
 * - agent_requests: 같은 요청(주인, 에이전트 이름, request_id)을 다시 보내면 그때의 답을 돌려준다. 오래된 것은 지운다.
 * - agent_batches: 에이전트의 묶음을 묶음째 되돌리려고 room_log에서 옮겨 둔다. room_log는 개수·크기 한도로 지워지기 때문이다.
 *   room_log에 확정이 들어갈 때 같은 트랜잭션에서 트리거가 적으므로 확정과 기록이 어긋나지 않는다.
 *   undone_*: 앱이나 에이전트가 이 묶음을 되돌린 기록. 브랜치나 공간을 지우면 함께 지우고, 30일이 지나거나 브랜치마다 500개를 넘으면 지운다(batches.ts BATCH_KEEP).
 */
export const agents: Migration = {
  id: '0060-agents',
  sql: `
CREATE TABLE agent_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  all_homes INTEGER NOT NULL CHECK (all_homes IN (0, 1)),
  access TEXT NOT NULL CHECK (access IN ('read', 'write')),
  photos INTEGER NOT NULL CHECK (photos IN (0, 1)),
  library TEXT NOT NULL CHECK (library IN ('none', 'read', 'write')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_used_at INTEGER
) STRICT;
CREATE INDEX agent_tokens_user ON agent_tokens (user_id);

CREATE TABLE agent_token_spaces (
  token_id TEXT NOT NULL REFERENCES agent_tokens (id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  PRIMARY KEY (token_id, space_id)
) STRICT;

CREATE TABLE agent_requests (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  reply TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, agent, request_id)
) STRICT;
CREATE INDEX agent_requests_age ON agent_requests (created_at);

CREATE TABLE agent_batches (
  space_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  client_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  confirm TEXT NOT NULL,
  before TEXT NOT NULL,
  undone_at INTEGER,
  undone_by TEXT,
  PRIMARY KEY (space_id, branch_id, batch_id),
  FOREIGN KEY (space_id, branch_id) REFERENCES room_branches (space_id, branch_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX agent_batches_seq ON agent_batches (space_id, branch_id, seq);

CREATE TRIGGER agent_batches_from_log AFTER INSERT ON room_log
WHEN json_extract(NEW.confirm, '$.actor.type') = 'agent' AND json_extract(NEW.confirm, '$.kind') = 'edit'
  AND json_array_length(NEW.confirm, '$.changes') > 0
BEGIN
  INSERT INTO agent_batches (space_id, branch_id, batch_id, seq, epoch, user_id, agent, client_id, at, confirm, before)
  VALUES (
    NEW.space_id, NEW.branch_id, json_extract(NEW.confirm, '$.batchId'), NEW.seq, NEW.epoch, NEW.user_id,
    COALESCE(json_extract(NEW.confirm, '$.actor.name'), ''), NEW.client_id, NEW.at, NEW.confirm, NEW.before
  )
  ON CONFLICT DO NOTHING;
END;
`,
}
