import type { Migration } from '../migrate.ts'

/**
 * 실시간 방의 작업본, 변경 기록, 클라이언트 기록(M3-7, 계획 2.4).
 * - 브랜치 id('main')는 공간마다 겹치므로 모든 표의 열쇠는 (space_id, branch_id)로 시작한다.
 * - 작업본은 장면 JSON 하나가 아니라 요소마다 한 행이다. 확정마다 장면 전체(큰 집은 수 MB)를 다시 쓰지 않고
 *   바뀐 요소만 쓰기 위해서다. 요소 표 밖의 장면 값(schemaVersion 등)은 room_branches.head에 둔다.
 * - room_log.bytes: confirm과 before의 글자 수. 다시 연결한 탭에 이어 줄지, 기록을 얼마나 남길지를 읽지 않고 정한다.
 * - log_floor: 이 seq 뒤의 변경 기록은 빠짐없이 있다. 그보다 오래 끊긴 탭에는 장면 전체를 준다.
 * - room_clients.user_id: 클라이언트 id는 탭이 정하고 확정 메시지로 다른 사람에게도 보이므로,
 *   처음 쓴 사용자에게 묶어 남이 그 id로 opNo를 앞질러 쓰는 것(편집이 알림 없이 버려진다)을 막는다.
 * - auto_commit_branch: 마지막 되돌리기(reset)가 만든 자동 커밋 브랜치. 그 전 세대로 다시 연결한 탭에 welcome으로 알린다.
 * - 공간을 지우면 함께 지운다.
 */
export const rooms: Migration = {
  id: '0020-rooms',
  sql: `
CREATE TABLE room_branches (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 0),
  epoch INTEGER NOT NULL CHECK (epoch >= 0),
  log_floor INTEGER NOT NULL CHECK (log_floor >= 0 AND log_floor <= seq),
  head TEXT NOT NULL,
  auto_commit_branch TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, branch_id)
) STRICT;

CREATE TABLE room_entities (
  space_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (space_id, branch_id, kind, id),
  FOREIGN KEY (space_id, branch_id) REFERENCES room_branches (space_id, branch_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE room_log (
  space_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  confirm TEXT NOT NULL,
  before TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (space_id, branch_id, seq),
  FOREIGN KEY (space_id, branch_id) REFERENCES room_branches (space_id, branch_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE room_clients (
  space_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  last_op_no INTEGER NOT NULL CHECK (last_op_no >= 0),
  rejects TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, branch_id, client_id),
  FOREIGN KEY (space_id, branch_id) REFERENCES room_branches (space_id, branch_id) ON DELETE CASCADE
) STRICT;
`,
}
