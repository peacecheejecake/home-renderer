import type { DimensionReading } from './response.ts'

export interface ChainOptions {
  /** 나머지 합과 전체 치수가 이만큼(mm)까지 달라도 맞는 것으로 본다. 기본 10 */
  readonly sumToleranceMm?: number
  /** 계산한 치수와 도면에서 잰 길이의 허용 차이(상대). 축척을 알 때만 본다. 기본 10% */
  readonly measureTolerance?: number
}

/**
 * 치수 사슬 하나의 판정
 * - ok: 모든 값이 있고 나머지 합이 전체와 맞다(전체가 없으면 나머지만 있다)
 * - computed: 가려진 값 하나를 계산했다
 * - mismatch: 합이 맞지 않거나 계산한 값이 0 이하이거나 도면 길이와 맞지 않아 계산하지 않았다
 * - incomplete: 가려진 값이 둘 이상이거나 전체 치수 없이 가려진 값이 있어 계산할 수 없다
 */
export type ChainStatus = 'ok' | 'computed' | 'mismatch' | 'incomplete'

export interface ChainResult {
  readonly chain: string
  readonly status: ChainStatus
  /** 사슬의 방향. 평면도에서 가로(x)인지 세로(y)인지 */
  readonly axis: 'x' | 'y'
  /** 계산한 치수 */
  readonly computed?: { readonly id: string; readonly valueMm: number }
  /** 도면 위 순서대로 놓은 나머지 치수와 그 값. ok와 computed일 때만 있다 */
  readonly parts?: readonly { readonly reading: DimensionReading; readonly valueMm: number }[]
  readonly message?: string
}

/**
 * 같은 줄의 치수 사슬을 검사하고 가려진 값을 계산한다(FP-9).
 * 전체 치수가 가려졌으면 나머지 합으로, 나머지 하나가 가려졌으면 전체 - 나머지 합으로 계산한다.
 * mmPerPixel을 주면 계산한 값이 도면에서 잰 길이와 크게 다를 때 계산하지 않는다.
 */
export function checkChains(
  dimensions: readonly DimensionReading[], mmPerPixel: number | undefined, options: ChainOptions = {},
): ChainResult[] {
  const sumTolerance = options.sumToleranceMm ?? 10
  const measureTolerance = options.measureTolerance ?? 0.1
  const byChain = new Map<string, DimensionReading[]>()
  for (const d of dimensions) if (d.chain !== null) byChain.set(d.chain, [...(byChain.get(d.chain) ?? []), d])

  const results: ChainResult[] = []
  for (const [chain, members] of byChain) {
    if (members.length < 2) continue
    const xs = members.flatMap((d) => [d.start.x, d.end.x])
    const ys = members.flatMap((d) => [d.start.y, d.end.y])
    const axis = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys) ? 'x' : 'y'
    const middle = (d: DimensionReading) => (d.start[axis] + d.end[axis]) / 2
    const totals = members.filter((d) => d.role === 'total')
    const parts = members.filter((d) => d.role === 'part').sort((a, b) => middle(a) - middle(b))
    const fail = (status: 'mismatch' | 'incomplete', message: string): ChainResult => ({ chain, status, axis, message })
    if (totals.length > 1) { results.push(fail('mismatch', '전체 치수가 둘 이상이다')); continue }
    if (parts.length === 0) continue
    const total = totals[0]
    const hidden = members.filter((d) => d.valueMm === null)
    const known = (list: readonly DimensionReading[]) => list.reduce((s, d) => s + (d.valueMm ?? 0), 0)
    const measured = (d: DimensionReading) =>
      mmPerPixel === undefined ? undefined : Math.hypot(d.end.x - d.start.x, d.end.y - d.start.y) * mmPerPixel
    const withValues = (computed?: { id: string; valueMm: number }) =>
      parts.map((reading) => ({ reading, valueMm: reading.valueMm ?? computed!.valueMm }))

    if (hidden.length === 0) {
      if (total && Math.abs(known(parts) - total.valueMm!) > sumTolerance) {
        results.push(fail('mismatch', `나머지 합 ${known(parts)}mm가 전체 ${total.valueMm}mm와 맞지 않는다`))
      } else {
        results.push({ chain, status: 'ok', axis, parts: withValues() })
      }
      continue
    }
    if (hidden.length > 1 || !total) {
      results.push(fail('incomplete', hidden.length > 1 ? '가려진 치수가 둘 이상이다' : '전체 치수가 없어 가려진 치수를 계산할 수 없다'))
      continue
    }
    const target = hidden[0]!
    const value = target === total ? known(parts) : total.valueMm! - known(parts)
    if (value <= 0) {
      results.push(fail('mismatch', `나머지 합 ${known(parts)}mm가 전체 ${total.valueMm}mm보다 크거나 같다`))
      continue
    }
    const length = measured(target)
    if (length !== undefined && Math.abs(length - value) > measureTolerance * value) {
      results.push(fail('mismatch', `계산한 ${value}mm가 도면에서 잰 약 ${Math.round(length)}mm와 맞지 않는다`))
      continue
    }
    const computed = { id: target.id, valueMm: value }
    results.push({ chain, status: 'computed', axis, computed, parts: withValues(computed) })
  }
  return results
}
