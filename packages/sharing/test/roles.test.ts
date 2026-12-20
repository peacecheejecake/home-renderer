import { describe, expect, it } from 'vitest'
import { ACTIONS, ROLES, allows, roleFromLink, weakerRole, type Action, type Role } from '../src/index.ts'

describe('역할과 동작(요구사항 4.9 권한 범위)', () => {
  it('권한표대로 판정한다', () => {
    const table: Record<Action, [reader: boolean, writer: boolean, owner: boolean]> = {
      view: [true, true, true],
      viewHistory: [true, true, true],
      viewImages: [true, true, true],
      viewMemos: [false, true, true],
      viewMembers: [false, true, true],
      edit: [false, true, true],
      writeMemo: [false, true, true],
      commit: [false, true, true],
      createBranch: [false, true, true],
      revert: [false, true, true],
      merge: [false, true, true],
      manageSharing: [false, false, true],
      deleteBranch: [false, false, true],
      deleteSpace: [false, false, true],
      purgeImage: [false, false, true],
    }
    expect(Object.keys(table).sort()).toEqual([...ACTIONS].sort())
    for (const action of ACTIONS) {
      expect(ROLES.map((role) => allows(role, action)), action).toEqual(table[action])
    }
  })

  it('역할이 없거나 알 수 없는 값이면 아무것도 할 수 없다', () => {
    for (const action of ACTIONS) {
      expect(allows(null, action)).toBe(false)
      expect(allows(undefined, action)).toBe(false)
      expect(allows('admin' as Role, action)).toBe(false)
    }
    expect(allows('owner', 'toString' as Action)).toBe(false)
  })

  it('토큰은 고른 범위와 주인의 역할 중 약한 쪽이다', () => {
    expect(weakerRole('writer', 'owner')).toBe('writer')
    expect(weakerRole('owner', 'reader')).toBe('reader')
    expect(weakerRole('writer', null)).toBeNull()
  })

  it('읽기 링크는 로그인 없이 읽기, 쓰기 링크는 로그인해야 쓰기다', () => {
    expect(roleFromLink('read', false)).toBe('reader')
    expect(roleFromLink('read', true)).toBe('reader')
    expect(roleFromLink('write', false)).toBeNull()
    expect(roleFromLink('write', true)).toBe('writer')
  })
})
