import type { Migration } from '../migrate.ts'

/**
 * 이 기기의 집을 서버로 옮기기(M3-13). 사람마다 요청 id 하나에 공간 하나다. 같은 요청을 다시 보내도 공간이 둘 생기지 않는다.
 * - state: pending(이미지와 장면을 받는 중), done(첫 커밋까지 끝남)
 * - scene_token: 마지막으로 받은 첫 장면의 해시. 끝내기 요청이 앱이 확인한 장면과 같은지 본다.
 * 공간이 완전히 지워지면 함께 지운다. 휴지통에 든 공간의 옮기기는 남지만 이어서 할 수 없다.
 */
export const moves: Migration = {
  id: '0070-moves',
  sql: `
CREATE TABLE space_moves (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('pending', 'done')),
  scene_token TEXT,
  commit_id TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  PRIMARY KEY (user_id, request_id)
) STRICT;
CREATE INDEX space_moves_space ON space_moves (space_id);
`,
}
