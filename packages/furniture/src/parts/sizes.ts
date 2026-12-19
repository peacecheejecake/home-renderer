import type { Size } from '@home-renderer/scene-core'
import { axes, type Axis, type FurnitureItem, type FurnitureOption, type Selection } from '../model.ts'
import { COMBINATION_BUDGET, completeSelection, eachCombination, evaluate, optionAxis } from '../variants.ts'

/** 부품을 펼쳐 볼 크기 하나. 모듈 방식이면 그 조합의 모듈 개수가 함께 온다 */
export interface ShapeSize {
  readonly size: Size
  readonly modules?: number
}

export interface ItemSizes {
  readonly sizes: ShapeSize[]
  /** 조합이 budget을 넘어 모두 보지 못했다. 그러면 너비 최소·최대가 빠졌을 수 있다 */
  readonly truncated: boolean
}

type RangeOption = Extract<FurnitureOption, { type: 'range' }>

/** 범위 옵션의 등록된 가장 큰 값(최소부터 간격만큼 떨어진 값 중) */
const rangeMax = (o: RangeOption) => o.min + Math.floor((o.max - o.min) / o.step) * o.step

/**
 * 치수에 영향을 주는 옵션: 치수를 정하는 옵션(치수 목록, 범위, 모듈)과 규칙의 조건에 쓰인 옵션.
 * 규칙(set, add, exclude)에 쓰이지 않는 선택 옵션(색상 등)은 어느 값이든 치수가 같으므로 늘어놓지 않는다.
 */
function sizingOptions(item: FurnitureItem): FurnitureOption[] {
  const inRules = new Set(item.rules.flatMap((r) => r.when.map((c) => c.option)))
  return item.options.filter((o) => optionAxis(o) !== undefined || inRules.has(o.id))
}

/**
 * 범위 옵션에서 볼 값들: 최소, 등록된 최대, 규칙의 조건에 쓰인 값(그 값에서만 치수가 달라진다).
 * 부품은 각 면이 치수에 1차식이라, 규칙이 바꾸지 않는 구간은 그 양 끝에서 맞으면 사이에서도 맞는다.
 */
function rangeValues(item: FurnitureItem, o: RangeOption): number[] {
  const top = rangeMax(o)
  const values = new Set([o.min, top])
  for (const rule of item.rules) {
    for (const c of rule.when) {
      if (c.option !== o.id) continue
      for (const v of c.values) {
        if (typeof v === 'number' && v >= o.min && v <= top && (v - o.min) % o.step === 0) values.add(v)
      }
    }
  }
  return [...values].sort((a, b) => a - b)
}

/**
 * 치수에 영향을 주는 조합을 하나씩 돌린다(놓을 수 없는 조합 포함, 거르는 것은 visit 몫이다).
 * 범위 옵션 값까지 펼친 조합 수를 budget에 센다. 돌려준 값이 false면 budget을 넘어 다 보지 못했다.
 */
function eachShapeSelection(item: FurnitureItem, budget: number, visit: (selection: Selection) => void): boolean {
  const ranges = item.options.filter((o): o is RangeOption => o.type === 'range')
  const candidates = ranges.map((o) => rangeValues(item, o))
  let visited = 0
  let over = false
  // 범위 옵션마다 볼 값들의 모든 조합. 규칙 조건 값이 많으면 곱이 커지므로 하나씩 센다.
  const walk = (i: number, selection: Selection): boolean => {
    if (i === ranges.length) {
      if (++visited > budget) return (over = true)
      visit(selection)
      return false
    }
    for (const v of candidates[i]!) if (walk(i + 1, { ...selection, [ranges[i]!.id]: v })) return true
    return false
  }
  const complete = eachCombination(sizingOptions(item), (partial) => {
    let base: Selection
    try {
      base = completeSelection(item, partial)
    } catch {
      return
    }
    return walk(0, base)
  }, budget)
  return complete && !over
}

/**
 * 항목이 가질 수 있는 크기들(M4-11 기준 2의 '너비 최소·최대'를 넘어 모든 조합). 놓을 수 없는 조합(없는 조합,
 * 부딪치는 규칙, 빠지거나 0 이하인 치수)은 뺀다. 범위 옵션은 늘어놓지 않고 rangeValues의 값만 본다.
 * 치수에 영향을 주는 옵션만 조합한다. 그래도 조합이 budget을 넘으면 거기까지만 보고 truncated로 알린다.
 * 같은 크기는 한 번만 돌려준다.
 */
export function itemSizes(item: FurnitureItem, budget = COMBINATION_BUDGET): ItemSizes {
  const module = item.options.find((o) => o.type === 'module')
  const seen = new Map<string, ShapeSize>()
  const complete = eachShapeSelection(item, budget, (selection) => {
    const e = evaluate(item, selection)
    if (e.excludedBy.length > 0 || e.conflicts.length > 0) return
    if (axes.some((a) => !(e.axes[a].mm! > 0))) return
    const size = { width: e.axes.width.mm!, depth: e.axes.depth.mm!, height: e.axes.height.mm! }
    const modules = module ? selection[module.id] as number : undefined
    const key = `${size.width}/${size.depth}/${size.height}/${modules ?? ''}`
    if (!seen.has(key)) seen.set(key, { size, ...(modules !== undefined && { modules }) })
  })
  return { sizes: [...seen.values()], truncated: !complete }
}

/**
 * 기본 치수와 상관없이 옵션(치수 목록, 범위, 모듈)이나 set 규칙이 놓을 수 있는 모든 조합에서 정하는 축.
 * 이런 축은 기본 치수가 비어 있어도 '없다'고 보지 않고 사진으로 짐작하지 않는다(쓰이지 않는 값에 '추정'이 붙는다).
 * 조합을 다 보지 못하면 정한다고 단정하지 않는다.
 */
export function optionAxes(item: FurnitureItem, budget = COMBINATION_BUDGET): Axis[] {
  const bare: FurnitureItem = { ...item, size: {} }
  const defined = new Set<Axis>(axes)
  let any = false
  const complete = eachShapeSelection(bare, budget, (selection) => {
    const e = evaluate(bare, selection)
    if (e.excludedBy.length > 0 || e.conflicts.length > 0) return
    any = true
    for (const a of axes) if (e.axes[a].mm === undefined) defined.delete(a)
  })
  return complete && any ? axes.filter((a) => defined.has(a)) : []
}
