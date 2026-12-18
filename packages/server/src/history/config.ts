import { ConfigError } from '../config.ts'
import { HISTORY_NOTICE_MS } from './service.ts'
import { SPACE_GRACE_MS } from './trash.ts'

export interface HistoryConfig {
  /** 공간 삭제 유예 기간(ms) */
  spaceGraceMs: number
  /** 되돌리기·브랜치 삭제 예고 뒤 기다리는 시간(ms) */
  noticeMs: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 이력 설정을 환경 변수에서 읽는다. M3-5의 loadConfig와 따로 둔 것은 다른 task와 동시에 고치지 않기 위해서다.
 * - HOME_RENDERER_SPACE_GRACE_DAYS: 지운 공간을 복구할 수 있는 날 수(1~365). 기본 30
 * - HOME_RENDERER_REVERT_NOTICE_MS: 되돌리기 예고 뒤 기다리는 ms(0~30000). 기본 3000
 */
export function loadHistoryConfig(env: Record<string, string | undefined>): HistoryConfig {
  const int = (name: string, min: number, max: number, fallback: number) => {
    const raw = env[name]
    if (raw === undefined) return fallback
    if (!/^\d{1,9}$/.test(raw)) throw new ConfigError(`${name}는 정수여야 한다`)
    const value = Number(raw)
    if (value < min || value > max) throw new ConfigError(`${name}는 ${min}~${max}이어야 한다`)
    return value
  }
  return {
    spaceGraceMs: int('HOME_RENDERER_SPACE_GRACE_DAYS', 1, 365, SPACE_GRACE_MS / DAY_MS) * DAY_MS,
    noticeMs: int('HOME_RENDERER_REVERT_NOTICE_MS', 0, 30_000, HISTORY_NOTICE_MS),
  }
}
