import { FURNITURE_LIMITS, type Size } from '@home-renderer/scene-core'
import {
  FurnitureError, axes, axisNames,
  type Axis, type FurnitureItem, type FurnitureOption, type Rule, type Selection,
} from './model.ts'
import { itemParts, solidCount } from './shapes.ts'

/**
 * 옵션과 규칙으로 고른 조합의 치수를 계산한다.
 *
 * 한 치수는 다음 순서로 정해진다.
 * 1. 기본 치수
 * 2. 그 치수를 정하는 옵션(치수 목록, 범위, 모듈 개수 × 모듈 너비)이 고른 값
 * 3. 조건이 맞는 set 규칙의 값. 둘 이상이 다른 값을 정하면 RULE_CONFLICT다
 * 4. 조건이 맞는 add 규칙의 값을 모두 더한다
 */

export type OptionValue = number | string

/** 범위 옵션처럼 값을 늘어놓지 않는 옵션은 null */
export function optionValues(option: FurnitureOption): OptionValue[] | null {
  switch (option.type) {
    case 'dimension': return option.values
    case 'choice': return option.values.map((v) => v.id)
    case 'module': return option.counts
    case 'range': return null
  }
}

/** 고르지 않았을 때의 값: 목록의 첫 값, 범위의 최소 */
export function defaultValue(option: FurnitureOption): OptionValue {
  return option.type === 'range' ? option.min : optionValues(option)![0]!
}

/** 옵션이 정하는 치수. 모듈 옵션은 너비를 정한다. 선택 옵션은 없다. */
export function optionAxis(option: FurnitureOption): Axis | undefined {
  if (option.type === 'dimension' || option.type === 'range') return option.axis
  return option.type === 'module' ? 'width' : undefined
}

/** 옵션에 등록된 값인지. 범위는 최소부터 간격만큼 떨어진 값이다. */
export function isRegistered(option: FurnitureOption, value: OptionValue): boolean {
  if (option.type === 'range') {
    return typeof value === 'number' && Number.isInteger(value) && value >= option.min && value <= option.max
      && (value - option.min) % option.step === 0
  }
  return optionValues(option)!.includes(value)
}

/** 사람이 읽을 값. 치수는 mm, 모듈은 개수, 선택은 값의 이름이다. */
export function valueName(option: FurnitureOption, value: OptionValue): string {
  if (option.type === 'choice') return option.values.find((v) => v.id === value)?.name ?? String(value)
  if (option.type === 'module') return `${value}개`
  return String(value)
}

/**
 * 빠진 옵션을 기본값으로 채운 조합. 없는 옵션이나 등록되지 않은 값을 고르면 FurnitureError(NOT_REGISTERED).
 * 고정 방식에서 목록에 없는 치수를 고르는 것도 여기서 거절된다.
 */
export function completeSelection(item: FurnitureItem, partial: Selection = {}): Selection {
  const known = new Set(item.options.map((o) => o.id))
  const unknown = Object.keys(partial).filter((key) => !known.has(key))
  if (unknown.length > 0) throw new FurnitureError('NOT_REGISTERED', `없는 옵션입니다: ${unknown.join(', ')}`)
  const selection: Selection = {}
  for (const option of item.options) {
    const value = Object.hasOwn(partial, option.id) ? partial[option.id]! : defaultValue(option)
    if (!isRegistered(option, value)) {
      throw new FurnitureError('NOT_REGISTERED', `${option.name}에 등록되지 않은 값입니다: ${String(value)}`)
    }
    selection[option.id] = value
  }
  return selection
}

const matches = (rule: Rule, selection: Selection) =>
  rule.when.every((c) => Object.hasOwn(selection, c.option) && c.values.includes(selection[c.option]!))

/** 조합의 이름. 옵션 순서대로 '옵션 이름 값'을 잇는다. 옵션이 없으면 빈 글자다. */
export function combinationName(item: FurnitureItem, selection: Selection): string {
  return item.options
    .filter((o) => Object.hasOwn(selection, o.id))
    .map((o) => `${o.name} ${valueName(o, selection[o.id]!)}`)
    .join(' · ')
}

export interface AxisResult {
  /** 없으면 기본 치수도, 정하는 옵션이나 규칙도 없다. */
  mm?: number
  /** 사진만 보고 짐작한 기본 치수를 바탕으로 했는지. 옵션이나 set 규칙이 정했으면 false다. */
  estimated: boolean
  /** 출처가 'ai'인 기본 치수를 바탕으로 했는지(사용자가 확인하지 않은 값) */
  needsCheck: boolean
}

export interface Evaluation {
  selection: Selection
  axes: Record<Axis, AxisResult>
  /** 이 조합을 막는 exclude 규칙 */
  excludedBy: string[]
  /** 같은 치수를 다르게 정한 set 규칙들 */
  conflicts: { axis: Axis; rules: string[] }[]
}

/** 예외 없이 계산만 한다. selection은 completeSelection을 거친 것이어야 한다. */
export function evaluate(item: FurnitureItem, selection: Selection): Evaluation {
  const matched = item.rules.filter((r) => matches(r, selection))
  const result = {} as Record<Axis, AxisResult>
  const conflicts: Evaluation['conflicts'] = []
  for (const axis of axes) {
    const base = item.size[axis]
    let current: AxisResult = base
      ? { mm: base.mm, estimated: base.estimated, needsCheck: base.source === 'ai' }
      : { estimated: false, needsCheck: false }
    const option = item.options.find((o) => optionAxis(o) === axis && Object.hasOwn(selection, o.id))
    if (option) {
      const value = selection[option.id] as number
      current = { mm: option.type === 'module' ? value * option.width : value, estimated: false, needsCheck: false }
    }
    const sets = matched.filter((r): r is Extract<Rule, { type: 'set' }> => r.type === 'set' && r.axis === axis)
    if (sets.length > 0) {
      if (new Set(sets.map((r) => r.value)).size > 1) conflicts.push({ axis, rules: sets.map((r) => r.id) })
      current = { mm: sets[0]!.value, estimated: false, needsCheck: false }
    }
    const adds = matched.filter((r): r is Extract<Rule, { type: 'add' }> => r.type === 'add' && r.axis === axis)
    if (current.mm !== undefined && adds.length > 0) {
      current = { ...current, mm: current.mm + adds.reduce((sum, r) => sum + r.value, 0) }
    }
    result[axis] = current
  }
  return {
    selection,
    axes: result,
    excludedBy: matched.filter((r) => r.type === 'exclude').map((r) => r.id),
    conflicts,
  }
}

export interface Variant {
  selection: Selection
  /** 조합 이름(combinationName) */
  name: string
  size: Size
  estimated: Record<Axis, boolean>
  /** 출처가 'ai'라 사용자가 확인해야 하는 치수 */
  needsCheck: Axis[]
}

/**
 * 치수 방식과 옵션이 맞지 않는 문제. 이런 항목은 어떤 조합도 놓을 수 없다(resolveVariant가 거절한다).
 * 저장소는 형식만 보므로, 에이전트나 서버가 바로 저장한 항목도 여기서 막힌다.
 */
export function structureIssues(item: FurnitureItem): ItemIssue[] {
  const issues: ItemIssue[] = []
  const add = (issue: Omit<ItemIssue, 'blocking'>) => issues.push({ ...issue, blocking: true })
  for (const option of item.options) {
    if (option.type === 'range' && item.sizing !== 'stretch') {
      add({ code: 'RANGE_NOT_ALLOWED', message: `${option.name}: 범위 옵션은 늘이기 방식에서만 쓸 수 있습니다`, options: [option.id] })
    }
    if (option.type === 'module' && item.sizing !== 'module') {
      add({ code: 'MODULE_NOT_ALLOWED', message: `${option.name}: 모듈 옵션은 모듈 방식에서만 쓸 수 있습니다`, options: [option.id] })
    }
  }
  if (item.sizing === 'module' && !item.options.some((o) => o.type === 'module')) {
    add({ code: 'MODULE_REQUIRED', message: '모듈 방식에는 모듈 개수 옵션이 있어야 합니다' })
  }
  for (const axis of axes) {
    const deciding = item.options.filter((o) => optionAxis(o) === axis)
    if (deciding.length > 1) {
      add({ code: 'DUPLICATE_AXIS', message: `${axisNames[axis]}를 정하는 옵션이 여럿입니다: ${deciding.map((o) => o.name).join(', ')}`, options: deciding.map((o) => o.id) })
    }
  }
  return issues
}

/** 모듈 개수만큼 펼친 부품이 사본의 한도를 넘으면 그 수. 넘지 않으면 undefined. */
function tooManyParts(item: FurnitureItem, selection: Selection): number | undefined {
  const option = item.options.find((o) => o.type === 'module')
  if (!option || !Object.hasOwn(selection, option.id)) return undefined
  const count = solidCount(itemParts(item, selection[option.id] as number))
  return count > FURNITURE_LIMITS.solids ? count : undefined
}

/** 놓을 수 있는 치수가 아닌 이유. 없으면 놓을 수 있다. */
function blocker(item: FurnitureItem, e: Evaluation): FurnitureError | undefined {
  const [structure] = structureIssues(item)
  if (structure) return new FurnitureError('INVALID', structure.message)
  const name = combinationName(item, e.selection) || item.name
  if (e.excludedBy.length > 0) return new FurnitureError('EXCLUDED', `없는 조합입니다: ${name}`)
  const [conflict] = e.conflicts
  if (conflict) {
    return new FurnitureError('RULE_CONFLICT', `${name}에서 규칙 ${conflict.rules.join(', ')}이 ${axisNames[conflict.axis]}를 다르게 정합니다`)
  }
  const missing = axes.filter((a) => e.axes[a].mm === undefined)
  if (missing.length > 0) {
    return new FurnitureError('MISSING_DIMENSIONS', `${missing.map((a) => axisNames[a]).join(', ')}가 없어 놓을 수 없습니다`)
  }
  const bad = axes.filter((a) => e.axes[a].mm! <= 0)
  if (bad.length > 0) {
    return new FurnitureError('RULE_CONFLICT', `${name}에서 규칙으로 더한 ${bad.map((a) => axisNames[a]).join(', ')}가 0 이하입니다`)
  }
  const parts = tooManyParts(item, e.selection)
  if (parts !== undefined) {
    return new FurnitureError('TOO_MANY_PARTS', `${name}: 펼친 부품이 ${parts}개라 한도(${FURNITURE_LIMITS.solids})를 넘습니다`)
  }
  return undefined
}

/** 조합에서 빠진 치수 */
export function missingDimensions(item: FurnitureItem, partial: Selection = {}): Axis[] {
  const e = evaluate(item, completeSelection(item, partial))
  return axes.filter((a) => e.axes[a].mm === undefined)
}

/**
 * 고른 조합의 치수. 없는 조합, 부딪치는 규칙, 빠진 치수, 등록되지 않은 값이면 FurnitureError를 던진다.
 * 오류 문장에는 조합 이름이 들어간다.
 */
export function resolveVariant(item: FurnitureItem, partial: Selection = {}): Variant {
  const selection = completeSelection(item, partial)
  const e = evaluate(item, selection)
  const error = blocker(item, e)
  if (error) throw error
  return {
    selection,
    name: combinationName(item, selection),
    size: { width: e.axes.width.mm!, depth: e.axes.depth.mm!, height: e.axes.height.mm! },
    estimated: { width: e.axes.width.estimated, depth: e.axes.depth.estimated, height: e.axes.height.estimated },
    needsCheck: axes.filter((a) => e.axes[a].needsCheck),
  }
}

/** 조합 하나의 색: 고른 선택 값의 색(옵션 순서), 없으면 가구의 대표 색 */
export function combinationColors(item: FurnitureItem, selection: Selection): string[] {
  const colors = item.options.flatMap((o) => (o.type === 'choice'
    ? o.values.filter((v) => v.id === selection[o.id] && v.color !== undefined).map((v) => v.color!.toLowerCase())
    : []))
  return colors.length > 0 ? colors : item.color ? [item.color.toLowerCase()] : []
}

/** 조합을 늘어놓을 때 기본으로 보는 최대 수. 넘으면 truncated다. */
export const COMBINATION_BUDGET = 20_000

/**
 * 옵션들의 값을 모두 조합해 visit에 넘긴다. 범위 옵션은 늘어놓지 않으며 조합에 넣지 않는다.
 * visit이 true를 돌려주면 멈춘다. budget을 넘으면 멈추고 false를 돌려준다.
 */
export function eachCombination(
  options: readonly FurnitureOption[], visit: (selection: Selection) => boolean | void, budget = COMBINATION_BUDGET,
): boolean {
  const listed = options.flatMap((o) => {
    const values = optionValues(o)
    return values ? [{ id: o.id, values }] : []
  })
  let visited = 0
  const current: Selection = {}
  const walk = (index: number): 'stop' | 'budget' | undefined => {
    if (index === listed.length) {
      if (++visited > budget) return 'budget'
      return visit({ ...current }) === true ? 'stop' : undefined
    }
    const { id, values } = listed[index]!
    for (const value of values) {
      current[id] = value
      const result = walk(index + 1)
      if (result) return result
    }
    delete current[id]
    return undefined
  }
  return walk(0) !== 'budget'
}

/** 놓을 수 있는 조합들. 범위 옵션은 기본값(최소)이다. */
export function listVariants(item: FurnitureItem, budget = COMBINATION_BUDGET): { variants: Variant[]; truncated: boolean } {
  const variants: Variant[] = []
  const complete = eachCombination(item.options, (partial) => {
    const selection = completeSelection(item, partial)
    if (!blocker(item, evaluate(item, selection))) variants.push(resolveVariant(item, selection))
  }, budget)
  return { variants, truncated: !complete }
}

export type ItemIssueCode =
  /** 범위 옵션은 늘이기 방식에서만 쓴다. */
  | 'RANGE_NOT_ALLOWED'
  /** 모듈 옵션은 모듈 방식에서만 쓴다. */
  | 'MODULE_NOT_ALLOWED'
  /** 모듈 방식인데 모듈 옵션이 없다. */
  | 'MODULE_REQUIRED'
  /** 한 치수를 정하는 옵션이 둘 이상이다(모듈 옵션은 너비를 정한다). */
  | 'DUPLICATE_AXIS'
  /** 규칙이나 저장한 변형이 없는 옵션이나 값을 가리킨다. */
  | 'UNKNOWN_REFERENCE'
  /** 범위 옵션은 규칙의 조건에 쓸 수 없다. */
  | 'RANGE_CONDITION'
  /** 두 규칙이 같은 치수를 다르게 정하는 조합이 있다. */
  | 'RULE_CONFLICT'
  /** 규칙으로 더한 치수가 0 이하가 되는 조합이 있다. */
  | 'NON_POSITIVE'
  /** 모듈 개수만큼 펼친 부품이 사본의 한도를 넘는 조합이 있다. */
  | 'TOO_MANY_PARTS'
  /** 모든 조합이 막혔다. */
  | 'NO_COMBINATION'
  /** 저장한 변형이 놓을 수 없는 조합이다. */
  | 'INVALID_VARIANT'
  /** 조합이 너무 많아 모두 확인하지 못했다. */
  | 'TOO_COMPLEX'
  /** 빠진 치수가 있어 초안이다. 저장은 된다. */
  | 'DRAFT'

export interface ItemIssue {
  code: ItemIssueCode
  message: string
  /** true면 저장하지 않는다. DRAFT만 false다. */
  blocking: boolean
  /** 문제가 되는 조합의 예. 이름은 combinationName이다. */
  combination?: { selection: Selection; name: string }
  rules?: string[]
  options?: string[]
  variants?: string[]
}

/**
 * 저장하기 전에 볼 문제. blocking인 것이 있으면 저장하지 않는다.
 * 부딪치는 규칙은 규칙이 가리키는 옵션의 모든 조합을 보고, exclude로 막힌 조합에서 부딪치는 것은 문제로 보지 않는다.
 */
export function checkItem(item: FurnitureItem, budget = COMBINATION_BUDGET): ItemIssue[] {
  const issues: ItemIssue[] = []
  const add = (issue: Omit<ItemIssue, 'blocking'>, blocking = true) => issues.push({ ...issue, blocking })
  const byId = new Map(item.options.map((o) => [o.id, o]))

  issues.push(...structureIssues(item))

  for (const rule of item.rules) {
    for (const condition of rule.when) {
      const option = byId.get(condition.option)
      if (!option) {
        add({ code: 'UNKNOWN_REFERENCE', message: `규칙 ${rule.id}이 없는 옵션을 가리킵니다`, rules: [rule.id] })
      } else if (option.type === 'range') {
        add({ code: 'RANGE_CONDITION', message: `규칙 ${rule.id}: 범위 옵션 ${option.name}은 조건에 쓸 수 없습니다`, rules: [rule.id], options: [option.id] })
      } else {
        const unknown = condition.values.filter((v) => !isRegistered(option, v))
        if (unknown.length > 0) {
          add({ code: 'UNKNOWN_REFERENCE', message: `규칙 ${rule.id}이 ${option.name}에 없는 값을 가리킵니다: ${unknown.join(', ')}`, rules: [rule.id], options: [option.id] })
        }
      }
    }
  }

  for (const variant of item.variants) {
    try {
      resolveVariant(item, variant.selection)
    } catch (error) {
      if (!(error instanceof FurnitureError)) throw error
      if (error.code === 'MISSING_DIMENSIONS') continue
      add({
        code: error.code === 'NOT_REGISTERED' ? 'UNKNOWN_REFERENCE' : 'INVALID_VARIANT',
        message: `저장한 변형 ${variant.name ?? variant.id}: ${error.message}`,
        variants: [variant.id],
      })
    }
  }

  // 조합은 규칙의 조건에 쓰인 옵션, add 규칙이 더하는 치수를 정하는 옵션(0 이하가 되는지),
  // 모듈 옵션(펼친 부품 수)만 늘어놓는다. 다른 옵션은 여기서 보는 문제에 영향이 없다.
  const used = new Set(item.rules.flatMap((r) => r.when.map((c) => c.option)))
  const added = new Set(item.rules.flatMap((r) => (r.type === 'add' ? [r.axis] : [])))
  const relevant = item.options.filter((o) => used.has(o.id) || o.type === 'module'
    || (optionAxis(o) !== undefined && added.has(optionAxis(o)!)))
  const conflictSeen = new Set<string>()
  let anyAllowed = false
  const complete = eachCombination(relevant, (partial) => {
    const selection = completeSelection(item, partial)
    const e = evaluate(item, selection)
    if (e.excludedBy.length > 0) return
    anyAllowed = true
    const name = combinationName(item, partial)
    for (const conflict of e.conflicts) {
      const key = `${conflict.axis}:${conflict.rules.join(',')}`
      if (conflictSeen.has(key)) continue
      conflictSeen.add(key)
      add({
        code: 'RULE_CONFLICT',
        message: `${name}에서 규칙 ${conflict.rules.join(', ')}이 ${axisNames[conflict.axis]}를 다르게 정합니다`,
        rules: conflict.rules, combination: { selection: partial, name },
      })
    }
    for (const axis of axes) {
      const mm = e.axes[axis].mm
      if (mm !== undefined && mm <= 0 && !conflictSeen.has(`np:${axis}`)) {
        conflictSeen.add(`np:${axis}`)
        add({ code: 'NON_POSITIVE', message: `${name}에서 ${axisNames[axis]}가 0 이하입니다`, combination: { selection: partial, name } })
      }
    }
    const parts = tooManyParts(item, selection)
    if (parts !== undefined && !conflictSeen.has('parts')) {
      conflictSeen.add('parts')
      add({ code: 'TOO_MANY_PARTS', message: `${name}: 펼친 부품이 ${parts}개라 한도(${FURNITURE_LIMITS.solids})를 넘습니다`, combination: { selection: partial, name } })
    }
  }, budget)
  if (!complete) {
    add({ code: 'TOO_COMPLEX', message: '규칙이 쓰는 옵션의 조합이 너무 많아 모두 확인하지 못했습니다. 조건에 쓰는 옵션이나 값을 줄여 주세요' })
  } else if (!anyAllowed) {
    add({ code: 'NO_COMBINATION', message: '모든 조합이 규칙으로 막혀 놓을 수 있는 변형이 없습니다' })
  }

  const defaults = evaluate(item, completeSelection(item))
  const missing = axes.filter((a) => defaults.axes[a].mm === undefined)
  if (missing.length > 0) {
    add({ code: 'DRAFT', message: `${missing.map((a) => axisNames[a]).join(', ')}가 없어 아직 놓을 수 없습니다` }, false)
  }
  return issues
}

/** 옵션 값 하나를 쓰는 규칙과 저장한 변형. 값을 지우기 전에 알린다(M2-6). value를 빼면 옵션 전체다. */
export function optionUsage(item: FurnitureItem, optionId: string, value?: OptionValue): { rules: string[]; variants: string[] } {
  const option = item.options.find((o) => o.id === optionId)
  return {
    rules: item.rules
      .filter((r) => r.when.some((c) => c.option === optionId && (value === undefined || c.values.includes(value))))
      .map((r) => r.id),
    // 저장한 변형이 고르지 않은 옵션은 기본값을 쓰므로 그 값도 쓰는 것으로 본다.
    variants: option === undefined ? [] : item.variants
      .filter((v) => {
        if (value === undefined) return true
        const chosen = Object.hasOwn(v.selection, optionId) ? v.selection[optionId] : defaultValue(option)
        return chosen === value
      })
      .map((v) => v.id),
  }
}
