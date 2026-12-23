import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import { decryptFile } from './crypto.ts'
import { dbName, imageName, listSnapshots, readManifest, snapshotTime } from './backup.ts'
import type { BackupTarget } from './target.ts'

/**
 * 백업에서 빈 서버로 복구한다(M3-17 기준 3).
 * - 이미지를 먼저 넣고 DB를 마지막에 넣는다. DB 파일이 있으면 복구가 끝난 것이다.
 * - 복구한 DB는 sealRestoredDatabase를 거친 뒤에 놓는다. 사본 뒤에 회수한 권한이 사본에는 살아 있을 수 있기 때문이다.
 *   링크와 토큰은 소유자가 새로 만든다.
 * - 탈퇴 요청과 공간 휴지통은 사본 그대로 둔다. 유예가 지난 것은 서버가 시작할 때(매시간 정리의 첫 실행) 끝낸다.
 *   보존 기간이 유예보다 짧으므로(ops/config.ts) 정리가 끝난 사람의 탈퇴 요청은 남은 어느 사본에나 들어 있다.
 *   유예보다 오래된 사본은 allowOlderThanGrace 없이는 쓰지 않는다.
 */
export interface RestoreOptions {
  target: BackupTarget
  key: Buffer
  /** 'latest' 또는 사본 id */
  snapshot: string
  dbPath: string
  imageDir: string
  /** 탈퇴·공간 삭제 유예(ms). 이보다 오래된 사본은 거절한다. */
  graceMs: number
  allowOlderThanGrace?: boolean
  now?: () => number
}

export interface RestoreReport {
  snapshot: string
  takenAt: number
  images: number
  missingImages: number
  sessionsRemoved: number
  linksRevoked: number
  tokensRevoked: number
  /** 세대를 올린 실시간 방(브랜치) 수 */
  roomsReset: number
  /** 유예 중인 탈퇴 */
  pendingWithdrawals: number
  /** 유예가 이미 지나 서버가 시작할 때 정리할 탈퇴 */
  expiredWithdrawals: number
  expiredTrash: number
}

export class RestoreError extends Error {
  override name = 'RestoreError'
}

async function isEmptyDir(path: string): Promise<boolean> {
  try {
    const entries = await readdir(path)
    // 이미지 저장소가 처음 만드는 tmp 폴더 하나만 있는 것은 빈 것으로 본다.
    return entries.every((name) => name === 'tmp' || name === '.DS_Store')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

const tableExists = (db: DatabaseSync, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
const columnExists = (db: DatabaseSync, table: string, column: string) =>
  db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column) !== undefined

/**
 * 복구로 방의 세대를 이만큼 올린다. 사라진 미래에 되돌리기가 있었다면 탭이 그 세대 번호를 들고 있을 수 있어,
 * 1만 올리면 서로 다른 기록이 같은 세대로 보일 수 있다. 되돌리기를 백만 번 하지는 않는다.
 */
export const RESTORE_EPOCH_JUMP = 1_000_000

/** sealRestoredDatabase의 실시간 방 부분. 트랜잭션 안에서 부른다. 바꾼 브랜치 수 */
export function resetRooms(db: DatabaseSync, now: number): number {
  if (!tableExists(db, 'room_branches')) return 0
  const changed = Number(db.prepare('UPDATE room_branches SET epoch = epoch + ?, auto_commit_branch = NULL, updated_at = ?').run(RESTORE_EPOCH_JUMP, now).changes)
  // 복구한 시점의 마지막 교체 원인(예: 병합)을 남기면 다시 연결한 탭이 복구를 그 원인으로 알린다. 원인 모름(옛 문구 '되돌려져')으로 둔다.
  // 원인 열이 생기기 전의 백업이면 열이 없다. 그 백업은 나중 이전(migration)이 NULL로 더한다.
  if (columnExists(db, 'room_branches', 'reset_cause')) db.exec('UPDATE room_branches SET reset_cause = NULL')
  if (tableExists(db, 'room_clients')) db.exec('DELETE FROM room_clients')
  return changed
}

/**
 * 과거 시점의 DB(백업 복구, DB를 되돌리는 배포 되돌리기)를 놓기 전에 부른다. 시험과 운영 명령이 같은 함수를 쓴다.
 * - 접근: 세션과 로그인 시도를 지우고 공유 링크와 에이전트 토큰을 회수한다. 그 시점 뒤에 회수한 권한이 되살아나지 않게 한다.
 * - 실시간 방: 세대(epoch)를 올리고 클라이언트 기록을 지운다. 그 시점 뒤의 확정을 받은 탭은 서버보다 앞서 있어,
 *   그대로 두면 장면이 어긋나거나 다음 번호를 영원히 기다린다. 세대가 바뀌면 탭은 장면을 새로 받고
 *   보내지 못한 묶음을 파일로 보존한다(M3-8). 기록이 없는 클라이언트의 첫 묶음은 방이 그 번호부터 받는다(room.ts).
 */
export function sealRestoredDatabase(db: DatabaseSync, now: number): Pick<RestoreReport,
  'sessionsRemoved' | 'linksRevoked' | 'tokensRevoked' | 'roomsReset' | 'pendingWithdrawals' | 'expiredWithdrawals' | 'expiredTrash'> {
  db.exec('BEGIN IMMEDIATE')
  try {
    const count = (sql: string, ...params: number[]) => Number(db.prepare(sql).run(...params).changes)
    const roomsReset = resetRooms(db, now)
    // 앱 로그인 코드(M5-13)는 세션에 매여 있지만 외래 키를 끈 연결에서도 남지 않게 먼저 지운다.
    if (tableExists(db, 'app_login_codes')) count('DELETE FROM app_login_codes')
    const sessionsRemoved = count('DELETE FROM sessions')
    count('DELETE FROM login_attempts')
    if (tableExists(db, 'app_login_attempts')) count('DELETE FROM app_login_attempts')
    const linksRevoked = tableExists(db, 'share_links')
      ? count('UPDATE share_links SET revoked_at = ?, revoked_by = NULL WHERE revoked_at IS NULL', now) : 0
    const tokensRevoked = tableExists(db, 'agent_tokens')
      ? count('UPDATE agent_tokens SET revoked_at = ? WHERE revoked_at IS NULL', now) : 0
    const one = (sql: string, ...params: number[]) => Number((db.prepare(sql).get(...params) as { n: number }).n)
    const withdrawals = tableExists(db, 'user_withdrawals')
    const pendingWithdrawals = withdrawals ? one("SELECT count(*) AS n FROM user_withdrawals WHERE state = 'pending' AND purge_after > ?", now) : 0
    const expiredWithdrawals = withdrawals ? one("SELECT count(*) AS n FROM user_withdrawals WHERE state = 'pending' AND purge_after <= ?", now) : 0
    const expiredTrash = tableExists(db, 'space_trash') ? one('SELECT count(*) AS n FROM space_trash WHERE purge_after <= ?', now) : 0
    db.exec('COMMIT')
    return { sessionsRemoved, linksRevoked, tokensRevoked, roomsReset, pendingWithdrawals, expiredWithdrawals, expiredTrash }
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export async function restoreBackup(options: RestoreOptions): Promise<RestoreReport> {
  const now = options.now ?? Date.now
  const { target, key } = options
  if (existsSync(options.dbPath) || existsSync(`${options.dbPath}-wal`)) throw new RestoreError(`DB가 이미 있다: ${options.dbPath}. 빈 곳에만 복구한다`)
  if (!(await isEmptyDir(options.imageDir))) throw new RestoreError(`이미지 폴더가 비어 있지 않다: ${options.imageDir}`)

  const complete = (await listSnapshots(target)).filter((s) => s.complete).map((s) => s.id)
  if (complete.length === 0) throw new RestoreError('끝난 사본이 없다')
  const id = options.snapshot === 'latest' ? complete.at(-1)! : options.snapshot
  if (!complete.includes(id)) throw new RestoreError(`사본 ${id}가 없거나 끝나지 않았다`)
  const takenAt = snapshotTime(id)!
  if (now() - takenAt > options.graceMs && !options.allowOlderThanGrace) {
    throw new RestoreError('탈퇴·삭제 유예보다 오래된 사본이다. 정리가 끝난 사람의 자료가 되살아날 수 있어 --allow-older-than-grace가 필요하다')
  }

  const dbDir = dirname(options.dbPath)
  await mkdir(dbDir, { recursive: true, mode: 0o700 })
  const work = join(dbDir, `.restore-${randomBytes(6).toString('hex')}`)
  await mkdir(work, { mode: 0o700 })
  // 중간에 실패하면 이번에 넣은 이미지를 치워 빈 곳으로 되돌린다. 남겨 두면 다시 복구할 때 '비어 있지 않다'로 막힌다.
  const placed: string[] = []
  const createdDirs: string[] = []
  let done = false
  try {
    const manifest = await readManifest(target, key, id, work)

    // DB를 먼저 풀어 검사한다. 이미지보다 작고, 사본이 상했는지 가장 먼저 알 수 있다.
    const sealedDb = join(work, 'db.enc')
    if (!(await target.get(dbName(id), sealedDb))) throw new RestoreError(`사본 ${id}의 DB가 없다`)
    const plainDb = join(work, 'db.sqlite')
    await decryptFile(key, dbName(id), sealedDb, plainDb, { gzip: true })
    await rm(sealedDb, { force: true })
    const db = new DatabaseSync(plainDb)
    let sealed
    try {
      const check = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }
      if (check.integrity_check !== 'ok') throw new RestoreError(`복구한 DB 검사 실패: ${check.integrity_check}`)
      sealed = sealRestoredDatabase(db, now())
    } finally {
      db.close()
    }

    if (!existsSync(options.imageDir)) {
      await mkdir(options.imageDir, { recursive: true })
      createdDirs.push(options.imageDir)
    }
    let images = 0
    let missingImages = 0
    for (const hash of manifest.images) {
      const name = imageName(key, hash)
      const sealedImage = join(work, 'image.enc')
      if (!(await target.get(name, sealedImage))) {
        missingImages++
        continue
      }
      const dir = join(options.imageDir, hash.slice(0, 2))
      if (!existsSync(dir)) {
        await mkdir(dir)
        createdDirs.push(dir)
      }
      const plain = join(work, 'image')
      await decryptFile(key, name, sealedImage, plain)
      if ((await sha256File(plain)) !== hash) throw new RestoreError(`이미지 ${hash.slice(0, 12)}…의 내용이 해시와 다르다`)
      const final = join(dir, hash)
      await rename(plain, final)
      placed.push(final)
      await rm(sealedImage, { force: true })
      images++
    }

    await rename(plainDb, options.dbPath)
    done = true
    return { snapshot: id, takenAt, images, missingImages, ...sealed }
  } finally {
    await rm(work, { recursive: true, force: true })
    if (!done) {
      for (const file of placed) await rm(file, { force: true })
      for (const dir of createdDirs.reverse()) await rm(dir, { recursive: true, force: true })
    }
  }
}

/**
 * DB가 바뀌었는지 가늠하는 값(방의 번호와 세대, 세션·링크·토큰·탈퇴의 수와 마지막 시각).
 * 실패한 배포가 DB를 되돌릴 때, 실패한 버전이 그사이 무엇을 받았으면 sealRestoredDatabase를 해야 한다.
 */
export function databaseFingerprint(path: string): string {
  if (!existsSync(path)) return ''
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const parts: unknown[] = []
    const add = (table: string, sql: string) => { if (tableExists(db, table)) parts.push(db.prepare(sql).all()) }
    add('room_branches', 'SELECT space_id, branch_id, seq, epoch FROM room_branches ORDER BY space_id, branch_id')
    add('sessions', 'SELECT count(*) AS n, max(created_at) AS t FROM sessions')
    add('share_links', 'SELECT count(*) AS n, count(revoked_at) AS r FROM share_links')
    add('agent_tokens', 'SELECT count(*) AS n, count(revoked_at) AS r FROM agent_tokens')
    add('user_withdrawals', "SELECT count(*) AS n, max(requested_at) AS t FROM user_withdrawals")
    add('users', 'SELECT count(*) AS n, count(deleted_at) AS d FROM users')
    return JSON.stringify(parts)
  } finally {
    db.close()
  }
}

/** 파일로 있는 DB를 열어 sealRestoredDatabase를 한다(서버가 멈춘 상태에서). */
export function sealDatabaseFile(path: string, now: number) {
  const db = new DatabaseSync(path)
  try {
    return sealRestoredDatabase(db, now)
  } finally {
    db.close()
  }
}
