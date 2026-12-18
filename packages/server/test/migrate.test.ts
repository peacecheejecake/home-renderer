import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate, type Migration } from '../src/db/migrate.ts'
import { MIGRATIONS } from '../src/db/migrations/index.ts'
import { openDatabase } from '../src/db/sqlite.ts'
import { createSqliteStore } from '../src/sqlite-store.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hr-server-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const tables = (path: string) => {
  const db = openDatabase(path)
  try {
    return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name)
  } finally {
    db.close()
  }
}

describe('DB 변경(M3-5 기준 6)', () => {
  it('여러 번 시작해도 DB 변경은 한 번만 적용되고 자료가 남는다', async () => {
    const path = join(dir, 'a.sqlite')
    const first = createSqliteStore(path)
    expect(first.migrations).toEqual({ applied: MIGRATIONS.map((m) => m.id), unknown: [] })
    const user = await first.upsertUser({ provider: 'fake', subject: 's', email: null, name: 'n' }, 1)
    await first.close()
    for (let i = 0; i < 3; i++) {
      const again = createSqliteStore(path)
      expect(again.migrations).toEqual({ applied: [], unknown: [] })
      expect(await again.getUser(user.id)).toMatchObject({ name: 'n' })
      await again.close()
    }
  })

  it('중간에 실패한 변경은 아무것도 남기지 않고, 앞서 성공한 변경은 남는다', () => {
    const path = join(dir, 'b.sqlite')
    const ok: Migration = { id: '0001-a', sql: 'CREATE TABLE a (x INTEGER) STRICT;' }
    const broken: Migration = { id: '0002-b', sql: 'CREATE TABLE b (x INTEGER) STRICT; INSERT INTO a VALUES (1); INSERT INTO missing VALUES (1);' }
    const db = openDatabase(path)
    expect(() => migrate(db, [ok, broken])).toThrow(/0002-b/)
    db.close()
    expect(tables(path)).toEqual(['a', 'schema_migrations'])
    const check = openDatabase(path)
    expect(check.prepare('SELECT COUNT(*) AS n FROM a').get()).toEqual({ n: 0 })
    expect(check.prepare('SELECT id FROM schema_migrations').all()).toEqual([{ id: '0001-a' }])
    // 고친 변경으로 다시 시작하면 그것만 적용된다.
    const fixed: Migration = { id: '0002-b', sql: 'CREATE TABLE b (x INTEGER) STRICT; INSERT INTO a VALUES (1);' }
    expect(migrate(check, [ok, fixed]).applied).toEqual(['0002-b'])
    expect(check.prepare('SELECT COUNT(*) AS n FROM a').get()).toEqual({ n: 1 })
    check.close()
  })

  it('이미 적용한 변경의 내용이 바뀌면 시작하지 않는다', () => {
    const db = openDatabase(join(dir, 'c.sqlite'))
    migrate(db, [{ id: '0001-a', sql: 'CREATE TABLE a (x INTEGER);' }])
    expect(() => migrate(db, [{ id: '0001-a', sql: 'CREATE TABLE a (y INTEGER);' }])).toThrow(/바뀌었다/)
    db.close()
  })

  it('이 프로그램이 모르는 변경이 DB에 있으면 알려 준다', () => {
    const db = openDatabase(join(dir, 'd.sqlite'))
    migrate(db, [{ id: '0001-a', sql: 'CREATE TABLE a (x INTEGER);' }, { id: '0002-b', sql: 'CREATE TABLE b (x INTEGER);' }])
    expect(migrate(db, [{ id: '0001-a', sql: 'CREATE TABLE a (x INTEGER);' }])).toEqual({ applied: [], unknown: ['0002-b'] })
    db.close()
  })

  it('같은 id가 둘이면 시작하지 않는다', () => {
    const db = openDatabase(':memory:')
    expect(() => migrate(db, [{ id: '1', sql: '' }, { id: '1', sql: '' }])).toThrow(/겹친다/)
    db.close()
  })

  it('여러 프로세스가 동시에 시작해도 각 변경은 한 번만 적용된다', async () => {
    const path = join(dir, 'e.sqlite')
    const migrateUrl = new URL('../src/db/migrate.ts', import.meta.url).href
    const sqliteUrl = new URL('../src/db/sqlite.ts', import.meta.url).href
    // 두 번 적용되면 CREATE TABLE이 실패한다. 오래 걸리는 변경으로 겹칠 틈을 넓힌다.
    const script = `
      import { migrate } from ${JSON.stringify(migrateUrl)}
      import { openDatabase } from ${JSON.stringify(sqliteUrl)}
      const db = openDatabase(${JSON.stringify(path)})
      const slow = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000) INSERT INTO t SELECT i FROM n;"
      const result = migrate(db, [
        { id: '0001', sql: 'CREATE TABLE t (i INTEGER);' + slow },
        { id: '0002', sql: 'CREATE TABLE u (i INTEGER);' },
      ])
      process.stdout.write(JSON.stringify(result.applied))
    `
    const run = () => new Promise<string[]>((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      let err = ''
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (err += d))
      child.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))))
    })
    const results = await Promise.all([run(), run(), run(), run()])
    expect(results.flat().sort()).toEqual(['0001', '0002'])
    const db = openDatabase(path)
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 200000 })
    db.close()
  }, 30_000)
})
