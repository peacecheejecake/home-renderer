import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 백업 상태(M3-17 기준 2). 백업 명령이 `<상태 폴더>/status.json`에 쓰고, 서버가 읽어 알린다.
 * 서버와 백업이 다른 프로세스라 파일로 주고받는다. 오류 문장에는 열쇠나 주소의 비밀값을 넣지 않는다.
 */
export interface BackupStatus {
  lastSuccessAt: number | null
  lastSnapshot: string | null
  lastFailureAt: number | null
  lastError: string | null
  /** 마지막 성공에서 DB에는 있지만 파일이 없어 담지 못한 이미지 수 */
  missingImages: number
}

const EMPTY: BackupStatus = { lastSuccessAt: null, lastSnapshot: null, lastFailureAt: null, lastError: null, missingImages: 0 }

export const statusPath = (stateDir: string) => join(stateDir, 'status.json')

export function readBackupStatus(stateDir: string): BackupStatus | null {
  try {
    const value = JSON.parse(readFileSync(statusPath(stateDir), 'utf8')) as Partial<BackupStatus>
    return { ...EMPTY, ...value }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    // 깨진 상태 파일은 '모름'으로 본다. 알림이 오래됨으로 잡는다.
    return { ...EMPTY }
  }
}

export function writeBackupStatus(stateDir: string, change: Partial<BackupStatus>): BackupStatus {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const next = { ...(readBackupStatus(stateDir) ?? EMPTY), ...change }
  const temp = `${statusPath(stateDir)}.${randomBytes(4).toString('hex')}`
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, statusPath(stateDir))
  return next
}

/** 운영자에게 알릴 것. 코드는 건강 확인 경로에도 나간다(자세한 문장은 서버 기록에만). */
export const ALERT_CODES = [
  'BACKUP_UNCONFIGURED',
  'BACKUP_NEVER',
  'BACKUP_FAILED',
  'BACKUP_STALE',
  'BACKUP_MISSING_IMAGES',
  'DISK_LOW',
] as const
export type AlertCode = typeof ALERT_CODES[number]

export interface Alert {
  code: AlertCode
  message: string
}

export interface AlertInput {
  /** 백업 상태 폴더. null이면 백업이 설정되지 않은 것이다. */
  stateDir: string | null
  staleMs: number
  now: number
  /** 운영이 아니면 백업이 없어도 알리지 않는다. */
  production: boolean
  disk?: { low: boolean; freeBytes: number } | null
}

/** 지금 알릴 것을 고른다. */
export function evaluateAlerts(input: AlertInput): Alert[] {
  const alerts: Alert[] = []
  if (input.disk?.low) {
    alerts.push({ code: 'DISK_LOW', message: `디스크 남은 공간 ${Math.floor(input.disk.freeBytes / 1024 / 1024)}MB. 업로드와 집 옮기기를 막았다` })
  }
  if (input.stateDir === null) {
    if (input.production) alerts.push({ code: 'BACKUP_UNCONFIGURED', message: '백업이 설정되지 않았다(HOME_RENDERER_BACKUP_TARGET)' })
    return alerts
  }
  const status = readBackupStatus(input.stateDir)
  if (status === null || status.lastSuccessAt === null) {
    if (input.production || status !== null) alerts.push({ code: 'BACKUP_NEVER', message: '성공한 백업이 아직 없다' })
  } else if (input.now - status.lastSuccessAt > input.staleMs) {
    alerts.push({ code: 'BACKUP_STALE', message: `마지막 백업 성공이 ${Math.round((input.now - status.lastSuccessAt) / 60000)}분 전이다` })
  }
  if (status?.lastFailureAt != null && (status.lastSuccessAt === null || status.lastFailureAt > status.lastSuccessAt)) {
    alerts.push({ code: 'BACKUP_FAILED', message: `마지막 백업이 실패했다: ${status.lastError ?? '이유 모름'}` })
  }
  if (status && status.missingImages > 0) {
    alerts.push({ code: 'BACKUP_MISSING_IMAGES', message: `파일이 없어 백업하지 못한 이미지 ${status.missingImages}개` })
  }
  return alerts
}

/**
 * 알림을 내보내는 곳. 지금은 서버 기록(log)뿐이다. 메일·메신저 같은 바깥 발송은 사용자 승인 뒤에 이 자리에 붙인다.
 */
export interface AlertSink {
  send(alerts: readonly Alert[], resolved: readonly AlertCode[]): void | Promise<void>
}

export function logAlertSink(log: (event: string, detail?: Record<string, unknown>) => void): AlertSink {
  return {
    send(alerts, resolved) {
      for (const alert of alerts) log('ops.alert', { code: alert.code, message: alert.message })
      for (const code of resolved) log('ops.alert.resolved', { code })
    },
  }
}

/**
 * 주기적으로 알림을 확인한다. 새로 생긴 알림과 풀린 알림은 바로, 계속되는 알림은 repeatMs마다 다시 보낸다.
 */
export class OpsMonitor {
  readonly #input: () => AlertInput
  readonly #sink: AlertSink
  readonly #repeatMs: number
  #current: Alert[] = []
  #sentAt = new Map<AlertCode, number>()

  constructor(options: { input: () => AlertInput; sink: AlertSink; repeatMs?: number }) {
    this.#input = options.input
    this.#sink = options.sink
    this.#repeatMs = options.repeatMs ?? 6 * 60 * 60 * 1000
  }

  /** 지금의 알림 코드. 건강 확인 경로가 쓴다. */
  get codes(): AlertCode[] {
    return this.#current.map((a) => a.code)
  }

  async check(): Promise<Alert[]> {
    const input = this.#input()
    const alerts = evaluateAlerts(input)
    const now = input.now
    const codes = new Set(alerts.map((a) => a.code))
    const resolved = this.#current.map((a) => a.code).filter((code) => !codes.has(code))
    const due = alerts.filter((a) => {
      const sent = this.#sentAt.get(a.code)
      return sent === undefined || now - sent >= this.#repeatMs
    })
    for (const code of resolved) this.#sentAt.delete(code)
    for (const alert of due) this.#sentAt.set(alert.code, now)
    this.#current = alerts
    if (due.length > 0 || resolved.length > 0) await this.#sink.send(due, resolved)
    return alerts
  }
}
