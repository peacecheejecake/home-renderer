import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from './sqlite.ts'

/**
 * DB 변경 하나. 한 번 배포한 변경은 고치지 않고 새 변경을 더한다. 내용이 바뀌면 시작할 때 실패한다.
 * id 순서(문자열)로 적용한다. 서버 task마다 번호 구간을 나눠 쓴다(0001~0009는 M3-5).
 * sql 안에 BEGIN, COMMIT, PRAGMA를 쓰지 않는다. 실행기가 트랜잭션으로 감싸므로 중간에 실패하면 그 변경 전체가 되돌아간다.
 */
export interface Migration {
  id: string
  sql: string
}

export interface MigrateResult {
  /** 이번에 적용한 변경 */
  applied: string[]
  /** DB에는 적용되어 있지만 이 프로그램이 모르는 변경. 새 버전에서 이전 버전으로 되돌린 경우다 */
  unknown: string[]
}

const checksum = (sql: string) => createHash('sha256').update(sql).digest('hex')

/**
 * 아직 적용하지 않은 변경을 하나씩 적용한다. 여러 번, 여러 프로세스에서 동시에 불러도 각 변경은 한 번만 적용된다.
 * 변경 하나가 실패하면 그 변경은 아무것도 남기지 않고 던진다. 앞서 성공한 변경은 남는다.
 */
export function migrate(db: DatabaseSync, migrations: readonly Migration[], now: () => number = Date.now): MigrateResult {
  const ids = migrations.map((m) => m.id)
  if (new Set(ids).size !== ids.length) throw new Error('DB 변경 id가 겹친다')
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  ) STRICT`)
  const find = db.prepare('SELECT checksum FROM schema_migrations WHERE id = ?')
  const insert = db.prepare('INSERT INTO schema_migrations (id, checksum, applied_at) VALUES (?, ?, ?)')
  const applied: string[] = []
  for (const migration of [...migrations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const sum = checksum(migration.sql)
    // 확인을 트랜잭션 안에서 해야, 동시에 시작한 다른 프로세스가 먼저 적용한 변경을 다시 적용하지 않는다.
    const done = transaction(db, () => {
      const row = find.get(migration.id) as { checksum: string } | undefined
      if (row) {
        if (row.checksum !== sum) throw new Error(`이미 적용한 DB 변경 ${migration.id}의 내용이 바뀌었다`)
        return false
      }
      try {
        db.exec(migration.sql)
      } catch (error) {
        throw new Error(`DB 변경 ${migration.id}를 적용하지 못했다: ${(error as Error).message}`, { cause: error })
      }
      insert.run(migration.id, sum, now())
      return true
    })
    if (done) applied.push(migration.id)
  }
  const known = new Set(ids)
  const unknown = (db.prepare('SELECT id FROM schema_migrations ORDER BY id').all() as { id: string }[])
    .map((row) => row.id)
    .filter((id) => !known.has(id))
  return { applied, unknown }
}
