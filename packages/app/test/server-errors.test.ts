import { describe, expect, it } from 'vitest'
import { ServerError } from '../src/state/server/api.ts'
import { serverMessage } from '../src/state/server/server-library.ts'

describe('서버 오류 문구', () => {
  it('디스크가 부족해 업로드를 막으면(507 DISK_FULL) 편집은 계속된다고 알린다(M3-17)', () => {
    const message = serverMessage(new ServerError(507, 'DISK_FULL'))
    expect(message).toMatch(/저장 공간이 부족/)
    expect(message).toMatch(/편집은 계속/)
    // 같은 5xx라도 다른 오류는 일반 문구다.
    expect(serverMessage(new ServerError(500, 'INTERNAL'))).toMatch(/서버에 문제/)
  })
})
