import type { Migration } from '../migrate.ts'

/**
 * 가구 라이브러리(M3-6, furniture LibraryStore의 서버 구현). 사용자마다 따로이며 가구 하나가 행 하나다.
 * body는 furniture toLibraryDocument의 JSON({format, item})이다. 형식을 바꿀 때 행을 고치지 않고 읽을 때 변환한다.
 * 놓인 가구는 장면의 furnitureVersions 사본이므로 이 표를 고치거나 지워도 공간과 커밋은 바뀌지 않는다(M3-6 기준 7).
 */
export const library: Migration = {
  id: '0011-library',
  sql: `
CREATE TABLE library_items (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (user_id, item_id)
) STRICT;
`,
}
