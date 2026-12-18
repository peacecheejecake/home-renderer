import type { FurnitureCategory, Size } from '@home-renderer/scene-core'
import { axes, type Axis, type FurnitureItem, type Selection } from './model.ts'
import {
  COMBINATION_BUDGET, combinationColors, completeSelection, eachCombination, evaluate, optionAxis,
  resolveVariant, type Variant,
} from './variants.ts'

/**
 * 라이브러리 검색(FN-6)과 빈 공간에 들어가는 가구 찾기(FN-8).
 * 치수와 색 조건은 한 조합이 모두 만족해야 한다. 너비 1200 변형과 흰색 변형이 따로 있을 뿐이면 '너비 1200의 흰색'에 걸리지 않는다.
 */

/**
 * 비교용 글자: 한글 자모가 풀린 글자(macOS 파일 이름의 NFD)를 모으고, 공백을 지우고, 소문자로 바꾼다.
 * 호환 자모(ㅎㅏㄴ)는 모으지 않는다. 사람이 그렇게 적은 것이라 그대로 비교한다.
 */
export function normalizeText(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/g, '')
}

export type LengthRange = { min?: number; max?: number }

export interface SearchQuery {
  /** 이름에 들어 있는 글자 */
  text?: string
  category?: FurnitureCategory | readonly FurnitureCategory[]
  size?: Partial<Record<Axis, LengthRange>>
  /** '#rrggbb'면 가까운 색, 아니면 선택 옵션의 값 이름(예: 화이트)에 들어 있는 글자 */
  color?: string
}

export interface SearchHit {
  item: FurnitureItem
  /** 치수나 색 조건이 있을 때, 조건을 모두 만족하는 조합 하나 */
  variant?: Variant
}

export interface SearchResult {
  hits: SearchHit[]
  /** 조합이 너무 많아 끝까지 보지 못한 가구 */
  incomplete: string[]
}

/** 색 거리(CIE76 ΔE)가 이 안이면 같은 색으로 본다. 흰색과 아이보리는 같고 흰색과 회색은 다르다. */
export const COLOR_TOLERANCE = 20

function lab(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  const xyz = [
    (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047,
    0.2126 * r + 0.7152 * g + 0.0722 * b,
    (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883,
  ].map((t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)) as [number, number, number]
  return [116 * xyz[1] - 16, 500 * (xyz[0] - xyz[1]), 200 * (xyz[1] - xyz[2])]
}

export function colorDistance(a: string, b: string): number {
  const [p, q] = [lab(a), lab(b)]
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

const HEX = /^#[0-9a-f]{6}$/i

function colorMatches(item: FurnitureItem, selection: Selection, color: string): boolean {
  if (HEX.test(color)) return combinationColors(item, selection).some((c) => colorDistance(c, color) <= COLOR_TOLERANCE)
  const wanted = normalizeText(color)
  return item.options.some((o) => o.type === 'choice'
    && o.values.some((v) => v.id === selection[o.id] && normalizeText(v.name).includes(wanted)))
}

const within = (value: number, range: LengthRange | undefined) =>
  !range || ((range.min === undefined || value >= range.min) && (range.max === undefined || value <= range.max))

/**
 * 범위 옵션의 값을 고른다. 범위 옵션이 정하는 치수가 limits 안에 들도록, 들 수 있는 값 중 가장 큰 값이다.
 * 범위 옵션이 정하는 치수를 set 규칙이 덮으면 최소값 그대로다. 들 수 없으면 null.
 * 치수 = 범위 값 + (set 규칙이 없을 때) add 규칙의 합이므로 최소와 최대에서 계산한 차이로 옮긴다.
 */
function chooseRanges(item: FurnitureItem, selection: Selection, limits: Partial<Record<Axis, LengthRange>>): Selection | null {
  const chosen = { ...selection }
  for (const option of item.options) {
    if (option.type !== 'range') continue
    const axis = optionAxis(option)!
    const atMin = evaluate(item, { ...chosen, [option.id]: option.min }).axes[axis].mm
    const atMax = evaluate(item, { ...chosen, [option.id]: option.max }).axes[axis].mm
    if (atMin === undefined || atMax === undefined || atMin === atMax) {
      chosen[option.id] = option.min
      continue
    }
    const shift = atMin - option.min
    const range = limits[axis]
    const low = Math.max(option.min, (range?.min ?? -Infinity) - shift)
    const high = Math.min(option.max, (range?.max ?? Infinity) - shift)
    const steps = Math.floor((high - option.min) / option.step)
    const value = option.min + steps * option.step
    if (steps < 0 || value < low) return null
    chosen[option.id] = value
  }
  return chosen
}

/** limits와 extra를 만족하는 조합 하나. 없으면 undefined. 조합이 너무 많아 다 못 보면 incomplete. */
function findVariant(
  item: FurnitureItem, limits: Partial<Record<Axis, LengthRange>>, extra: (selection: Selection) => boolean,
  budget = COMBINATION_BUDGET,
): { variant?: Variant; incomplete: boolean; anyComplete: boolean } {
  let variant: Variant | undefined
  let anyComplete = false
  const complete = eachCombination(item.options, (partial) => {
    const selection = chooseRanges(item, completeSelection(item, partial), limits)
    const e = evaluate(item, selection ?? completeSelection(item, partial))
    if (axes.every((a) => e.axes[a].mm !== undefined)) anyComplete = true
    if (!selection || !extra(selection)) return
    let found: Variant
    try {
      found = resolveVariant(item, selection)
    } catch {
      return
    }
    if (axes.every((a) => within(found.size[a], limits[a]))) {
      variant = found
      return true
    }
  }, budget)
  return { ...(variant && { variant }), incomplete: !complete && !variant, anyComplete }
}

export function searchLibrary(items: readonly FurnitureItem[], query: SearchQuery): SearchResult {
  const text = query.text === undefined ? '' : normalizeText(query.text)
  const categories = query.category === undefined ? undefined
    : typeof query.category === 'string' ? [query.category] : query.category
  const sized = query.size !== undefined && axes.some((a) => query.size![a] !== undefined)
  const colored = query.color !== undefined && query.color.trim() !== ''
  const hits: SearchHit[] = []
  const incomplete: string[] = []
  for (const item of items) {
    if (text && !normalizeText(item.name).includes(text)) continue
    if (categories && !categories.includes(item.category)) continue
    if (!sized && !colored) {
      hits.push({ item })
      continue
    }
    const found = findVariant(item, sized ? query.size! : {}, (s) => !colored || colorMatches(item, s, query.color!))
    if (found.variant) hits.push({ item, variant: found.variant })
    else if (found.incomplete) incomplete.push(item.id)
  }
  return { hits, incomplete }
}

export interface FitQuery {
  /** 빈 공간의 크기. 너비는 평면에서 회전 0일 때의 x 방향이다. */
  space: Size
  /** 크기에서 뺄 여유(각 치수 전체에서) */
  margin?: Partial<Record<Axis, number>>
  category?: FurnitureCategory | readonly FurnitureCategory[]
}

export interface Fit {
  item: FurnitureItem
  /** 들어가는 조합. 늘어놓은 조합마다 하나이며, 범위 옵션은 들어가는 가장 큰 값이다. */
  variants: (Variant & { rotated: boolean })[]
}

export interface FitResult {
  fits: Fit[]
  /** 어느 조합도 치수가 다 있지 않아 뺀 가구의 수 */
  withoutSize: number
  /** 조합이 너무 많아 끝까지 보지 못한 가구 */
  incomplete: string[]
}

/** 가구 하나에서 돌려줄 조합의 최대 수 */
export const FIT_VARIANTS = 50

/**
 * 빈 공간에 들어가는 가구(FN-8). 회전 0으로 들어가지 않으면 90도 돌려 본다(rotated).
 * 큰 조합이 앞에 온다. 가구끼리는 가장 큰 조합의 바닥 넓이 순이다.
 */
export function findFits(items: readonly FurnitureItem[], query: FitQuery): FitResult {
  const available = {
    width: query.space.width - (query.margin?.width ?? 0),
    depth: query.space.depth - (query.margin?.depth ?? 0),
    height: query.space.height - (query.margin?.height ?? 0),
  }
  const categories = query.category === undefined ? undefined
    : typeof query.category === 'string' ? [query.category] : query.category
  const fits: Fit[] = []
  const incomplete: string[] = []
  let withoutSize = 0
  for (const item of items) {
    if (categories && !categories.includes(item.category)) continue
    const variants: Fit['variants'] = []
    const seen = new Set<string>()
    let anyComplete = false
    const complete = eachCombination(item.options, (partial) => {
      const base = completeSelection(item, partial)
      const e = evaluate(item, base)
      if (axes.some((a) => e.axes[a].mm === undefined)) {
        // 범위 옵션이 빠진 치수를 채울 수도 있다.
        const filled = chooseRanges(item, base, {})
        if (!filled || axes.some((a) => evaluate(item, filled).axes[a].mm === undefined)) return
      }
      anyComplete = true
      for (const rotated of [false, true]) {
        const limits = rotated
          ? { width: { max: available.depth }, depth: { max: available.width }, height: { max: available.height } }
          : { width: { max: available.width }, depth: { max: available.depth }, height: { max: available.height } }
        const selection = chooseRanges(item, base, limits)
        if (!selection) continue
        let variant: Variant
        try {
          variant = resolveVariant(item, selection)
        } catch {
          continue
        }
        if (!axes.every((a) => variant.size[a] <= limits[a].max)) continue
        const key = JSON.stringify(variant.selection)
        if (!seen.has(key)) {
          seen.add(key)
          variants.push({ ...variant, rotated })
        }
        break
      }
    })
    if (!anyComplete && complete) {
      withoutSize++
      continue
    }
    if (!complete) incomplete.push(item.id)
    if (variants.length === 0) continue
    variants.sort((a, b) => b.size.width * b.size.depth - a.size.width * a.size.depth || b.size.height - a.size.height)
    fits.push({ item, variants: variants.slice(0, FIT_VARIANTS) })
  }
  const area = (f: Fit) => f.variants[0]!.size.width * f.variants[0]!.size.depth
  fits.sort((a, b) => area(b) - area(a))
  return { fits, withoutSize, incomplete }
}
