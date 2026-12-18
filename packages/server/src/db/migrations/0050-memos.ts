import type { Migration } from '../migrate.ts'

/**
 * 서버 메모(M3-12, 계획 2.4: 장면, 커밋과 별개인 표).
 * - 메모는 공간에 속하고 브랜치에 속하지 않는다. 그래서 브랜치를 전환하거나 지우거나 되돌려도 메모는 남는다.
 * - id는 클라이언트가 만든다(끊긴 동안 쓴 메모를 다시 보내도 한 번만 저장하기 위해서). 열쇠는 (공간, id)다.
 *   다른 공간의 같은 id가 드러나지 않고, 같은 로컬 백업을 여러 사람이 각자 공간에 가져올 수 있게 하기 위해서다.
 * - 작성자 이름은 두지 않고 읽을 때 사용자 표에서 찾는다. 이름이 바뀌거나 탈퇴하면 바로 반영된다.
 * - origin_*: 작성 당시 브랜치와 그 브랜치의 커밋(M3-10이 채운다), 실시간 방의 세대와 번호. 가져온 메모는 모를 수 있다.
 * - place_branch_id: place를 계산한 브랜치. 이 브랜치에서 온 위치만 다시 적는다(브랜치가 다른 두 사람이 위치를 번갈아 덮어쓰지 않게).
 *   NULL이면 아직 정해지지 않아 처음 적는 브랜치가 맡는다.
 * - 공간을 지우면 함께 지운다.
 */
export const memos: Migration = {
  id: '0050-memos',
  sql: `
CREATE TABLE memos (
  id TEXT NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users (id),
  target TEXT NOT NULL,
  place TEXT,
  place_branch_id TEXT,
  text TEXT NOT NULL,
  done INTEGER NOT NULL CHECK (done IN (0, 1)),
  origin_branch_id TEXT,
  origin_commit_id TEXT,
  origin_epoch INTEGER,
  origin_seq INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, id),
  CHECK (origin_branch_id IS NOT NULL OR (origin_commit_id IS NULL AND origin_epoch IS NULL AND origin_seq IS NULL))
) STRICT;
CREATE INDEX memos_space ON memos (space_id, created_at);
CREATE INDEX memos_id ON memos (id);
`,
}
