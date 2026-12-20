import { MAIN_BRANCH } from '@home-renderer/history/core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { migrate } from '../../src/db/migrate.ts'
import { MIGRATIONS } from '../../src/db/migrations/index.ts'
import { openDatabase } from '../../src/db/sqlite.ts'
import { createHistoryStores } from '../../src/history/store.ts'

/** 0090 전의 DB에 공간, 사용자, 커밋 둘(이미지 기록 포함)을 넣는다. */
function oldDatabase() {
  const db = openDatabase(':memory:')
  migrate(db, MIGRATIONS.filter((m) => m.id < '0090'))
  db.exec(`
    INSERT INTO users (id, provider, subject, email, name, created_at) VALUES ('u-1', 'fake', 's1', NULL, '지원', 1);
    INSERT INTO spaces (id, name, created_by, created_at) VALUES ('space-1', '집', 'u-1', 1), ('space-2', '버릴 집', 'u-1', 1);
  `)
  const insert = db.prepare(`INSERT INTO history_commits (space_id, commit_id, parents, parent, author_id, author_agent, co_authors,
    message, kind, source_commit, source_branch, created_at, scene) VALUES (?, ?, ?, ?, 'u-1', NULL, '[]', ?, ?, ?, ?, ?, ?)`)
  const scene = JSON.stringify(homeScene)
  insert.run('space-1', 'c1', '[]', null, '처음', 'commit', null, null, 10, scene)
  insert.run('space-1', 'c2', '["c1"]', 'c1', '되돌리기', 'revert', 'c1', 'main', 20, scene)
  insert.run('space-2', 'd1', '[]', null, '버릴 것', 'commit', null, null, 30, scene)
  db.exec(`
    INSERT INTO history_commit_images (space_id, image_id, commit_id) VALUES ('space-1', 'img-a', 'c1'), ('space-1', 'img-b', 'c2'), ('space-2', 'img-c', 'd1');
    INSERT INTO history_branches (space_id, branch_id, name, name_key, head, base, created_at, created_by, created_by_agent)
    VALUES ('space-1', 'main', 'main', 'main', 'c2', NULL, 1, NULL, NULL);
  `)
  return db
}

const rows = (db: ReturnType<typeof openDatabase>, sql: string) => db.prepare(sql).all()

describe('DB 변경 0090: 병합 커밋', () => {
  it('기존 커밋과 이미지 기록을 잃지 않고 merge 종류와 두 번째 부모 열을 더한다', () => {
    const db = oldDatabase()
    const before = rows(db, 'SELECT * FROM history_commits ORDER BY space_id, commit_id')
    const images = rows(db, 'SELECT * FROM history_commit_images ORDER BY space_id, image_id')
    expect(migrate(db, MIGRATIONS).applied).toContain('0090-merge')
    const after = rows(db, 'SELECT * FROM history_commits ORDER BY space_id, commit_id') as Record<string, unknown>[]
    expect(after.map(({ merge_parent: mp, ...rest }) => { expect(mp).toBeNull(); return rest })).toEqual(before)
    expect(rows(db, 'SELECT * FROM history_commit_images ORDER BY space_id, image_id')).toEqual(images)
    expect(rows(db, "SELECT name FROM sqlite_master WHERE name LIKE '%_copy' OR name LIKE '%_next'")).toEqual([])
    // 다시 시작해도 다시 적용하지 않는다.
    expect(migrate(db, MIGRATIONS).applied).toEqual([])
    db.close()
  })

  it('수정·삭제 막기 트리거가 다시 걸려 있고, 휴지통에 든 공간의 커밋만 지워지며 이미지 기록도 함께 지워진다', () => {
    const db = oldDatabase()
    migrate(db, MIGRATIONS)
    expect(rows(db, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'history_commits' ORDER BY name"))
      .toEqual([{ name: 'history_commits_no_delete' }, { name: 'history_commits_no_update' }])
    expect(() => db.exec("UPDATE history_commits SET message = '고침' WHERE commit_id = 'c1'")).toThrow(/immutable/)
    expect(() => db.exec("DELETE FROM history_commits WHERE commit_id = 'c1'")).toThrow(/deleted only with their space/)
    db.exec("INSERT INTO space_trash (space_id, deleted_by, deleted_at, purge_after) VALUES ('space-2', 'u-1', 1, 2)")
    db.exec("DELETE FROM history_commits WHERE space_id = 'space-2'")
    expect(rows(db, "SELECT image_id FROM history_commit_images WHERE space_id = 'space-2'")).toEqual([])
    expect(rows(db, "SELECT COUNT(*) AS n FROM history_commit_images WHERE space_id = 'space-1'")).toEqual([{ n: 2 }])
    db.close()
  })

  it('옮긴 DB에서 병합 커밋을 붙이고, merge 종류와 두 번째 부모가 어긋난 행은 DB가 받지 않는다', async () => {
    const db = oldDatabase()
    migrate(db, MIGRATIONS)
    const store = createHistoryStores(db).forSpace('space-1')
    const result = await store.append({
      branchId: MAIN_BRANCH, expectedHead: 'c2', requestId: 'r-1',
      commits: [{ author: { userId: 'u-1', name: '지원' }, coAuthors: [], message: '병합', kind: 'merge', mergeParent: 'c1', scene: homeScene }],
    })
    expect(result.commits[0]).toMatchObject({ parents: ['c2', 'c1'], kind: 'merge' })
    expect(await store.listCommits(result.commits[0]!.id, 10)).toMatchObject({ commits: [{ kind: 'merge' }, { id: 'c2' }, { id: 'c1' }] })
    const raw = db.prepare(`INSERT INTO history_commits (space_id, commit_id, parents, parent, merge_parent, author_id, co_authors,
      message, kind, created_at, scene) VALUES ('space-1', ?, '[]', NULL, ?, 'u-1', '[]', 'x', ?, 1, '{}')`)
    expect(() => raw.run('x1', null, 'merge')).toThrow(/CHECK/)
    expect(() => raw.run('x2', 'c1', 'commit')).toThrow(/CHECK/)
    expect(() => raw.run('x3', null, 'other')).toThrow(/CHECK/)
    db.close()
  })
})
