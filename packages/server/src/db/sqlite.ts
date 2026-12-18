import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * SQLite 파일을 연다. ':memory:'는 시험용이다.
 * node:sqlite는 Node 24에서 아직 출시 후보 단계라(계획 5장 위험 7) 이 파일과 sqlite-store.ts 밖에서는 쓰지 않는다.
 */
export function openDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  // WAL은 읽기가 쓰기를 기다리지 않게 하고, 다른 프로세스(백업, 두 번째 시작)가 잠근 동안에는 잠시 기다린다.
  db.exec('PRAGMA busy_timeout = 5000')
  useWal(db, 5000)
  db.exec('PRAGMA foreign_keys = ON')
  return db
}

/**
 * WAL로 바꾼다. 새 DB를 여러 프로세스가 동시에 열면 이 바꾸기는 busy_timeout을 기다리지 않고 바로 'database is locked'로
 * 실패할 수 있어(M3-18에서 재현), 그만큼 직접 다시 시도한다.
 */
function useWal(db: DatabaseSync, waitMs: number) {
  const deadline = Date.now() + waitMs
  const pause = new Int32Array(new SharedArrayBuffer(4))
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode = WAL')
      return
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== SQLITE_BUSY || Date.now() > deadline) throw error
      Atomics.wait(pause, 0, 0, 10 + Math.random() * 20)
    }
  }
}

const SQLITE_BUSY = 5

/** fn을 한 트랜잭션으로 실행한다. 던지면 모두 되돌린다. 쓰기 잠금을 먼저 잡아 확인과 쓰기 사이에 다른 연결이 끼지 못하게 한다. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    // 디스크가 차면(SQLITE_FULL) SQLite가 트랜잭션을 스스로 되돌린다. 그때 ROLLBACK을 또 부르면
    // 'no transaction is active'가 원래 오류를 가리므로 열려 있을 때만 되돌린다(M3-17 기준 4).
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
