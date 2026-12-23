import { describe, expect, it } from 'vitest'
import { OUTDATED, outdatedText } from '../src/state/server/outdated.ts'

describe('앱과 서버 버전이 맞지 않을 때의 안내(M3-8, M5-14)', () => {
  it('웹은 새로 고치게 하고, 웹뷰 앱은 새로 고쳐도 같은 코드라 앱 업데이트를 안내한다', () => {
    const web = outdatedText(false)
    const app = outdatedText(true)
    expect(web.reload).toBe(true)
    expect(app.reload).toBe(false)
    for (const text of Object.values(app).filter((v) => typeof v === 'string')) {
      expect(text).not.toMatch(/새로 고/)
      expect(text).not.toMatch(/브라우저/)
    }
    for (const key of ['blocked', 'reason', 'open', 'commit', 'merge'] as const) expect(app[key], key).toMatch(/업데이트/)
    expect(web.blocked).toMatch(/새로 고쳐/)
  })

  it('시험(웹 빌드)에서는 웹 안내를 쓴다', () => {
    expect(OUTDATED).toEqual(outdatedText(false))
  })
})
