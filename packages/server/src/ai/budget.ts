/**
 * 월 상한의 '달'(계획 2.10). 운영자가 한국에 있으므로 백업의 하루 나누기와 같이 한국 시각(UTC+9)으로 나눈다.
 */
const KST_MS = 9 * 60 * 60 * 1000

/** now가 든 달의 첫 시각(epoch ms), 다음 달의 첫 시각, 'YYYY-MM' */
export function monthOf(now: number): { start: number; next: number; label: string } {
  const local = new Date(now + KST_MS)
  const y = local.getUTCFullYear()
  const m = local.getUTCMonth()
  return {
    start: Date.UTC(y, m, 1) - KST_MS,
    next: Date.UTC(y, m + 1, 1) - KST_MS,
    label: `${y}-${String(m + 1).padStart(2, '0')}`,
  }
}

/** 마이크로달러 → 달러(소수 여섯째 자리까지 그대로) */
export const usdOf = (micro: number) => micro / 1_000_000
