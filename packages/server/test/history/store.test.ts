import { historyStoreContract, furnishedScene } from '@home-renderer/history/contract'
import { MAIN_BRANCH, type Author, type NewCommit } from '@home-renderer/history/core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { createHistoryStores, imageIdsIn } from '../../src/history/store.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'

/** 빈 DB에 공간 하나와 시험 사용자(u-1 지원, u-2 친구)를 넣는다. 이름은 users에서 읽으므로 사용자가 있어야 한다. */
function freshSpace(options: { now?: () => number } = {}) {
  const store = createSqliteStore(':memory:')
  const db = store.db
  db.prepare("INSERT INTO users (id, provider, subject, email, name, created_at) VALUES ('u-1', 'fake', 's1', NULL, '지원', 1), ('u-2', 'fake', 's2', NULL, '친구', 1)").run()
  db.prepare("INSERT INTO spaces (id, name, created_by, created_at) VALUES ('space-1', '집', 'u-1', 1), ('space-2', '다른 집', 'u-1', 1)").run()
  return { store, db, stores: createHistoryStores(db, options) }
}

historyStoreContract('서버 이력 저장소(SQLite)', (options) => freshSpace(options).stores.forSpace('space-1'))

describe('서버 이력 저장소의 공간 구분과 보존', () => {
  const me: Author = { userId: 'u-1', name: '지원' }
  const commit = (message: string, extra: Partial<NewCommit> = {}): NewCommit =>
    ({ author: me, coAuthors: [], message, kind: 'commit', scene: homeScene, ...extra })

  it('브랜치와 커밋이 공간마다 따로다. 같은 main이어도 섞이지 않는다', async () => {
    const { stores } = freshSpace()
    const a = stores.forSpace('space-1')
    const b = stores.forSpace('space-2')
    const first = await a.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('가')], requestId: 'same-request' })
    expect((await b.getBranch(MAIN_BRANCH))!.head).toBeNull()
    expect(await b.getCommit(first.commits[0]!.id)).toBeUndefined()
    // 같은 requestId도 공간마다 따로다.
    const other = await b.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('나')], requestId: 'same-request' })
    expect(other.commits[0]!.message).toBe('나')
    await expect(b.createBranch({ name: '안', from: first.commits[0]!.id, createdBy: me, requestId: 'r-2' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('없는 공간에는 main도 없다', async () => {
    const { stores } = freshSpace()
    expect(await stores.forSpace('nope').listBranches()).toEqual([])
    await expect(stores.forSpace('nope').append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('x')], requestId: 'r-x' }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('작성자 이름은 지금 값으로 보이고, 탈퇴하면 "탈퇴한 사용자"(null)가 된다. 커밋 행에는 이름이 없다', async () => {
    const { store, db, stores } = freshSpace()
    const s = stores.forSpace('space-1')
    const agent: Author = { userId: 'u-2', name: '친구', agent: 'Claude Code' }
    const { commits: [c] } = await s.append({ branchId: MAIN_BRANCH, expectedHead: null, requestId: 'r-1', commits: [commit('첫', { coAuthors: [agent] })] })
    expect((await s.getCommit(c!.id))!.coAuthors).toEqual([agent])
    const raw = db.prepare('SELECT * FROM history_commits').get() as Record<string, unknown>
    expect(JSON.stringify({ ...raw, scene: null })).not.toContain('친구')
    db.prepare("UPDATE users SET name = '새 이름' WHERE id = 'u-1'").run()
    expect((await s.getCommit(c!.id))!.author.name).toBe('새 이름')
    db.prepare("INSERT INTO members (space_id, user_id, role, joined_at) VALUES ('space-1', 'u-2', 'writer', 1)").run()
    // 탈퇴는 유예(A안) 뒤 정리 작업이 끝낸다.
    expect((await store.requestWithdrawal('u-2', 5)).ok).toBe(true)
    expect(await store.finishWithdrawals(Number.MAX_SAFE_INTEGER)).toEqual(['u-2'])
    const after = (await s.getCommit(c!.id))!
    expect(after.coAuthors).toEqual([{ userId: 'u-2', name: null, agent: 'Claude Code' }])
    expect((await s.recall('r-1'))!.commits[0]!.coAuthors[0]!.name).toBeNull()
  })

  it('DB에서 직접 커밋을 고치거나 지울 수 없다(휴지통에 든 공간만 지운다)', async () => {
    const { db, stores } = freshSpace()
    const s = stores.forSpace('space-1')
    await s.append({ branchId: MAIN_BRANCH, expectedHead: null, requestId: 'r-1', commits: [commit('첫')] })
    expect(() => db.prepare("UPDATE history_commits SET message = '고침'").run()).toThrow(/immutable/)
    expect(() => db.prepare('DELETE FROM history_commits').run()).toThrow(/deleted only/)
    // 공간을 그냥 지우는 것도 커밋 때문에 막힌다(휴지통을 거쳐야 한다).
    expect(() => db.prepare("DELETE FROM spaces WHERE id = 'space-1'").run()).toThrow()
    expect((await s.listBranches())[0]!.head).not.toBeNull()
  })

  it('커밋 장면의 모든 이미지를 커밋할 때 적어 두고, 공간마다 돌려준다', async () => {
    const { stores } = freshSpace()
    const s = stores.forSpace('space-1')
    const scene = furnishedScene()
    await s.append({ branchId: MAIN_BRANCH, expectedHead: null, requestId: 'r-1', commits: [commit('가구', { scene })] })
    expect(s.imageIds().sort()).toEqual(['img-room', 'img-shelf'])
    expect(stores.forSpace('space-2').imageIds()).toEqual([])
    // 옛 스키마 장면(예: 층의 평면도 배경)도 imageId 자리를 모두 찾는다.
    expect([...imageIdsIn({ levels: { a: { underlay: { imageId: 'u' } } }, photos: [{ imageId: 'p' }] })].sort()).toEqual(['p', 'u'])
  })
})
