import { parseLength, unusualLengths, type LengthUnit } from '../units.ts'
import {
  axes, trackedFields,
  type Axis, type FurnitureItem, type FurnitureOption, type LibraryPhoto, type Source, type TrackedField,
} from '../model.ts'
import { applyUpdate, confirmDimensions, type ItemUpdate } from '../update.ts'
import { optionUsage, type OptionValue } from '../variants.ts'

/**
 * 등록·수정 양식이 들고 있는 값. 라이브러리 항목과 모양이 같지만 검사하지 않은 값이다(이름이 비었거나 범위가 뒤집혔을 수 있다).
 * 저장할 때 바탕 항목과 비교해 바뀐 필드만 applyUpdate로 넣는다. 그래서 사용자가 손대지 않은 필드의 출처('확인 필요')는 그대로 남는다.
 */

export interface DraftDimension {
  /** undefined는 비움, null은 숫자로 읽을 수 없는 입력 */
  mm: number | undefined | null
  estimated: boolean
  /** 바탕 항목의 출처. 사용자가 확인하면 'user'가 된다. */
  source: Source | undefined
}

export type Draft = Omit<FurnitureItem, 'id' | 'size' | 'provenance'> & {
  size: Record<Axis, DraftDimension>
  /** 값을 바꾸지 않고 사용자가 확인한 필드. 저장할 때 사용자 값이 된다. */
  confirmed: TrackedField[]
}

export function draftOf(item: FurnitureItem): Draft {
  const { id: _id, size, provenance: _p, ...rest } = structuredClone(item)
  return {
    ...rest,
    size: Object.fromEntries(axes.map((axis) => {
      const d = size[axis]
      return [axis, { mm: d?.mm, estimated: d?.estimated ?? false, source: d?.source }]
    })) as Record<Axis, DraftDimension>,
    confirmed: [],
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export interface DraftProblem {
  /** 'name', 'size.width'처럼 문제가 있는 자리 */
  field: string
  message: string
}

/** 저장하기 전에 양식에서 고칠 것. 항목의 형식 검사(parseItem)보다 먼저 사람이 알아볼 문장으로 알린다. */
export function draftProblems(draft: Draft): DraftProblem[] {
  const problems: DraftProblem[] = []
  if (draft.name.trim() === '') problems.push({ field: 'name', message: '이름을 적어 주세요' })
  for (const axis of axes) {
    if (draft.size[axis].mm === null) problems.push({ field: `size.${axis}`, message: `${axisLabel[axis]}를 숫자로 적어 주세요` })
  }
  draft.options.forEach((option, i) => {
    if (option.name.trim() === '') problems.push({ field: `options.${i}`, message: `옵션 ${i + 1}의 이름을 적어 주세요` })
    if (option.type === 'range') {
      for (const key of ['min', 'max', 'step'] as const) {
        if (!Number.isInteger(option[key]) || option[key] <= 0) {
          problems.push({ field: `options.${i}`, message: `${option.name || `옵션 ${i + 1}`}: 최소, 최대, 간격을 모두 적어 주세요` })
          break
        }
      }
      if (option.min > option.max) problems.push({ field: `options.${i}`, message: `${option.name}: 최소가 최대보다 큽니다` })
    }
    if (option.type === 'module' && (!Number.isInteger(option.width) || option.width <= 0)) {
      problems.push({ field: `options.${i}`, message: `${option.name || `옵션 ${i + 1}`}: 모듈 하나의 너비를 적어 주세요` })
    }
    if (option.type === 'choice') {
      if (option.values.some((v) => v.name.trim() === '')) problems.push({ field: `options.${i}`, message: `${option.name}: 값의 이름을 적어 주세요` })
    }
    if ((option.type === 'dimension' || option.type === 'choice' || option.type === 'module')
      && (option.type === 'module' ? option.counts : option.values).length === 0) {
      problems.push({ field: `options.${i}`, message: `${option.name || `옵션 ${i + 1}`}: 값을 하나 이상 넣어 주세요` })
    }
  })
  draft.rules.forEach((rule, i) => {
    if (rule.type !== 'exclude' && !Number.isInteger(rule.value)) problems.push({ field: `rules.${i}`, message: `규칙 ${rule.id}: 값을 적어 주세요` })
    if (rule.when.length === 0 || rule.when.some((c) => c.values.length === 0)) {
      problems.push({ field: `rules.${i}`, message: `규칙 ${rule.id}: 조건의 값을 하나 이상 골라 주세요` })
    }
  })
  draft.references.forEach((ref, i) => {
    if (ref.name.trim() === '' || !Number.isInteger(ref.mm)) problems.push({ field: `references.${i}`, message: `참고 치수 ${i + 1}의 이름과 길이를 적어 주세요` })
  })
  return problems
}

export const axisLabel: Record<Axis, string> = { width: '너비', depth: '깊이', height: '높이' }

/** 바탕 항목에서 양식으로 바뀐 것. 바뀐 것이 없으면 빈 객체다. */
export function draftUpdate(base: FurnitureItem, draft: Draft): ItemUpdate {
  const update: Record<string, unknown> = {}
  for (const field of trackedFields) {
    const before = (base as Record<string, unknown>)[field]
    const after = (draft as Record<string, unknown>)[field]
    if (!same(before, after) || draft.confirmed.includes(field)) {
      update[field] = after === undefined ? null : field === 'name' ? (after as string).trim() : after
    }
  }
  const size: NonNullable<ItemUpdate['size']> = {}
  for (const axis of axes) {
    const before = base.size[axis]
    const after = draft.size[axis]
    if (after.mm === null) continue
    if (after.mm === undefined) {
      if (before) size[axis] = null
    } else if (!before || before.mm !== after.mm || before.estimated !== after.estimated
      || (after.source === 'user' && before.source !== 'user')) {
      size[axis] = { mm: after.mm, estimated: after.estimated }
    }
  }
  if (Object.keys(size).length > 0) update.size = size
  const kept = new Set(draft.photos.map((p) => p.imageId))
  const had = new Set(base.photos.map((p) => p.imageId))
  const removed = base.photos.filter((p) => !kept.has(p.imageId)).map((p) => p.imageId)
  const added = draft.photos.filter((p) => !had.has(p.imageId))
  if (removed.length > 0) update.removePhotos = removed
  if (added.length > 0) update.addPhotos = added
  return update as ItemUpdate
}

/** 양식의 값으로 고친 항목. 형식에 맞지 않으면 FurnitureError(INVALID)를 던진다. 사용자가 고친 것이므로 출처는 사용자다. */
export function applyDraft(base: FurnitureItem, draft: Draft): FurnitureItem {
  const { item } = applyUpdate(base, draftUpdate(base, draft), { source: 'user' })
  // 값은 그대로 두고 확인만 한 치수. applyUpdate는 같은 값이면 넣지 않으므로 따로 확정한다.
  const confirmed = axes.filter((a) => draft.size[a].source === 'user' && item.size[a] && item.size[a].source !== 'user')
  return confirmed.length > 0 ? confirmDimensions(item, confirmed) : item
}

/** 양식에 고친 것이 있는지 */
export const isDirty = (base: FurnitureItem, draft: Draft) => Object.keys(draftUpdate(base, draft)).length > 0

/** 바꾸는 필드의 이름. 충돌을 알릴 때 쓴다. */
export const fieldNames: Record<string, string> = {
  name: '이름', category: '종류', sizing: '치수 방식', shape: '모양', options: '옵션', rules: '규칙', variants: '저장한 변형',
  references: '참고 치수', parts: '부품', color: '색', primaryPhoto: '대표 사진', link: '상품 링크', note: '비고',
  mount: '설치', rug: '깔개', 'size.width': '너비', 'size.depth': '깊이', 'size.height': '높이', photos: '사진',
}

/** 업데이트가 건드리는 필드. 치수는 'size.width'처럼, 사진은 'photos'다. */
export function updatedFields(update: ItemUpdate): string[] {
  return Object.entries(update).flatMap(([key, value]) => {
    if (key === 'size') return Object.keys(value as object).map((axis) => `size.${axis}`)
    if (key === 'addPhotos' || key === 'removePhotos') return ['photos']
    return [key]
  }).filter((key, i, all) => all.indexOf(key) === i)
}

/**
 * 내가 고친 것을 그사이 바뀐 최신 항목 위에 다시 얹는다. 다른 곳에서 고친 필드 중 내가 손대지 않은 것은 남는다.
 * both는 양쪽이 모두 고친 필드다. 이 필드는 내 값이 된다.
 */
export function rebase(base: FurnitureItem, draft: Draft, latest: FurnitureItem): { draft: Draft; both: string[] } {
  const mine = draftUpdate(base, draft)
  const theirs = changedBetween(base, latest)
  const both = updatedFields(mine).filter((f) => theirs.includes(f))
  const next = draftOf(latest)
  for (const [key, value] of Object.entries(mine)) {
    if (key === 'size') {
      for (const [axis, d] of Object.entries(value as Record<Axis, { mm: number; estimated?: boolean } | null>)) {
        next.size[axis as Axis] = d === null
          ? { mm: undefined, estimated: false, source: undefined }
          : { mm: d.mm, estimated: d.estimated ?? false, source: draft.size[axis as Axis].source }
      }
    } else if (key === 'addPhotos') {
      const have = new Set(next.photos.map((p) => p.imageId))
      next.photos = [...next.photos, ...(value as LibraryPhoto[]).filter((p) => !have.has(p.imageId))]
    } else if (key === 'removePhotos') {
      const gone = new Set(value as string[])
      next.photos = next.photos.filter((p) => !gone.has(p.imageId))
      if (next.primaryPhoto !== undefined && gone.has(next.primaryPhoto)) delete next.primaryPhoto
    } else {
      if (value === null) delete (next as Record<string, unknown>)[key]
      else (next as Record<string, unknown>)[key] = structuredClone(value)
    }
  }
  next.confirmed = draft.confirmed.slice()
  if (next.primaryPhoto !== undefined && !next.photos.some((p) => p.imageId === next.primaryPhoto)) delete next.primaryPhoto
  return { draft: next, both }
}

/** 두 항목 사이에 바뀐 필드 */
export function changedBetween(a: FurnitureItem, b: FurnitureItem): string[] {
  const fields: string[] = trackedFields.filter((f) => !same((a as Record<string, unknown>)[f], (b as Record<string, unknown>)[f]))
  for (const axis of axes) if (!same(a.size[axis], b.size[axis])) fields.push(`size.${axis}`)
  if (!same(a.photos, b.photos)) fields.push('photos')
  return fields
}

/** 쓰지 않은 id. prefix 뒤에 번호를 붙인다. */
export function freshId(used: Iterable<string>, prefix: string): string {
  const taken = new Set(used)
  for (let n = 1; ; n++) if (!taken.has(`${prefix}${n}`)) return `${prefix}${n}`
}

/** 옵션 값 하나를 지운다. 그 값만 고르는 조건의 규칙과, 그 값을 쓰는 저장한 변형도 지운다(optionUsage가 알려준 것). */
export function removeOptionValue(draft: Draft, optionId: string, value: OptionValue): Draft {
  const option = draft.options.find((o) => o.id === optionId)
  if (!option) return draft
  const usage = optionUsage(draft as unknown as FurnitureItem, optionId, value)
  const options = draft.options.map((o): FurnitureOption => {
    if (o.id !== optionId) return o
    switch (o.type) {
      case 'dimension': return { ...o, values: o.values.filter((v) => v !== value) }
      case 'choice': return { ...o, values: o.values.filter((v) => v.id !== value) }
      case 'module': return { ...o, counts: o.counts.filter((v) => v !== value) }
      case 'range': return o
    }
  })
  const rules = draft.rules.flatMap((rule) => {
    const when = rule.when.map((c) => (c.option === optionId ? { ...c, values: c.values.filter((v) => v !== value) } : c))
    // 값이 없는 조건은 어떤 조합에도 맞지 않는다. 그런 규칙은 남겨도 쓸모가 없어 지운다.
    return when.some((c) => c.values.length === 0) ? [] : [{ ...rule, when }]
  })
  const variants = draft.variants.filter((v) => !usage.variants.includes(v.id))
  return { ...draft, options, rules, variants }
}

/** 옵션 하나를 지운다. 그 옵션을 조건에 쓰는 규칙은 지우고, 저장한 변형에서는 그 옵션만 뺀다. */
export function removeOption(draft: Draft, optionId: string): Draft {
  return {
    ...draft,
    options: draft.options.filter((o) => o.id !== optionId),
    rules: draft.rules.filter((r) => !r.when.some((c) => c.option === optionId)),
    variants: draft.variants.map((v) => {
      if (!Object.hasOwn(v.selection, optionId)) return v
      const { [optionId]: _gone, ...selection } = v.selection
      return { ...v, selection }
    }),
  }
}

/** mm를 입력 단위의 글로. cm에서 1mm 자리가 있으면 소수 한 자리다. */
export function formatLength(mm: number | undefined | null, unit: LengthUnit): string {
  if (mm === undefined || mm === null) return ''
  if (unit === 'mm') return String(mm)
  return mm % 10 === 0 ? String(mm / 10) : (mm / 10).toFixed(1)
}

export type LengthInput = { ok: true; mm: number | undefined } | { ok: false; message: string }

/** 입력란의 글을 mm로. 빈 글은 비움이다. signed면 앞의 '-'를 받는다(더하기 규칙). */
export function readLength(text: string, unit: LengthUnit, signed = false): LengthInput {
  const trimmed = text.trim()
  if (trimmed === '') return { ok: true, mm: undefined }
  const negative = signed && /^[-−]/.test(trimmed)
  const body = negative ? trimmed.slice(1) : trimmed
  if (signed && /^0+(\.0*)?\s*(mm|cm|m)?$/i.test(body.trim())) return { ok: true, mm: 0 }
  const parsed = parseLength(body, unit)
  if (!parsed.ok) return { ok: false, message: parsed.message }
  return { ok: true, mm: negative ? -parsed.mm : parsed.mm }
}

/** 사진 목록에서 imageId 하나를 다른 사진으로 바꾼다. 대표 사진이었으면 대표도 옮긴다. */
export function replacePhoto(draft: Draft, imageId: string, photo: LibraryPhoto): Draft {
  const photos = draft.photos.filter((p) => p.imageId !== imageId)
  if (!photos.some((p) => p.imageId === photo.imageId)) photos.push(photo)
  return {
    ...draft,
    photos,
    ...(draft.primaryPhoto === imageId && { primaryPhoto: photo.imageId }),
  }
}

/** 되묻는 길이가 있는 자리 */
export type LengthPlace =
  | { kind: 'size'; axis: Axis }
  | { kind: 'value'; option: string; value: number }
  | { kind: 'range'; option: string; end: 'min' | 'max' }
  | { kind: 'module'; option: string }
  | { kind: 'rule'; rule: string }

export interface LengthAsk {
  /** 같은 질문에 다시 묻지 않으려고 답을 기억하는 열쇠. 종류와 자리, 값이 같으면 같다. */
  key: string
  place: LengthPlace
  mm: number
  suggestion: number
  message: string
}

/**
 * 종류에 비해 이상한 길이(FN-11). 기본 치수뿐 아니라 치수 옵션의 값, 범위의 끝, 모듈 너비 × 개수, set 규칙의 값도 본다.
 * 너비가 옵션으로만 정해지는 가구에서 206을 적어도 되묻게 하려는 것이다. 판정은 unusualLengths를 그대로 쓴다.
 * add 규칙은 차이라서 보지 않는다.
 */
export function lengthAsks(draft: Draft): LengthAsk[] {
  const asks: LengthAsk[] = []
  const check = (axis: Axis, mm: number, place: LengthPlace, where: string, keyPart: string) => {
    const [q] = unusualLengths(draft.category, { [axis]: mm })
    if (q) asks.push({ key: `${draft.category}:${keyPart}:${axis}:${mm}`, place, mm, suggestion: q.suggestion, message: where ? `${where}: ${q.message}` : q.message })
  }
  for (const axis of axes) {
    const mm = draft.size[axis].mm
    if (typeof mm === 'number') check(axis, mm, { kind: 'size', axis }, '', 'size')
  }
  for (const option of draft.options) {
    if (option.type === 'dimension') {
      for (const value of option.values) check(option.axis, value, { kind: 'value', option: option.id, value }, `옵션 ${option.name}의 값`, `v.${option.id}`)
    } else if (option.type === 'range') {
      for (const end of ['min', 'max'] as const) {
        if (Number.isInteger(option[end]) && option[end] > 0) {
          check(option.axis, option[end], { kind: 'range', option: option.id, end }, `옵션 ${option.name}의 ${end === 'min' ? '최소' : '최대'}`, `r.${option.id}.${end}`)
        }
      }
    } else if (option.type === 'module' && Number.isInteger(option.width) && option.width > 0) {
      // 모듈 하나의 너비를 cm로 적은 경우가 흔하다. 개수를 곱한 전체 너비로 판정하고 고칠 것은 모듈 너비로 묻는다.
      for (const count of option.counts) {
        const [q] = unusualLengths(draft.category, { width: option.width * count })
        if (!q) continue
        const suggestion = q.problem === 'small' ? option.width * 10 : Math.max(1, Math.round(option.width / 10))
        asks.push({
          key: `${draft.category}:m.${option.id}:width:${option.width}`, place: { kind: 'module', option: option.id }, mm: option.width, suggestion,
          message: `옵션 ${option.name}: ${count}개면 너비가 ${option.width * count}mm라 너무 ${q.problem === 'small' ? '작습니다' : '큽니다'}. 모듈 하나가 ${suggestion}mm인가요?`,
        })
        break
      }
    }
  }
  for (const rule of draft.rules) {
    if (rule.type === 'set' && Number.isInteger(rule.value) && rule.value > 0) check(rule.axis, rule.value, { kind: 'rule', rule: rule.id }, `규칙 ${rule.id}의 값`, `rule.${rule.id}`)
  }
  return asks
}

/** 되물은 자리의 값을 제안한 값으로 바꾼다. 사용자가 고른 경우에만 부른다. */
export function applySuggestion(draft: Draft, ask: LengthAsk): Draft {
  const { place, suggestion } = ask
  switch (place.kind) {
    case 'size':
      return { ...draft, size: { ...draft.size, [place.axis]: { ...draft.size[place.axis], mm: suggestion, source: 'user' } } }
    case 'rule':
      return { ...draft, rules: draft.rules.map((r) => (r.id === place.rule && r.type === 'set' ? { ...r, value: suggestion } : r)) }
    default:
      return {
        ...draft,
        options: draft.options.map((o): FurnitureOption => {
          if (o.id !== place.option) return o
          if (place.kind === 'value' && o.type === 'dimension') {
            // 제안한 값이 이미 있으면 겹치지 않게 원래 값만 뺀다.
            const values = o.values.includes(suggestion) ? o.values.filter((v) => v !== place.value) : o.values.map((v) => (v === place.value ? suggestion : v))
            return { ...o, values }
          }
          if (place.kind === 'range' && o.type === 'range') return { ...o, [place.end]: suggestion }
          if (place.kind === 'module' && o.type === 'module') return { ...o, width: suggestion }
          return o
        }),
      }
  }
}
