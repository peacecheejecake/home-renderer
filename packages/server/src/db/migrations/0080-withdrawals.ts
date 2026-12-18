import type { Migration } from '../migrate.ts'

/**
 * 탈퇴 유예(A안, 2026-12-18 사용자 확정). 탈퇴하면 바로 지우지 않고 공간 삭제와 같은 유예 뒤에 지운다.
 * - user_withdrawals: pending이면 유예 중이다. 그 사람은 로그인한 것처럼 쓸 수 없고(세션, 에이전트 토큰, 구성원 역할이 막힘)
 *   purge_after가 지나면 정리 작업이 개인정보와 혼자 소유한 공간을 지운다. 그 전에 다시 로그인하면 cancelled가 되고,
 *   앱이 '탈퇴가 취소되었습니다'를 보여 줄 수 있게 행을 남긴다(앱이 확인하면 지운다). restored는 그때 되살린 공간 id의 JSON 배열이다.
 * - space_trash.reason: 'owner'는 소유자가 휴지통에 넣은 공간, 'withdrawal'은 탈퇴로 삭제를 예약한 공간이다.
 *   탈퇴를 취소하면 'withdrawal'만 되살리고 소유자가 따로 넣은 공간은 휴지통에 그대로 둔다.
 *   'withdrawal' 공간은 공간 휴지통의 정리(purgeExpired)가 아니라 탈퇴 정리가 지운다. 함께 소유한 사람이 모두 탈퇴 중이면
 *   먼저 끝난 사람의 유예에 맞춰 지우지 않고, 마지막 소유자의 탈퇴가 끝날 때 지우기 위해서다.
 */
export const withdrawals: Migration = {
  id: '0080-withdrawals',
  sql: `
CREATE TABLE user_withdrawals (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('pending', 'cancelled')),
  requested_at INTEGER NOT NULL,
  purge_after INTEGER NOT NULL,
  cancelled_at INTEGER,
  restored TEXT,
  CHECK ((state = 'cancelled') = (cancelled_at IS NOT NULL))
) STRICT;
CREATE INDEX user_withdrawals_purge ON user_withdrawals (purge_after) WHERE state = 'pending';

ALTER TABLE space_trash ADD COLUMN reason TEXT NOT NULL DEFAULT 'owner' CHECK (reason IN ('owner', 'withdrawal'));
`,
}
