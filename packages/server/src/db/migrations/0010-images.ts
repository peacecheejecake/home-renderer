import type { Migration } from '../migrate.ts'

/**
 * 이미지(M3-6, 계획 2.4: 내용 해시로 파일 저장, 어느 공간이 쓰는지 따로 기록).
 * - images: 파일 하나의 정보. 파일 자체는 ImageFiles(디스크)에 해시 이름으로 둔다.
 * - space_images, library_images: 그 파일을 쓸 수 있는 공간과 라이브러리(사용자). 권한은 이 행으로만 정한다.
 *   장면에 이미지 id를 적는 것만으로는 열리지 않는다(M3-6 기준 3). added_at은 마지막으로 올리거나 붙인 시각이며,
 *   정리 작업은 이 시각이 유예 시간 안이면 장면에서 아직 쓰지 않아도 지우지 않는다(M3-6 기준 5).
 * - deleted_space_images: 소유자가 완전히 지운 사진. 과거 커밋이 가리키면 "삭제된 사진"으로 알린다(M3-6 기준 6).
 */
export const images: Migration = {
  id: '0010-images',
  sql: `
CREATE TABLE images (
  hash TEXT PRIMARY KEY CHECK (length(hash) = 64),
  type TEXT NOT NULL CHECK (type IN ('image/png', 'image/jpeg')),
  size INTEGER NOT NULL CHECK (size > 0),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE space_images (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  hash TEXT NOT NULL REFERENCES images (hash),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, hash)
) STRICT;
CREATE INDEX space_images_hash ON space_images (hash);

CREATE TABLE library_images (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  hash TEXT NOT NULL REFERENCES images (hash),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, hash)
) STRICT;
CREATE INDEX library_images_hash ON library_images (hash);

CREATE TABLE deleted_space_images (
  space_id TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  hash TEXT NOT NULL CHECK (length(hash) = 64),
  deleted_by TEXT REFERENCES users (id),
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, hash)
) STRICT;
`,
}
