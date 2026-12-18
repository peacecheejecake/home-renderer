import type { FurnitureCategory } from '@home-renderer/scene-core'
import { MAX_LENGTH, axes, axisNames, type Axis } from './model.ts'

/**
 * 치수 입력의 단위(FN-11). 저장은 언제나 mm 정수다.
 * 단위가 분명하지 않거나 값이 종류에 비해 지나치게 작거나 크면 되묻는다. 값을 조용히 바꾸지 않는다.
 */

export type LengthUnit = 'mm' | 'cm'

const UNIT_WORDS: Record<string, 'mm' | 'cm' | 'm'> = { mm: 'mm', 밀리: 'mm', cm: 'cm', 센티: 'cm', m: 'm', 미터: 'm' }

export type LengthParse =
  | { ok: true; mm: number }
  /** 단위를 알 수 없어 물어야 한다. */
  | { ok: false; reason: 'NEEDS_UNIT'; message: string }
  | { ok: false; reason: 'INVALID'; message: string }

/**
 * 입력 하나를 mm 정수로. 글자에 단위가 붙어 있으면(206cm, 2060 mm, 1.2m) 그 단위가 unit보다 앞선다.
 * 단위가 붙어 있지 않고 unit도 없으면 NEEDS_UNIT이다. 쉼표는 천 단위 구분으로 본다.
 * mm보다 작은 자리가 있으면(120.5mm, 20.25cm) 반올림하지 않고 INVALID다.
 */
export function parseLength(input: string | number, unit?: LengthUnit): LengthParse {
  const text = String(input).trim().toLowerCase().replace(/(\d),(?=\d{3}(\D|$))/g, '$1')
  const match = /^(\d+(?:\.\d+)?)\s*(mm|cm|m|밀리|센티|미터)?$/.exec(text)
  if (!match) return { ok: false, reason: 'INVALID', message: `숫자가 아닙니다: ${String(input)}` }
  const written = match[2] === undefined ? undefined : UNIT_WORDS[match[2]]
  const used = written ?? unit
  if (!used) return { ok: false, reason: 'NEEDS_UNIT', message: `${match[1]}의 단위(mm, cm)를 골라 주세요` }
  const [whole, fraction = ''] = match[1]!.split('.')
  const places = { mm: 0, cm: 1, m: 3 }[used]
  if (fraction.replace(/0+$/, '').length > places) {
    return { ok: false, reason: 'INVALID', message: `${String(input)}: 1mm보다 작은 자리는 쓸 수 없습니다` }
  }
  const mm = Number(whole + fraction.padEnd(places, '0').slice(0, places))
  if (!Number.isSafeInteger(mm) || mm <= 0 || mm > MAX_LENGTH) {
    return { ok: false, reason: 'INVALID', message: `${String(input)}: 1mm부터 10km까지만 됩니다` }
  }
  return { ok: true, mm }
}

/** 종류별로 흔한 치수의 범위(mm). 이 밖이면 단위를 잘못 고른 것인지 묻는다. 막지는 않는다. */
export const usualRanges: Record<FurnitureCategory, Record<Axis, [number, number]>> = {
  sofa: { width: [500, 5000], depth: [450, 2200], height: [300, 1300] },
  chair: { width: [300, 1200], depth: [300, 1200], height: [400, 1400] },
  table: { width: [400, 4000], depth: [300, 2000], height: [300, 1200] },
  desk: { width: [400, 3600], depth: [300, 1500], height: [500, 1300] },
  bed: { width: [700, 2800], depth: [1500, 2600], height: [150, 1800] },
  bookshelf: { width: [200, 3600], depth: [150, 800], height: [300, 2800] },
  drawers: { width: [300, 2400], depth: [250, 800], height: [300, 2000] },
  cabinet: { width: [200, 3600], depth: [150, 1000], height: [200, 2800] },
  appliance: { width: [100, 2000], depth: [100, 1200], height: [50, 2400] },
  rug: { width: [400, 6000], depth: [400, 6000], height: [1, 60] },
  other: { width: [10, 10000], depth: [10, 10000], height: [1, 5000] },
}

export interface LengthQuestion {
  axis: Axis
  mm: number
  /** small: cm를 mm로 적은 것 같다. large: mm를 cm로 적은 것 같다. */
  problem: 'small' | 'large'
  /** 단위를 바꿨다면 될 값. 사용자가 고르기 전에는 쓰지 않는다. */
  suggestion: number
  message: string
}

/**
 * 종류에 비해 지나치게 작거나 큰 치수. 206×98×80 소파는 세 치수 모두 작아 2060×980×800인지 묻는다.
 * 돌려준 값으로 무엇도 바꾸지 않는다. 화면이나 에이전트가 사용자에게 묻고, 확인한 값을 다시 넣는다.
 */
export function unusualLengths(category: FurnitureCategory, size: Partial<Record<Axis, number>>): LengthQuestion[] {
  return axes.flatMap((axis): LengthQuestion[] => {
    const mm = size[axis]
    if (mm === undefined) return []
    const [low, high] = usualRanges[category][axis]
    if (mm < low) {
      const suggestion = mm * 10
      return [{ axis, mm, problem: 'small', suggestion, message: `${axisNames[axis]} ${mm}mm는 너무 작습니다. ${suggestion}mm(${mm}cm)인가요?` }]
    }
    if (mm > high) {
      const suggestion = Math.round(mm / 10)
      return [{ axis, mm, problem: 'large', suggestion, message: `${axisNames[axis]} ${mm}mm는 너무 큽니다. ${suggestion}mm인가요?` }]
    }
    return []
  })
}
