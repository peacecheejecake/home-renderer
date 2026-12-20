import type { Migration } from '../migrate.ts'

/**
 * 병합 커밋(M5-3, 계획 2.3). 번호는 0090이며, M5-6이 쓰는 DB 변경은 0091부터다.
 * - history_commits.kind의 CHECK에 'merge'를 더한다. SQLite는 CHECK를 바꾸지 못해 표를 다시 만든다.
 * - merge_parent: 병합 커밋의 두 번째 부모. parents(JSON)에도 들어 있지만, 공통 조상을 SQL 재귀 질의로 구할 때 쓰려고 열로 둔다.
 *   첫 부모는 이전처럼 parent 열이다.
 *
 * 다시 만드는 순서와 이유:
 * - 외래 키가 켜진 채로(실행기가 PRAGMA를 받지 않는다) history_commits를 지우면 그 행을 가리키는 history_commit_images가
 *   ON DELETE CASCADE로 함께 지워진다. 그래서 이미지 표를 먼저 따로 옮겨 두고 지운 뒤 마지막에 다시 만든다.
 * - 수정·삭제 막기 트리거는 표와 함께 사라지므로 새 표에 같은 내용으로 다시 건다. 지우기 전에 트리거를 먼저 내린다.
 * - 옮기는 INSERT는 트리거가 없는 새 표에 하므로 막히지 않는다. 실행기가 한 트랜잭션으로 감싸므로 중간에 실패하면 모두 되돌아간다.
 */
export const merge: Migration = {
  id: '0090-merge',
  sql: `
CREATE TABLE history_commit_images_copy AS SELECT space_id, image_id, commit_id FROM history_commit_images;
DROP TABLE history_commit_images;

CREATE TABLE history_commits_next (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  commit_id TEXT NOT NULL,
  parents TEXT NOT NULL,
  parent TEXT,
  merge_parent TEXT,
  author_id TEXT NOT NULL,
  author_agent TEXT,
  co_authors TEXT NOT NULL,
  message TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('commit', 'auto', 'revert', 'replace', 'merge')),
  source_commit TEXT,
  source_branch TEXT,
  created_at INTEGER NOT NULL,
  scene TEXT NOT NULL,
  CHECK ((kind = 'merge') = (merge_parent IS NOT NULL)),
  PRIMARY KEY (space_id, commit_id)
) STRICT;

INSERT INTO history_commits_next (space_id, commit_id, parents, parent, merge_parent, author_id, author_agent, co_authors,
  message, kind, source_commit, source_branch, created_at, scene)
SELECT space_id, commit_id, parents, parent, NULL, author_id, author_agent, co_authors,
  message, kind, source_commit, source_branch, created_at, scene
FROM history_commits;

DROP TRIGGER history_commits_no_update;
DROP TRIGGER history_commits_no_delete;
DROP TABLE history_commits;
ALTER TABLE history_commits_next RENAME TO history_commits;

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
INSERT INTO history_commit_images (space_id, image_id, commit_id)
SELECT space_id, image_id, commit_id FROM history_commit_images_copy;
DROP TABLE history_commit_images_copy;
`,
}
