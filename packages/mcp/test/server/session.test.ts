import { describe, expect, it } from 'vitest'
import { nameOfSession, sessionOf } from '../../server/agent.ts'

describe('세션 id(M3-18 보안)', () => {
  it('묶는 값이 없으면 이름만 담고, 묶은 세션 id는 받지 않는다', () => {
    const session = sessionOf('Claude Code')
    expect(nameOfSession(session)).toBe('Claude Code')
    expect(nameOfSession(sessionOf('Claude Code', 'tok-1'))).toBeNull()
  })

  it('묶은 세션 id는 같은 값으로만 이름을 돌려준다', () => {
    const session = sessionOf('Codex', 'tok-1')
    expect(nameOfSession(session, 'tok-1')).toBe('Codex')
    expect(nameOfSession(session, 'tok-2')).toBeNull()
    expect(nameOfSession(sessionOf('Codex'), 'tok-1')).toBeNull()
    expect(nameOfSession(`${session}x`, 'tok-1')).toBeNull()
  })
})
