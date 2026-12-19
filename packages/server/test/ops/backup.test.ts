import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createDiskAiInputFiles } from '../../src/ai/inputs.ts'
import { MIGRATIONS } from '../../src/db/migrations/index.ts'
import { createDiskImageFiles } from '../../src/images/files.ts'
import { SPACE_IMAGE_LIMITS } from '../../src/images/format.ts'
import { ImageService } from '../../src/images/service.ts'
import { createUrlSigner } from '../../src/images/signing.ts'
import { dbName, imageName, listSnapshots, manifestName, readManifest, runBackup, snapshotId, snapshotsToKeep } from '../../src/ops/backup.ts'
import { loadOpsConfig } from '../../src/ops/config.ts'
import { BackupKeyError, decryptBytes, decryptFile, encryptBytes, encryptFile } from '../../src/ops/crypto.ts'
import { restoreBackup, RestoreError } from '../../src/ops/restore.ts'
import { evaluateAlerts, OpsMonitor, readBackupStatus, type Alert } from '../../src/ops/status.ts'
import { createDirTarget } from '../../src/ops/target.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'
import { hashToken, newToken } from '../../src/tokens.ts'
import { png } from '../image-fixtures.ts'

let dir: string
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})
const fresh = () => (dir = mkdtempSync(join(tmpdir(), 'hr-ops-')))
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

describe('백업 암호화', () => {
  it('파일을 압축·암호화했다 풀면 같고, 바뀌거나 다른 이름·다른 열쇠면 풀리지 않는다', async () => {
    fresh()
    const key = randomBytes(32)
    const plain = join(dir, 'plain')
    const data = Buffer.concat([Buffer.from('home-renderer '.repeat(5000)), randomBytes(5000)])
    writeFileSync(plain, data)
    const sealed = join(dir, 'sealed')
    await encryptFile(key, 'snapshots/x/db.enc', plain, sealed, { gzip: true })
    const bytes = readFileSync(sealed)
    expect(bytes.includes(Buffer.from('home-renderer'))).toBe(false)
    expect(bytes.length).toBeLessThan(data.length)
    await decryptFile(key, 'snapshots/x/db.enc', sealed, join(dir, 'out'), { gzip: true })
    expect(readFileSync(join(dir, 'out')).equals(data)).toBe(true)

    await expect(decryptFile(key, 'snapshots/y/db.enc', sealed, join(dir, 'out2'), { gzip: true })).rejects.toBeInstanceOf(BackupKeyError)
    await expect(decryptFile(randomBytes(32), 'snapshots/x/db.enc', sealed, join(dir, 'out3'), { gzip: true })).rejects.toThrow(/다른 열쇠/)
    const tampered = Buffer.from(bytes)
    tampered[100] = tampered[100]! ^ 1
    writeFileSync(join(dir, 'tampered'), tampered)
    await expect(decryptFile(key, 'snapshots/x/db.enc', join(dir, 'tampered'), join(dir, 'out4'), { gzip: true })).rejects.toBeInstanceOf(BackupKeyError)
    // 확인에 실패하면 결과 파일도, 반쪽 임시 파일도 남지 않는다.
    expect(readdirSync(dir).filter((name) => name.startsWith('out'))).toEqual(['out'])

    const small = encryptBytes(key, 'm', Buffer.from('{"a":1}'))
    expect(decryptBytes(key, 'm', small).toString()).toBe('{"a":1}')
    expect(() => decryptBytes(key, 'n', small)).toThrow(BackupKeyError)
  })
})

describe('보존 기간(M3-17에서 정함: 48시간은 매시간, 14일은 하루 하나)', () => {
  it('최근 48시간의 모든 사본과 그 앞 14일의 날마다 가장 새 사본, 그리고 가장 새 사본을 남긴다', () => {
    const now = Date.UTC(2026, 11, 18, 12)
    const ids: string[] = []
    for (let h = 0; h < 24 * 20; h++) ids.push(snapshotId(now - h * HOUR))
    const keep = snapshotsToKeep(ids, now, 48, 14)
    const ages = [...keep].map((id) => (now - Date.UTC(Number(id.slice(0, 4)), Number(id.slice(4, 6)) - 1, Number(id.slice(6, 8)), Number(id.slice(9, 11)))) / HOUR)
    expect(ages.filter((a) => a <= 48)).toHaveLength(49)
    const older = ages.filter((a) => a > 48)
    // 48시간 앞에서 14일 안의 날짜마다 하나(한국 날짜로 하루에 하나)
    expect(older.length).toBeGreaterThanOrEqual(11)
    expect(older.length).toBeLessThanOrEqual(13)
    expect(Math.max(...older)).toBeLessThanOrEqual(14 * 24)
    // 오래 멈춰 있었어도 가장 새 사본은 지우지 않는다.
    expect(snapshotsToKeep([snapshotId(now - 100 * DAY)], now, 48, 14).size).toBe(1)
  })

  it('보존 기간이 탈퇴·삭제 유예보다 길면 설정을 거절한다', () => {
    expect(loadOpsConfig({}).backup).toBeNull()
    expect(() => loadOpsConfig({ HOME_RENDERER_BACKUP_KEEP_DAYS: '30' })).toThrow(/유예/)
    expect(() => loadOpsConfig({ HOME_RENDERER_SPACE_GRACE_DAYS: '7', HOME_RENDERER_BACKUP_KEEP_DAYS: '14' })).toThrow(/유예/)
    expect(() => loadOpsConfig({ HOME_RENDERER_BACKUP_TARGET: '/b', HOME_RENDERER_DB: '/d/db.sqlite' })).toThrow(/BACKUP_KEY/)
    expect(() => loadOpsConfig({ HOME_RENDERER_BACKUP_TARGET: 'b', HOME_RENDERER_DB: '/d/db.sqlite', HOME_RENDERER_BACKUP_KEY: randomBytes(32).toString('base64url') })).toThrow(/절대 경로/)
    const key = randomBytes(32).toString('base64url')
    const config = loadOpsConfig({ HOME_RENDERER_BACKUP_TARGET: '/backups', HOME_RENDERER_DB: '/data/db.sqlite', HOME_RENDERER_BACKUP_KEY: key })
    expect(config.backup).toMatchObject({ target: { kind: 'dir', path: '/backups' }, stateDir: '/data/backup-state', keepHours: 48, keepDays: 14, staleMs: 120 * 60 * 1000 })
    expect(loadOpsConfig({ HOME_RENDERER_BACKUP_TARGET: 's3://home-backups/prod', HOME_RENDERER_DB: '/d/db.sqlite', HOME_RENDERER_BACKUP_KEY: key }).backup?.target)
      .toEqual({ kind: 's3', bucket: 'home-backups', prefix: 'prod', endpoint: null })
    // 열쇠 값은 오류 문장에 나오지 않는다.
    try {
      loadOpsConfig({ HOME_RENDERER_BACKUP_TARGET: '/b', HOME_RENDERER_DB: '/d/db.sqlite', HOME_RENDERER_BACKUP_KEY: 'short-secret-value' })
    } catch (error) {
      expect((error as Error).message).not.toContain('short-secret-value')
    }
  })
})

/** 사용자 둘, 공간 하나, 이미지 하나, 세션·링크·토큰이 있는 서버 DB */
async function seed(dbPath: string, imageDir: string, now: number) {
  const store = createSqliteStore(dbPath, { now: () => now })
  const owner = await store.upsertUser({ provider: 'fake', subject: 'owner', email: 'o@example.com', name: '주인' }, now)
  const space = await store.createSpace({ name: '우리 집', ownerId: owner.id, now })
  await store.createSession({ tokenHash: hashToken(newToken()), userId: owner.id, createdAt: now, expiresAt: now + DAY })
  const images = new ImageService({ db: store.db, files: createDiskImageFiles(imageDir), signer: createUrlSigner(), now: () => now })
  const uploaded = await images.upload({ kind: 'space', spaceId: space.id }, png({ seed: 1 }), SPACE_IMAGE_LIMITS)
  store.db.prepare(`INSERT INTO share_links (id, space_id, kind, token_hash, created_by, created_at) VALUES ('l1', ?, 'read', ?, ?, ?)`)
    .run(space.id, hashToken(newToken()), owner.id, now)
  store.db.prepare(`INSERT INTO agent_tokens (id, user_id, token_hash, name, all_homes, access, photos, library, created_at, expires_at)
    VALUES ('t1', ?, ?, 'codex', 1, 'write', 0, 'none', ?, ?)`).run(owner.id, hashToken(newToken()), now, now + DAY)
  return { store, images, owner, space, imageId: uploaded.id }
}

describe('백업과 복구(로컬 폴더 대상)', () => {
  it('DB와 이미지를 올리고, 새 이미지만 더 올리고, 빈 곳에 복구하면 권한을 모두 끊는다', async () => {
    fresh()
    let now = Date.UTC(2026, 11, 18, 3)
    const dbPath = join(dir, 'data', 'db.sqlite')
    const imageDir = join(dir, 'data', 'images')
    const { store, images, space } = await seed(dbPath, imageDir, now)
    const target = createDirTarget(join(dir, 'backups'))
    const key = randomBytes(32)
    const stateDir = join(dir, 'state')
    const base = { dbPath, imageDir, target, key, stateDir, keepHours: 48, keepDays: 14, now: () => now }

    // 서버가 DB를 연 채로(WAL) 백업한다.
    const first = await runBackup(base)
    expect(first).toMatchObject({ uploadedImages: 1, missingImages: 0, pruned: [] })
    expect(readBackupStatus(stateDir)).toMatchObject({ lastSuccessAt: now, lastSnapshot: first.snapshot, lastFailureAt: null })
    // 대상의 이름에도 내용에도 이미지 해시나 DB 내용이 그대로 드러나지 않는다.
    const names = await target.list('')
    const hash = (store.db.prepare('SELECT hash FROM images').get() as { hash: string }).hash
    expect(names.some((n) => n.includes(hash))).toBe(false)
    expect(names).toContain(dbName(first.snapshot))
    expect(names).toContain(manifestName(first.snapshot))
    const sealedDb = readFileSync(join(dir, 'backups', ...dbName(first.snapshot).split('/')))
    expect(sealedDb.includes(Buffer.from('o@example.com'))).toBe(false)

    now += HOUR
    const second = await runBackup(base)
    expect(second.uploadedImages).toBe(0)
    await images.upload({ kind: 'space', spaceId: space.id }, png({ seed: 2 }), SPACE_IMAGE_LIMITS)
    now += HOUR
    const third = await runBackup(base)
    expect(third.uploadedImages).toBe(1)
    expect((await target.list('images/')).length).toBe(2)
    await store.close()

    const restoredDb = join(dir, 'restored', 'db.sqlite')
    const restoredImages = join(dir, 'restored', 'images')
    const report = await restoreBackup({ target, key, snapshot: 'latest', dbPath: restoredDb, imageDir: restoredImages, graceMs: 30 * DAY, now: () => now })
    expect(report).toMatchObject({ snapshot: third.snapshot, images: 2, missingImages: 0, sessionsRemoved: 1, linksRevoked: 1, tokensRevoked: 1 })
    const db = new DatabaseSync(restoredDb)
    expect(db.prepare('SELECT count(*) AS n FROM sessions').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT count(*) AS n FROM share_links WHERE revoked_at IS NULL').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT count(*) AS n FROM agent_tokens WHERE revoked_at IS NULL').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT name FROM spaces').get()).toEqual({ name: '우리 집' })
    db.close()
    const files = createDiskImageFiles(restoredImages)
    expect((await files.get(hash))?.equals(png({ seed: 1 }))).toBe(true)

    // 이미 있는 곳에는 복구하지 않는다.
    await expect(restoreBackup({ target, key, snapshot: 'latest', dbPath: restoredDb, imageDir: join(dir, 'x'), graceMs: 30 * DAY })).rejects.toBeInstanceOf(RestoreError)
    // 다른 열쇠로는 풀리지 않는다.
    await expect(restoreBackup({ target, key: randomBytes(32), snapshot: 'latest', dbPath: join(dir, 'r2', 'db.sqlite'), imageDir: join(dir, 'r2', 'img'), graceMs: 30 * DAY }))
      .rejects.toThrow(/다른 열쇠/)
    // 탈퇴·삭제 유예보다 오래된 사본은 명시하지 않으면 쓰지 않는다.
    await expect(restoreBackup({ target, key, snapshot: first.snapshot, dbPath: join(dir, 'r3', 'db.sqlite'), imageDir: join(dir, 'r3', 'img'), graceMs: 30 * DAY, now: () => now + 31 * DAY }))
      .rejects.toThrow(/유예/)
  })

  it('보존 기간이 지난 사본을 지우고, 남은 사본 어디에도 없는 이미지(완전히 지운 사진)도 지운다', async () => {
    fresh()
    let now = Date.UTC(2026, 11, 1, 3)
    const dbPath = join(dir, 'data', 'db.sqlite')
    const imageDir = join(dir, 'data', 'images')
    const { store, images, space, owner, imageId } = await seed(dbPath, imageDir, now)
    const target = createDirTarget(join(dir, 'backups'))
    const base = { dbPath, imageDir, target, key: randomBytes(32), stateDir: join(dir, 'state'), keepHours: 2, keepDays: 1, now: () => now }
    await runBackup(base)
    const hash = (store.db.prepare('SELECT hash FROM images').get() as { hash: string }).hash
    expect(await target.list('images/')).toEqual([imageName(base.key, hash)])
    // 소유자가 사진을 완전히 지운다.
    expect(await images.purge(space.id, imageId, owner.id)).toBe(true)
    for (let i = 0; i < 30; i++) {
      now += HOUR
      await runBackup(base)
    }
    const left = (await listSnapshots(target)).map((s) => s.id)
    // 2시간 안의 3개와 (한국 날짜) 하루 안의 날마다 하나
    expect(left.length).toBeLessThanOrEqual(5)
    expect(await target.list('images/')).toEqual([])
    await store.close()
  })

  it('실패하면 상태 파일에 남기고 알림이 나가며, 오래되면 BACKUP_STALE, 성공하면 풀린다', async () => {
    fresh()
    let now = Date.UTC(2026, 11, 18)
    const stateDir = join(dir, 'state')
    const target = createDirTarget(join(dir, 'backups'))
    const base = { dbPath: join(dir, 'none.sqlite'), imageDir: join(dir, 'img'), target, key: randomBytes(32), stateDir, keepHours: 48, keepDays: 14, now: () => now }
    await expect(runBackup(base)).rejects.toThrow(/DB 파일이 없다/)
    const sent: { alerts: Alert[]; resolved: string[] }[] = []
    const monitor = new OpsMonitor({
      input: () => ({ stateDir, staleMs: 2 * HOUR, now, production: true }),
      sink: { send: (alerts, resolved) => void sent.push({ alerts: [...alerts], resolved: [...resolved] }) },
      repeatMs: 6 * HOUR,
    })
    await monitor.check()
    expect(monitor.codes.sort()).toEqual(['BACKUP_FAILED', 'BACKUP_NEVER'])
    expect(sent).toHaveLength(1)
    // 같은 알림은 바로 다시 보내지 않는다.
    now += HOUR
    await monitor.check()
    expect(sent).toHaveLength(1)

    const { store } = await seed(join(dir, 'db.sqlite'), join(dir, 'img'), now)
    await store.close()
    await runBackup({ ...base, dbPath: join(dir, 'db.sqlite') })
    await monitor.check()
    expect(monitor.codes).toEqual([])
    expect(sent.at(-1)!.resolved.sort()).toEqual(['BACKUP_FAILED', 'BACKUP_NEVER'])
    now += 3 * HOUR
    await monitor.check()
    expect(monitor.codes).toEqual(['BACKUP_STALE'])
    // 디스크가 부족하면 함께 알린다. 백업이 설정되지 않은 운영 서버도 알린다.
    expect(evaluateAlerts({ stateDir: null, staleMs: HOUR, now, production: true, disk: { low: true, freeBytes: 10 * 1024 * 1024 } }).map((a) => a.code))
      .toEqual(['DISK_LOW', 'BACKUP_UNCONFIGURED'])
    expect(evaluateAlerts({ stateDir: null, staleMs: HOUR, now, production: false })).toEqual([])
  })

  it('성공한 적 있는 백업이 실패하면 BACKUP_FAILED를 알리고, 다음 성공에서 풀린다', async () => {
    fresh()
    let now = Date.UTC(2026, 11, 18)
    const stateDir = join(dir, 'state')
    const dbPath = join(dir, 'db.sqlite')
    const { store } = await seed(dbPath, join(dir, 'img'), now)
    await store.close()
    const base = { dbPath, imageDir: join(dir, 'img'), target: createDirTarget(join(dir, 'backups')), key: randomBytes(32), stateDir, keepHours: 48, keepDays: 14, now: () => now }
    const alertsAt = () => evaluateAlerts({ stateDir, staleMs: 2 * HOUR, now, production: true }).map((a) => a.code)
    await runBackup(base)
    expect(alertsAt()).toEqual([])
    now += HOUR
    await expect(runBackup({ ...base, dbPath: join(dir, 'gone.sqlite') })).rejects.toThrow()
    // 마지막 성공은 아직 오래되지 않았지만 실패는 바로 알린다.
    expect(alertsAt()).toEqual(['BACKUP_FAILED'])
    now += HOUR
    await runBackup(base)
    expect(alertsAt()).toEqual([])
  })

  it('운영에서 백업 대상을 정하지 않으면 서버의 알림은 BACKUP_UNCONFIGURED다', () => {
    // 서버(main.ts)와 ops alerts는 loadOpsConfig의 backupStateDir로 알림을 판단한다.
    const ops = loadOpsConfig({ HOME_RENDERER_DB: '/data/db.sqlite' })
    expect(ops.backup).toBeNull()
    expect(ops.backupStateDir).toBeNull()
    expect(evaluateAlerts({ stateDir: ops.backupStateDir, staleMs: ops.staleMs, now: 0, production: true }).map((a) => a.code)).toEqual(['BACKUP_UNCONFIGURED'])
    const key = randomBytes(32).toString('base64url')
    expect(loadOpsConfig({ HOME_RENDERER_BACKUP_TARGET: '/b', HOME_RENDERER_DB: '/data/db.sqlite', HOME_RENDERER_BACKUP_KEY: key }).backupStateDir).toBe('/data/backup-state')
  })

  it('복구가 중간에 실패하면 넣은 이미지를 치워 같은 곳에 다시 복구할 수 있다', async () => {
    fresh()
    const now = Date.UTC(2026, 11, 18)
    const { store, images, space } = await seed(join(dir, 'db.sqlite'), join(dir, 'img'), now)
    await images.upload({ kind: 'space', spaceId: space.id }, png({ seed: 2 }), SPACE_IMAGE_LIMITS)
    await store.close()
    const target = createDirTarget(join(dir, 'backups'))
    const key = randomBytes(32)
    const done = await runBackup({ dbPath: join(dir, 'db.sqlite'), imageDir: join(dir, 'img'), target, key, stateDir: join(dir, 's'), keepHours: 48, keepDays: 14, now: () => now })
    const manifest = await readManifest(target, key, done.snapshot, dir)
    expect(manifest.images).toHaveLength(2)
    // 마지막에 넣을 이미지를 상하게 해, 앞 이미지를 넣은 뒤에 실패하게 한다.
    const broken = join(dir, 'backups', ...imageName(key, manifest.images.at(-1)!).split('/'))
    const original = readFileSync(broken)
    const tampered = Buffer.from(original)
    tampered[tampered.length - 1]! ^= 1
    writeFileSync(broken, tampered)
    const restore = () => restoreBackup({ target, key, snapshot: 'latest', dbPath: join(dir, 'r', 'db.sqlite'), imageDir: join(dir, 'r', 'img'), graceMs: 30 * DAY, now: () => now })
    await expect(restore()).rejects.toThrow()
    expect(existsSync(join(dir, 'r', 'db.sqlite'))).toBe(false)
    expect(existsSync(join(dir, 'r', 'img'))).toBe(false)
    writeFileSync(broken, original)
    expect(await restore()).toMatchObject({ images: 2, missingImages: 0 })
  })

  it('끝나지 않은 사본(목록 없음)은 복구에 쓰지 않는다', async () => {
    fresh()
    const now = Date.UTC(2026, 11, 18)
    const { store } = await seed(join(dir, 'db.sqlite'), join(dir, 'img'), now)
    await store.close()
    const target = createDirTarget(join(dir, 'backups'))
    const key = randomBytes(32)
    const done = await runBackup({ dbPath: join(dir, 'db.sqlite'), imageDir: join(dir, 'img'), target, key, stateDir: join(dir, 's'), keepHours: 48, keepDays: 14, now: () => now })
    // 더 새 사본이 DB만 올리고 멈춘 경우
    const partial = snapshotId(now + HOUR)
    writeFileSync(join(dir, 'x'), 'x')
    await target.put(dbName(partial), join(dir, 'x'))
    const report = await restoreBackup({ target, key, snapshot: 'latest', dbPath: join(dir, 'r', 'db.sqlite'), imageDir: join(dir, 'r', 'img'), graceMs: 30 * DAY, now: () => now + HOUR })
    expect(report.snapshot).toBe(done.snapshot)
    expect(existsSync(join(dir, 'r', 'db.sqlite'))).toBe(true)
  })
})

describe('AI 작업과 백업(M4-3 기준 9)', () => {
  it('AI 작업·장부는 DB 사본에 들고, 이 기기의 집에서 올린 분석 입력 파일은 올리지 않는다', async () => {
    fresh()
    const now = Date.UTC(2026, 11, 18, 3)
    const dbPath = join(dir, 'data', 'db.sqlite')
    const imageDir = join(dir, 'data', 'images')
    const { store, owner } = await seed(dbPath, imageDir, now)
    const inputs = createDiskAiInputFiles(join(imageDir, 'ai-inputs'))
    const secretInput = png({ seed: 99 })
    await inputs.put('input-1', secretInput)
    store.db.prepare(`INSERT INTO ai_inputs (id, user_id, hash, type, size, width, height, created_at) VALUES ('input-1', ?, ?, 'image/png', 1, 4, 3, ?)`)
      .run(owner.id, 'b'.repeat(64), now)
    store.db.prepare(`INSERT INTO ai_jobs (id, user_id, feature, model, reuse_key, request, state, max_micro, cost_micro, result, created_at, finished_at)
      VALUES ('job-1', ?, 'TEST', 'claude-sonnet-5-5', 'k', '{}', 'done', 10, 5, '{}', ?, ?)`).run(owner.id, now, now)
    store.db.prepare(`INSERT INTO ai_ledger (job_id, user_id, feature, model, calls, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens,
      cost_micro, uncertain, price_version, at) VALUES ('job-1', ?, 'TEST', 'claude-sonnet-5-5', 1, 1, 1, 0, 0, 5, 0, 'v', ?)`).run(owner.id, now)
    const target = createDirTarget(join(dir, 'backups'))
    const key = randomBytes(32)
    const result = await runBackup({ dbPath, imageDir, target, key, stateDir: join(dir, 'state'), keepHours: 48, keepDays: 14, now: () => now })
    expect(result.uploadedImages).toBe(1)
    await store.close()
    expect((await target.list('images/')).length).toBe(1)
    await restoreBackup({ target, key, snapshot: 'latest', dbPath: join(dir, 'r', 'db.sqlite'), imageDir: join(dir, 'r', 'img'), graceMs: 30 * DAY, now: () => now })
    const db = new DatabaseSync(join(dir, 'r', 'db.sqlite'))
    expect(db.prepare('SELECT id, cost_micro FROM ai_jobs').all()).toEqual([{ id: 'job-1', cost_micro: 5 }])
    expect(db.prepare('SELECT SUM(cost_micro) AS n FROM ai_ledger').get()).toEqual({ n: 5 })
    db.close()
    // 복구한 이미지 폴더에 분석 입력이 없다. 남은 입력 행은 서버의 AI 정리가 지운다.
    expect(existsSync(join(dir, 'r', 'img', 'ai-inputs'))).toBe(false)
  })
})

describe('배포가 아는 DB 변경 목록', () => {
  it('DB 변경 id는 파일 이름과 같다(배포가 파일 이름으로 release의 변경 목록을 만든다)', async () => {
    const files = (await readdir(join(import.meta.dirname, '..', '..', 'src', 'db', 'migrations'))).filter((n) => /^\d{4}-/.test(n))
    expect(files.map((n) => n.replace(/\.ts$/, '')).sort()).toEqual(MIGRATIONS.map((m) => m.id).sort())
  })
})
