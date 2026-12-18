import { ConnectionError, type Request, type ToolReply } from '@home-renderer/mcp'
import type { DatabaseSync, StatementSync } from 'node:sqlite'

/** 처리한 요청을 얼마나 기억할지. 그보다 오래 뒤에 다시 온 요청은 새 요청으로 보인다(로컬 RequestLedger와 같은 성질). */
export const LEDGER_KEEP_MS = 7 * 24 * 60 * 60 * 1000
/** 답 하나의 저장 크기 한도(글자). 넘으면 안내만 남긴다. */
const MAX_REPLY = 400_000

/**
 * 서버의 처리한 요청 기록(M3-16 기준 5). 열쇠는 토큰 주인, 에이전트 이름, request_id다.
 * 같은 사람의 다른 토큰(다른 기기)이 같은 이름과 id를 쓰면 같은 요청으로 본다. id는 무작위 UUID라 겹치지 않는다.
 * 이미지는 기록하지 않는다(연결의 약속).
 */
export class AgentRequestLedger {
  readonly #q: Record<'find' | 'insert' | 'prune', StatementSync>
  readonly #now: () => number

  constructor(db: DatabaseSync, now: () => number) {
    this.#now = now
    this.#q = {
      find: db.prepare('SELECT fingerprint, reply FROM agent_requests WHERE user_id = ? AND agent = ? AND request_id = ? AND created_at > ?'),
      insert: db.prepare(`INSERT INTO agent_requests (user_id, agent, request_id, fingerprint, reply, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, agent, request_id) DO UPDATE SET fingerprint = excluded.fingerprint, reply = excluded.reply, created_at = excluded.created_at`),
      prune: db.prepare('DELETE FROM agent_requests WHERE created_at <= ?'),
    }
  }

  /** 앞서 처리한 같은 요청의 답. 같은 id에 다른 내용이면 REQUEST_REUSED */
  find(userId: string, request: Request): ToolReply | null {
    const row = this.#q.find.get(userId, request.agent, request.id, this.#now() - LEDGER_KEEP_MS) as { fingerprint: string; reply: string } | undefined
    if (!row) return null
    if (row.fingerprint !== request.fingerprint) throw new ConnectionError('REQUEST_REUSED')
    return JSON.parse(row.reply) as ToolReply
  }

  record(userId: string, request: Request, reply: ToolReply): void {
    const { images: _, ...kept } = reply
    let text = JSON.stringify(kept)
    if (text.length > MAX_REPLY) {
      text = JSON.stringify({ isError: reply.isError, body: { message: '처리한 요청입니다. 결과가 커서 기록하지 않았습니다. get_home으로 지금 상태를 봅니다.' } })
    }
    this.#q.insert.run(userId, request.agent, request.id, request.fingerprint, text, this.#now())
  }

  prune(): void {
    this.#q.prune.run(this.#now() - LEDGER_KEEP_MS)
  }
}
