import type { Migration } from '../migrate.ts'

/**
 * 서버 AI 작업(M4-3, 계획 2.10·2.11). 번호는 계획 README의 'M4·M5 맞춘 결과'대로 0120번대다.
 * - ai_jobs: 작업 하나. 결과(제안)는 요청한 사람만 본다. 끝난 작업은 결과 보존 기간(90일) 뒤 지운다.
 *   같은 입력의 재사용(reuse_key)도 이 표에서 찾는다. 공간을 지우면 그 공간의 작업과 결과도 지운다.
 *   request는 입력 이미지의 해시·크기와 옵션(JSON)이다. 이 기기의 집에서 올린 원본은 여기 두지 않는다.
 * - ai_reservations: 시작 전에 잡은 최대 비용. 작업 행과 따로 두어 작업 행이 지워져도(공간 삭제) 예약이 남는다.
 *   called는 Claude 호출을 시작했는지다. 호출 뒤에 서버가 멈추면 실제 비용을 알 수 없어 예약액을 장부에 넣는다.
 * - ai_ledger: 비용 장부(1년 보존). 탈퇴하면 user_id만 비우고 금액은 서버 전체 합계에 남긴다. 공간 id는 두지 않는다.
 * - ai_inputs: 이 기기의 집에서 올린 분석 입력. 파일은 이미지 폴더 아래 ai-inputs에 두고 백업하지 않는다.
 *   작업이 끝나면(성공, 실패, 취소) 바로 지운다.
 */
export const ai: Migration = {
  id: '0120-ai',
  sql: `
CREATE TABLE ai_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  space_id TEXT REFERENCES spaces (id) ON DELETE CASCADE,
  feature TEXT NOT NULL,
  model TEXT NOT NULL,
  reuse_key TEXT NOT NULL,
  request TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  max_micro INTEGER NOT NULL CHECK (max_micro >= 0),
  cost_micro INTEGER NOT NULL DEFAULT 0 CHECK (cost_micro >= 0),
  uncertain INTEGER NOT NULL DEFAULT 0 CHECK (uncertain IN (0, 1)),
  reused_from TEXT,
  result TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  CHECK ((state IN ('queued', 'running')) = (finished_at IS NULL)),
  CHECK (state <> 'done' OR result IS NOT NULL)
) STRICT;
CREATE INDEX ai_jobs_user ON ai_jobs (user_id, created_at);
CREATE INDEX ai_jobs_reuse ON ai_jobs (reuse_key, finished_at) WHERE state = 'done';
CREATE INDEX ai_jobs_active ON ai_jobs (created_at) WHERE state IN ('queued', 'running');
CREATE INDEX ai_jobs_finished ON ai_jobs (finished_at) WHERE finished_at IS NOT NULL;

CREATE TABLE ai_reservations (
  job_id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users (id),
  feature TEXT NOT NULL,
  model TEXT NOT NULL,
  micro INTEGER NOT NULL CHECK (micro >= 0),
  called INTEGER NOT NULL DEFAULT 0 CHECK (called IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ai_reservations_user ON ai_reservations (user_id);

CREATE TABLE ai_ledger (
  id INTEGER PRIMARY KEY,
  job_id TEXT NOT NULL,
  user_id TEXT REFERENCES users (id),
  feature TEXT NOT NULL,
  model TEXT NOT NULL,
  calls INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cost_micro INTEGER NOT NULL CHECK (cost_micro >= 0),
  uncertain INTEGER NOT NULL CHECK (uncertain IN (0, 1)),
  price_version TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX ai_ledger_at ON ai_ledger (at);
CREATE INDEX ai_ledger_user ON ai_ledger (user_id, at);

CREATE TABLE ai_inputs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  hash TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('image/png', 'image/jpeg')),
  size INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  job_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ai_inputs_user ON ai_inputs (user_id);
CREATE INDEX ai_inputs_age ON ai_inputs (created_at) WHERE job_id IS NULL;
`,
}
