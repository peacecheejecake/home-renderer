import type { Migration } from '../migrate.ts'

/**
 * 마지막 작업본 교체(reset)의 원인(M5-8 후속). 끊긴 사이 교체가 있었던 탭에 welcome.cause로 알려,
 * 보내지 못한 편집의 이유를 되돌리기인지 병합인지에 맞게 보인다. reset 때 auto_commit_branch와 함께 덮어쓴다.
 * 값은 collab의 REPLACE_CAUSES이지만 CHECK를 두지 않는다. 원인을 더할 때 표를 다시 만들지 않으려는 것이고,
 * 읽을 때 replaceCause로 모르는 값을 원인 모름(NULL과 같다)으로 다룬다. NULL은 원인 모름(이 변경 전의 교체, 백업 복구)이다.
 */
export const roomResetCause: Migration = {
  id: '0150-room-reset-cause',
  sql: `
ALTER TABLE room_branches ADD COLUMN reset_cause TEXT;
`,
}
