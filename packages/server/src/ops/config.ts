import { dirname, isAbsolute, join } from 'node:path'
import { ConfigError } from '../config.ts'
import { BACKUP_KEY_BYTES } from './crypto.ts'
import type { TargetSpec } from './target.ts'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/**
 * 보존 기간 기본값(M3-17에서 정함). 최근 48시간은 매시간 사본을, 그 앞 14일은 하루에 하나를 남긴다.
 * - 48시간: 주말 동안 알아채지 못한 사고(잘못된 배포, 실수로 지운 것)도 시간 단위로 되돌릴 수 있다.
 * - 14일: 탈퇴·공간 삭제 유예(기본 30일)보다 짧아야 한다. 그래야 정리가 끝난 사람의 자료를 담은 사본 중
 *   탈퇴 요청이 없는 것(요청보다 앞선 사본)이 남지 않는다. 복구한 사본에는 요청이 있으므로 시작할 때 정리가 다시 끝난다.
 *   소유자가 완전히 지운 사진도 최대 14일 뒤에는 백업에서 사라진다.
 */
export const BACKUP_KEEP_HOURS = 48
export const BACKUP_KEEP_DAYS = 14
/** 마지막 성공이 이보다 오래되면 알린다. 매시간 한 번 놓치는 것까지는 기다린다. */
export const BACKUP_STALE_MINUTES = 120
/** 남은 공간이 이보다 적으면 업로드와 집 옮기기를 막는다. 편집과 백업 임시 파일이 쓸 자리를 남긴다. */
export const DISK_MIN_FREE_MB = 1024

export interface BackupConfig {
  target: TargetSpec
  key: Buffer
  /** 상태 파일(status.json)과 잠금, 임시 파일을 두는 폴더. 서버도 여기서 상태를 읽는다. */
  stateDir: string
  keepHours: number
  keepDays: number
  staleMs: number
}

export interface OpsConfig {
  /** 백업 설정. 대상(HOME_RENDERER_BACKUP_TARGET)이 없으면 null이다. */
  backup: BackupConfig | null
  /** 서버가 알림을 위해 읽는 백업 상태 폴더. 백업 대상이 없으면 null이고, 운영 서버는 BACKUP_UNCONFIGURED를 알린다. */
  backupStateDir: string | null
  staleMs: number
  diskMinFreeBytes: number
}

function int(env: Record<string, string | undefined>, name: string, min: number, max: number, fallback: number): number {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  if (!/^\d{1,9}$/.test(raw)) throw new ConfigError(`${name}는 정수여야 한다`)
  const value = Number(raw)
  if (value < min || value > max) throw new ConfigError(`${name}는 ${min}~${max}이어야 한다`)
  return value
}

function targetOf(value: string, env: Record<string, string | undefined>): TargetSpec {
  if (value.startsWith('s3://')) {
    const rest = value.slice('s3://'.length)
    const [bucket = '', ...prefix] = rest.split('/')
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new ConfigError('HOME_RENDERER_BACKUP_TARGET의 버킷 이름이 잘못되었다')
    return { kind: 's3', bucket, prefix: prefix.filter(Boolean).join('/'), endpoint: env.HOME_RENDERER_BACKUP_S3_ENDPOINT ?? null }
  }
  if (!isAbsolute(value)) throw new ConfigError('HOME_RENDERER_BACKUP_TARGET은 절대 경로 또는 s3://버킷/접두어다')
  return { kind: 'dir', path: value }
}

/** 열쇠는 base64url 32바이트다. 값은 오류에 넣지 않는다. */
export function parseBackupKey(value: string | undefined): Buffer {
  if (value === undefined || value === '') throw new ConfigError('HOME_RENDERER_BACKUP_KEY가 필요하다(ops.ts keygen으로 만든다)')
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new ConfigError('HOME_RENDERER_BACKUP_KEY는 base64url이어야 한다')
  const key = Buffer.from(value, 'base64url')
  if (key.length !== BACKUP_KEY_BYTES) throw new ConfigError(`HOME_RENDERER_BACKUP_KEY는 ${BACKUP_KEY_BYTES}바이트여야 한다`)
  return key
}

/**
 * 운영(배포·백업·알림·디스크) 설정을 환경 변수에서 읽는다. 서버(main.ts)와 운영 명령(scripts/ops.ts)이 같은 환경 파일을 쓴다.
 * 공간 삭제 유예(HOME_RENDERER_SPACE_GRACE_DAYS, 기본 30)보다 하루 사본 보존이 길면 거절한다(BACKUP_KEEP_DAYS의 이유).
 */
export function loadOpsConfig(env: Record<string, string | undefined>): OpsConfig {
  const graceDays = int(env, 'HOME_RENDERER_SPACE_GRACE_DAYS', 1, 365, 30)
  const keepHours = int(env, 'HOME_RENDERER_BACKUP_KEEP_HOURS', 1, 24 * 30, BACKUP_KEEP_HOURS)
  const keepDays = int(env, 'HOME_RENDERER_BACKUP_KEEP_DAYS', 0, 365, BACKUP_KEEP_DAYS)
  if (keepDays >= graceDays || keepHours * HOUR_MS >= graceDays * DAY_MS) {
    throw new ConfigError('백업 보존 기간은 공간 삭제·탈퇴 유예(HOME_RENDERER_SPACE_GRACE_DAYS)보다 짧아야 한다')
  }
  const staleMs = int(env, 'HOME_RENDERER_BACKUP_STALE_MINUTES', 61, 7 * 24 * 60, BACKUP_STALE_MINUTES) * 60 * 1000
  const diskMinFreeBytes = int(env, 'HOME_RENDERER_DISK_MIN_FREE_MB', 0, 10_000_000, DISK_MIN_FREE_MB) * 1024 * 1024
  const dbPath = env.HOME_RENDERER_DB
  const stateDir = env.HOME_RENDERER_BACKUP_STATE_DIR
    ?? (dbPath && dbPath !== ':memory:' ? join(dirname(dbPath), 'backup-state') : null)
  if (stateDir !== null && !isAbsolute(stateDir)) throw new ConfigError('HOME_RENDERER_BACKUP_STATE_DIR는 절대 경로여야 한다')

  const targetValue = env.HOME_RENDERER_BACKUP_TARGET
  let backup: BackupConfig | null = null
  if (targetValue !== undefined && targetValue !== '') {
    if (stateDir === null) throw new ConfigError('백업에는 HOME_RENDERER_BACKUP_STATE_DIR 또는 HOME_RENDERER_DB가 필요하다')
    backup = { target: targetOf(targetValue, env), key: parseBackupKey(env.HOME_RENDERER_BACKUP_KEY), stateDir, keepHours, keepDays, staleMs }
  }
  return { backup, backupStateDir: backup ? backup.stateDir : null, staleMs, diskMinFreeBytes }
}
