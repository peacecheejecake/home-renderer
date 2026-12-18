import { MAIN_BRANCH, type Author, type NewCommit } from '@home-renderer/history/core'
import type { NewMemo } from '@home-renderer/memo/core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHistoryStores, type HistoryStores } from '../../src/history/store.ts'
import { historyBranches } from '../../src/memos/branches.ts'
import { MemoHub } from '../../src/memos/hub.ts'
import { createServerMemoStore } from '../../src/memos/store.ts'
import { createSqliteStore, type SqliteStore } from '../../src/sqlite-store.ts'
import { addSpace } from './helpers.ts'

const SPACE = 'space-1'
const place = (label: string, x = 0): NonNullable<NewMemo['place']> =>
  ({ levelId: 'level', point: { x, y: 0 }, rooms: [], label })
const memo = (id: string): NewMemo => ({ id, homeId: SPACE, target: { kind: 'placement', id: 'sofa' }, place: place('처음'), text: '메모' })

describe('메모와 서버 이력(M3-10)의 연결', () => {
  let store: SqliteStore
  let history: HistoryStores
  let userId: string
  let me: Author
  const hub = new MemoHub()
  const as = (branch: string) => createServerMemoStore({
    db: store.db, accounts: store, hub, principal: { kind: 'user', userId, sessionId: '' },
    branches: historyBranches(store.db, history), branchOf: () => branch,
  })
  const commit = (message: string): NewCommit => ({ author: me, coAuthors: [], message, kind: 'commit', scene: homeScene })

  beforeEach(async () => {
    store = createSqliteStore(':memory:')
    userId = (await store.upsertUser({ provider: 'fake', subject: 'u', email: null, name: '지원' }, 0)).id
    me = { userId, name: '지원' }
    await addSpace(store, SPACE, { [userId]: 'owner' })
    history = createHistoryStores(store.db)
  })
  afterEach(async () => {
    await store.close()
  })

  it('작성 당시 커밋은 그 브랜치의 마지막 커밋이다. 커밋 전의 main은 커밋 없이 기록한다', async () => {
    expect((await as(MAIN_BRANCH).create(memo('m0'))).origin).toEqual({ branchId: MAIN_BRANCH, commitId: null })
    const s = history.forSpace(SPACE)
    const first = (await s.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('처음')], requestId: 'r1' })).commits[0]!
    const branch = await s.createBranch({ name: '거실 안', from: first.id, createdBy: me, requestId: 'r2' })
    const second = (await s.append({ branchId: branch.id, expectedHead: first.id, commits: [commit('안에서')], requestId: 'r3' })).commits[0]!
    expect((await as(MAIN_BRANCH).create(memo('m1'))).origin).toEqual({ branchId: MAIN_BRANCH, commitId: first.id })
    expect((await as(branch.id).create(memo('m2'))).origin).toEqual({ branchId: branch.id, commitId: second.id })
  })

  it('지운 브랜치는 없는 브랜치다. 거기서 온 위치는 적지 않고, 그 브랜치가 맡던 위치는 다른 브랜치가 넘겨받는다', async () => {
    const s = history.forSpace(SPACE)
    const first = (await s.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('처음')], requestId: 'r1' })).commits[0]!
    const branch = await s.createBranch({ name: '안', from: first.id, createdBy: me, requestId: 'r2' })
    await as(branch.id).create(memo('m1'))
    // 브랜치가 살아 있는 동안은 그 브랜치만 위치를 적는다.
    expect((await as(MAIN_BRANCH).setPlace('m1', place('main', 1))).place?.label).toBe('처음')
    await s.deleteBranch(branch.id)
    expect((await as(branch.id).setPlace('m1', place('지운 브랜치', 2))).place?.label).toBe('처음')
    expect((await as(MAIN_BRANCH).setPlace('m1', place('main', 3))).place?.label).toBe('main')
    // 지운 브랜치에서 새로 쓴 메모는 작성 당시 브랜치를 비운다. 메모와 원래 기록은 남는다.
    expect((await as(branch.id).create(memo('m2'))).origin).toBeNull()
    expect((await as(MAIN_BRANCH).get('m1'))?.origin).toEqual({ branchId: branch.id, commitId: first.id })
  })

  it('이력에 없는 브랜치는 작업본이 있어도 없는 브랜치다', async () => {
    store.db.prepare(`INSERT INTO room_branches (space_id, branch_id, seq, epoch, log_floor, head, updated_at)
      VALUES (?, 'stray', 4, 1, 0, '{}', 0)`).run(SPACE)
    expect((await as('stray').create(memo('m1'))).origin).toBeNull()
  })

  it('작성 당시 방의 세대와 번호를 함께 남긴다', async () => {
    store.db.prepare(`INSERT INTO room_branches (space_id, branch_id, seq, epoch, log_floor, head, updated_at)
      VALUES (?, 'main', 9, 3, 0, '{}', 0)`).run(SPACE)
    await as(MAIN_BRANCH).create(memo('m1'))
    expect(store.db.prepare('SELECT origin_epoch, origin_seq FROM memos WHERE id = ?').get('m1')).toEqual({ origin_epoch: 3, origin_seq: 9 })
  })
})
