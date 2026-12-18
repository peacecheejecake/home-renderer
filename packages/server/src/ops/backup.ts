import { randomBytes } from 'node:crypto'
import { closeSync, openSync, statfsSync, writeSync } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { backup as sqliteBackup, DatabaseSync } from 'node:sqlite'
import { blindName, decryptBytes, encryptBytes, encryptFile } from './crypto.ts'
import { writeBackupStatus } from './status.ts'
import type { BackupTarget } from './target.ts'

/**
 * 매시간 백업(M3-17 기준 2).
 * - DB는 SQLite 온라인 백업으로 일관된 사본을 만든다(서버가 돌고 있어도 된다). 압축한 뒤 암호화한다.
 * - 이미지는 사본 DB의 images 표에 있는 것 중 대상에 아직 없는 것만 올린다. 내용 해시 이름이라 한 번 올리면 바뀌지 않는다.
 * - 목록(manifest)을 마지막에 올린다. 목록이 없는 사본은 끝나지 않은 것으로 보고 복구에 쓰지 않는다.
 * - 보존 기간이 지난 사본을 지우고, 남은 사본 어디에도 없는 이미지를 지운다.
 */
export interface BackupOptions {
  dbPath: string
  imageDir: string
  target: BackupTarget
  key: Buffer
  stateDir: string
  keepHours: number
  keepDays: number
  now?: () => number
  /** 사본을 만들기 전에 상태 폴더에 남아 있어야 하는 여유(byte). 기본 64MB */
  reserveBytes?: number
  /** 시험용: 상태 폴더의 남은 공간 */
  freeBytes?: (path: string) => number
}

export interface Manifest {
  version: 1
  id: string
  createdAt: number
  /** 이 사본 DB의 images 표에 있는 해시 */
  images: string[]
  /** 이 사본 DB에 적용된 DB 변경 */
  migrations: string[]
}

export interface BackupResult {
  snapshot: string
  uploadedImages: number
  missingImages: number
  dbBytes: number
  pruned: string[]
  prunedImages: number
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** 하루 사본을 고를 때 쓰는 날짜의 시간대. 운영자가 한국에 있으므로 한국 날짜로 나눈다. */
const DAY_OFFSET_MS = 9 * HOUR_MS

export const snapshotPrefix = (id: string) => `snapshots/${id}/`
export const dbName = (id: string) => `snapshots/${id}/db.enc`
export const manifestName = (id: string) => `snapshots/${id}/manifest.enc`
export const imageName = (key: Buffer, hash: string) => `images/${blindName(key, hash)}.enc`

/** 사본 id. 시각 순으로 정렬되고 백업 이름 규칙(소문자, 숫자, -)을 지킨다. 예: 20261218-132332-123 */
export function snapshotId(at: number): string {
  const iso = new Date(at).toISOString() // 2026-12-18T13:23:32.123Z
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}-${iso.slice(20, 23)}`
}

export function snapshotTime(id: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})$/.exec(id)
  if (!m) return null
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7]))
}

/**
 * 남길 사본을 고른다. 가장 새 사본은 늘 남긴다. keepHours 안의 사본은 모두, keepDays 안에서는 (한국) 날짜마다 가장 새 것 하나를 남긴다.
 */
export function snapshotsToKeep(ids: readonly string[], now: number, keepHours: number, keepDays: number): Set<string> {
  const dated = ids.map((id) => ({ id, at: snapshotTime(id) })).filter((s): s is { id: string; at: number } => s.at !== null)
    .sort((a, b) => b.at - a.at)
  const keep = new Set<string>()
  if (dated.length > 0) keep.add(dated[0]!.id)
  const days = new Set<number>()
  for (const s of dated) {
    const age = now - s.at
    if (age <= keepHours * HOUR_MS) keep.add(s.id)
    if (age <= keepDays * DAY_MS) {
      const day = Math.floor((s.at + DAY_OFFSET_MS) / DAY_MS)
      if (!days.has(day)) {
        days.add(day)
        keep.add(s.id)
      }
    }
  }
  return keep
}

/** 대상의 사본 id와 끝났는지(목록이 있는지) */
export async function listSnapshots(target: BackupTarget): Promise<{ id: string; complete: boolean }[]> {
  const names = await target.list('snapshots/')
  const found = new Map<string, boolean>()
  for (const name of names) {
    const [, id, file] = name.split('/')
    if (!id || snapshotTime(id) === null) continue
    found.set(id, (found.get(id) ?? false) || file === 'manifest.enc')
  }
  return [...found].map(([id, complete]) => ({ id, complete })).sort((a, b) => (a.id < b.id ? -1 : 1))
}

export async function readManifest(target: BackupTarget, key: Buffer, id: string, workDir: string): Promise<Manifest> {
  const temp = join(workDir, `manifest-${randomBytes(6).toString('hex')}`)
  try {
    if (!(await target.get(manifestName(id), temp))) throw new Error(`사본 ${id}의 목록이 없다`)
    const manifest = JSON.parse(decryptBytes(key, manifestName(id), await readFile(temp)).toString('utf8')) as Manifest
    if (manifest.version !== 1 || manifest.id !== id || !Array.isArray(manifest.images)) throw new Error(`사본 ${id}의 목록 형식이 잘못되었다`)
    return manifest
  } finally {
    await rm(temp, { force: true })
  }
}

/** 한 번에 하나만 돌게 상태 폴더에 잠금 파일을 둔다. 2시간 넘은 잠금은 죽은 실행이 남긴 것으로 본다. */
async function lock(stateDir: string, now: number): Promise<() => Promise<void>> {
  const path = join(stateDir, 'backup.lock')
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600)
      writeSync(fd, `${process.pid} ${now}\n`)
      closeSync(fd)
      return () => rm(path, { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const info = await stat(path).catch(() => null)
      if (info && now - info.mtimeMs > 2 * HOUR_MS) await rm(path, { force: true })
      else break
    }
  }
  throw new Error('다른 백업이 돌고 있다')
}

const imagePath = (imageDir: string, hash: string) => join(imageDir, hash.slice(0, 2), hash)

/** 백업을 한 번 한다. 성공과 실패를 상태 파일에 남긴다. */
export async function runBackup(options: BackupOptions): Promise<BackupResult> {
  const now = options.now ?? Date.now
  await mkdir(options.stateDir, { recursive: true, mode: 0o700 })
  let release: (() => Promise<void>) | null = null
  try {
    release = await lock(options.stateDir, now())
    const result = await backupOnce(options, now)
    writeBackupStatus(options.stateDir, {
      lastSuccessAt: now(), lastSnapshot: result.snapshot, missingImages: result.missingImages,
    })
    return result
  } catch (error) {
    writeBackupStatus(options.stateDir, { lastFailureAt: now(), lastError: error instanceof Error ? error.message : String(error) })
    throw error
  } finally {
    await release?.()
  }
}

async function backupOnce(options: BackupOptions, now: () => number): Promise<BackupResult> {
  const { target, key } = options
  const work = join(options.stateDir, `work-${randomBytes(6).toString('hex')}`)
  await mkdir(work, { mode: 0o700 })
  try {
    const dbSize = await stat(options.dbPath).then((s) => s.size, () => {
      throw new Error('DB 파일이 없다')
    })
    const free = (options.freeBytes ?? ((path: string) => {
      const s = statfsSync(path)
      return s.bavail * s.bsize
    }))(options.stateDir)
    // 사본과 압축·암호화한 파일이 함께 놓일 자리
    const needed = dbSize * 2 + (options.reserveBytes ?? 64 * 1024 * 1024)
    if (free < needed) throw new Error(`백업 임시 공간이 부족하다(남은 ${Math.floor(free / 1024 / 1024)}MB, 필요 ${Math.ceil(needed / 1024 / 1024)}MB)`)

    const id = snapshotId(now())
    const copy = join(work, 'db.sqlite')
    const source = new DatabaseSync(options.dbPath, { readOnly: true })
    try {
      await sqliteBackup(source, copy)
    } finally {
      source.close()
    }
    let images: string[]
    let migrations: string[]
    const check = new DatabaseSync(copy)
    try {
      const result = check.prepare('PRAGMA quick_check').get() as { quick_check: string }
      if (result.quick_check !== 'ok') throw new Error(`DB 사본 검사 실패: ${result.quick_check}`)
      images = (check.prepare('SELECT hash FROM images ORDER BY hash').all() as { hash: string }[]).map((r) => r.hash)
      migrations = (check.prepare('SELECT id FROM schema_migrations ORDER BY id').all() as { id: string }[]).map((r) => r.id)
      // 사본을 한 파일로 만든다(WAL 모드면 복구할 때 -wal 파일이 필요 없게).
      check.exec('PRAGMA journal_mode = DELETE')
    } finally {
      check.close()
    }

    const present = new Set(await target.list('images/'))
    let uploadedImages = 0
    let missingImages = 0
    for (const hash of images) {
      const name = imageName(key, hash)
      if (present.has(name)) continue
      const sourceFile = imagePath(options.imageDir, hash)
      if (!(await stat(sourceFile).then((s) => s.isFile(), () => false))) {
        missingImages++
        continue
      }
      const sealed = join(work, `image-${hash}`)
      await encryptFile(key, name, sourceFile, sealed)
      await target.put(name, sealed)
      await rm(sealed, { force: true })
      present.add(name)
      uploadedImages++
    }

    const sealedDb = join(work, 'db.enc')
    await encryptFile(key, dbName(id), copy, sealedDb, { gzip: true })
    const dbBytes = (await stat(sealedDb)).size
    await target.put(dbName(id), sealedDb)
    const manifest: Manifest = { version: 1, id, createdAt: now(), images, migrations }
    const sealedManifest = join(work, 'manifest.enc')
    await writeFile(sealedManifest, encryptBytes(key, manifestName(id), Buffer.from(JSON.stringify(manifest))), { mode: 0o600 })
    await target.put(manifestName(id), sealedManifest)

    const { pruned, prunedImages } = await prune(options, now(), work)
    return { snapshot: id, uploadedImages, missingImages, dbBytes, pruned, prunedImages }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** 보존 기간이 지난 사본과, 남은 사본 어디에도 없는 이미지를 지운다. */
async function prune(options: BackupOptions, now: number, work: string): Promise<{ pruned: string[]; prunedImages: number }> {
  const { target, key } = options
  const snapshots = await listSnapshots(target)
  const complete = snapshots.filter((s) => s.complete).map((s) => s.id)
  const keep = snapshotsToKeep(complete, now, options.keepHours, options.keepDays)
  const pruned: string[] = []
  for (const s of snapshots) {
    const at = snapshotTime(s.id)!
    // 끝나지 않은 사본은 하루가 지나면 버린다(다른 실행이 아직 올리는 중일 수 있어 바로 지우지 않는다).
    const drop = s.complete ? !keep.has(s.id) : now - at > DAY_MS
    if (!drop) continue
    // 목록을 먼저 지워, 중간에 멈춰도 반쪽 사본이 끝난 사본으로 보이지 않게 한다.
    await target.delete(manifestName(s.id))
    for (const name of await target.list(snapshotPrefix(s.id))) await target.delete(name)
    pruned.push(s.id)
  }
  const wanted = new Set<string>()
  for (const id of keep) {
    const manifest = await readManifest(target, key, id, work)
    for (const hash of manifest.images) wanted.add(imageName(key, hash))
  }
  let prunedImages = 0
  for (const name of await target.list('images/')) {
    if (wanted.has(name)) continue
    await target.delete(name)
    prunedImages++
  }
  return { pruned, prunedImages }
}
