import type { Migration } from '../migrate.ts'

/**
 * 상품 주소 가져오기의 기록과 제한(M4-12, 계획 2.9). 번호는 계획 README의 'M4·M5 맞춘 결과'대로 0130번대다.
 * - product_imports: 가져오기 한 번. 사람마다 시간당, 도메인마다 분당 제한을 이 표로 센다(다시 시작해도 이어진다).
 *   주소 전체, 쿼리, 응답 내용은 두지 않고 도메인(제한 열쇠)과 결과 코드만 둔다. 30일 뒤 지우고, 탈퇴하면 그 사람의 행을 지운다.
 *   kind: import는 사용자가 누른 가져오기 한 번(사람마다 제한과 도메인 페이지 제한에 센다), request는 그 가져오기 안의
 *   넘겨준 곳 하나(도메인 페이지 제한에만), photo는 사진 요청 하나(도메인 사진 제한에만 센다).
 */
export const productImports: Migration = {
  id: '0130-product-imports',
  sql: `
CREATE TABLE product_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  kind TEXT NOT NULL CHECK (kind IN ('import', 'request', 'photo')),
  domain TEXT NOT NULL,
  result TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX product_imports_user ON product_imports (user_id, at) WHERE kind = 'import';
CREATE INDEX product_imports_domain ON product_imports (domain, kind, at);
`,
}
