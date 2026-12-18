import type { Migration } from '../migrate.ts'

/**
 * 이력(M3-10, 계획 2.4: 커밋은 장면 전체, 부모, 작성자, 공동 작성자, 메시지. 고치는 경로를 만들지 않는다).
 * - 브랜치 id와 커밋 id는 공간마다 따로 본다. 모든 열쇠는 space_id로 시작한다('main'은 공간마다 있다).
 * - 작성자는 사용자 id(와 에이전트 이름)만 둔다. 이름은 읽을 때 users에서 가져와, 탈퇴하면 "탈퇴한 사용자"가 된다.
 * - history_commits는 트리거로 고치지 못하게 하고, 지우기는 휴지통에 든 공간(space_trash)만 허용한다(M3-10 기준 7).
 * - history_commit_images: 커밋 장면이 가리키는 이미지. 이미지 정리가 커밋 장면을 다시 읽지 않게 커밋할 때 적어 둔다.
 * - history_requests: 같은 요청을 다시 보내도 하나만 만들기 위한 결과 기록. 결과의 작성자 이름은 비워 두고 읽을 때 채운다.
 * - history_editors: 지난 커밋 뒤 실제로 장면을 바꾼 사람(공동 작성자). 변경 기록(room_log)은 오래되면 지워지고
 *   되돌리기 때 비워지므로 따로 모은다. 확정과 같은 트랜잭션이 되도록 room_log에 넣을 때 트리거로 적는다.
 *   바뀐 것이 없는 확정(모두 건너뛴 실행 취소)은 세지 않는다. 거절은 room_log에 들어가지 않으므로 세지 않는다.
 * - space_trash: 소유자가 지운 공간. purge_after가 지나면 정리 작업이 공간을 완전히 지운다. 그 전에는 복구할 수 있다.
 */
export const history: Migration = {
  id: '0030-history',
  sql: `
CREATE TABLE history_branches (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  head TEXT,
  base TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT,
  created_by_agent TEXT,
  PRIMARY KEY (space_id, branch_id),
  UNIQUE (space_id, name_key)
) STRICT;

CREATE TABLE history_commits (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  commit_id TEXT NOT NULL,
  parents TEXT NOT NULL,
  parent TEXT,
  author_id TEXT NOT NULL,
  author_agent TEXT,
  co_authors TEXT NOT NULL,
  message TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('commit', 'auto', 'revert', 'replace')),
  source_commit TEXT,
  source_branch TEXT,
  created_at INTEGER NOT NULL,
  scene TEXT NOT NULL,
  PRIMARY KEY (space_id, commit_id)
) STRICT;

CREATE TRIGGER history_commits_no_update BEFORE UPDATE ON history_commits
BEGIN
  SELECT RAISE(ABORT, 'commits are immutable');
END;

CREATE TRIGGER history_commits_no_delete BEFORE DELETE ON history_commits
WHEN NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = OLD.space_id)
BEGIN
  SELECT RAISE(ABORT, 'commits are deleted only with their space');
END;

CREATE TABLE history_commit_images (
  space_id TEXT NOT NULL,
  image_id TEXT NOT NULL,
  commit_id TEXT NOT NULL,
  PRIMARY KEY (space_id, image_id, commit_id),
  FOREIGN KEY (space_id, commit_id) REFERENCES history_commits (space_id, commit_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE history_requests (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('append', 'branch')),
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, request_id)
) STRICT;

CREATE TABLE history_editors (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, branch_id, user_id, agent)
) STRICT;

CREATE TRIGGER history_editors_from_log AFTER INSERT ON room_log
WHEN json_array_length(NEW.confirm, '$.changes') > 0
BEGIN
  INSERT INTO history_editors (space_id, branch_id, user_id, agent, first_at)
  VALUES (
    NEW.space_id, NEW.branch_id, NEW.user_id,
    CASE WHEN json_extract(NEW.confirm, '$.actor.type') = 'agent' THEN COALESCE(json_extract(NEW.confirm, '$.actor.name'), '') ELSE '' END,
    NEW.at
  )
  ON CONFLICT DO NOTHING;
END;

CREATE TABLE space_trash (
  space_id TEXT PRIMARY KEY REFERENCES spaces (id) ON DELETE CASCADE,
  deleted_by TEXT,
  deleted_at INTEGER NOT NULL,
  purge_after INTEGER NOT NULL
) STRICT;
CREATE INDEX space_trash_purge ON space_trash (purge_after);
`,
}
