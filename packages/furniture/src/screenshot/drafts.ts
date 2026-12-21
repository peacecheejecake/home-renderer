import type { FurnitureCategory } from '@home-renderer/scene-core'
import { FurnitureError, LIBRARY_LIMITS, MAX_LENGTH, axes, axisNames, createItem, type Axis, type FurnitureOption, type Reference } from '../model.ts'
import { cleanLine } from '../product-page.ts'
import { createLibrarySuggestions, type LibrarySuggestionDraft } from '../suggestions.ts'
import { parseLength, unusualLengths } from '../units.ts'
import { screenshotKey, type DimensionReading, type OptionReading, type ScreenshotBox, type ScreenshotProductReading } from './response.ts'
import type { ScreenshotReading } from './scale.ts'

/**
 * 스크린샷 읽기 결과를 상품별 묶음과 라이브러리 양식 제안 초안으로(FN-3, 9, 10, 11, 계획 M4 2.8).
 * 앱은 묶음마다 지금 양식 항목에 createLibrarySuggestions로 묶어 사용자 값 보호를 받는다(M4-12a productPageDrafts와 같다).
 *
 * - 묶음: 장마다 Claude가 짚은 상품을 따른다. 이름이 같은 상품은 하나로 합친다. 사용자가 장을 옮기면(assignment)
 *   그 장에서 읽은 치수도 함께 옮겨 간다. 치수의 근거가 그 장이기 때문이다.
 * - 단위: 단위 표기가 분명한 값만 mm로 바꿔 제안한다. 단위가 없거나, 값이 종류에 비해 이상하거나(unusualLengths),
 *   장마다 다르게 읽혔으면 값을 채우지 않고 되묻는다(questions).
 * - 옵션 값에 딸린 치수도 단위가 분명하지 않으면 보통 치수와 같은 규칙·같은 형태로 되묻는다(target.option).
 *   묻는 동안 그 옵션의 그 축은 치수 목록 옵션으로 만들지 않고, 답하면 처음부터 그 단위로 적힌 것처럼 다시 만든다.
 * - 부분 치수(내부 칸 등)와 세 축이 아닌 치수는 참고 치수(references)로만 넣는다. 전체 치수로 쓰지 않는다.
 * - 전체 치수인데 축을 모르는 값(상품 이름에만 적힌 크기 등)은 축을 짐작하지 않고 늘 되묻는다(UNKNOWN_AXIS, M4-1 뒤 사용자 결정).
 * - 치수 제안의 출처는 'ai'라 적용해도 '확인 필요'로 남는다.
 * - 이미지 속 글은 판매자·화면의 자료다. 지시문처럼 보여도 값으로만 쓰고, cleanLine으로 길이를 자르고 제어·방향 문자를 지운다.
 */

/** 되묻기의 선택지 하나 */
export interface DimensionChoice {
  readonly mm: number
  readonly label: string
  /** 그 종류의 흔한 범위(usualRanges) 밖이다. 참고 치수는 범위가 없어 늘 false다 */
  readonly unusual: boolean
}

/** 되묻는 치수. 사용자가 choices에서 고르거나 직접 넣은 값을 answerDimensionQuestion으로 넣는다. */
export interface DimensionQuestion {
  /** 묶음 안에서 겹치지 않는다 */
  readonly id: string
  /**
   * size에 option이 있으면 그 옵션 값의 치수다. 답은 축 칸이 아니라 옵션 치수(치수 목록 옵션 또는 비고)에 들어간다.
   */
  readonly target:
    | { readonly kind: 'size'; readonly axis: Axis; readonly option?: { readonly name: string; readonly value: string } }
    | { readonly kind: 'reference'; readonly name: string }
  /**
   * NO_UNIT: 단위 표기가 없다. UNKNOWN_UNIT: 단위 표기는 있지만 모르는 단위다(선택지 없이 직접 넣는다).
   * UNUSUAL: 종류에 비해 너무 작거나 크다(단위를 잘못 읽었을 수 있다).
   * CONFLICT: 장마다 다른 값이다. INVALID: 1mm보다 작은 자리가 있거나 범위 밖이다.
   * UNKNOWN_AXIS: 단위는 분명하지만 전체 치수의 축(너비·깊이·높이)을 알 수 없다. 답은 참고 치수로 넣고, 축은 사용자가 양식에서 정한다.
   * 축도 모르고 단위도 불분명하면 단위 쪽 까닭(NO_UNIT 등)을 쓰고 문장에 축을 모른다고 덧붙인다.
   */
  readonly reason: 'NO_UNIT' | 'UNKNOWN_UNIT' | 'UNUSUAL' | 'CONFLICT' | 'INVALID' | 'UNKNOWN_AXIS'
  readonly message: string
  /** 근거: 어느 장에서 어떤 글자를 읽었는지(정리한 글) */
  readonly readings: readonly { readonly image: number; readonly text: string }[]
  /** 고를 수 있는 값(mm) */
  readonly choices: readonly DimensionChoice[]
  /** 직접 넣는 칸을 함께 열지. 선택지가 없거나 모두 흔한 범위 밖이면 true다 */
  readonly manual: boolean
  readonly confidence: number
}

/** 상품 하나로 묶인 스크린샷들과 그 양식 제안 초안 */
export interface ScreenshotProduct {
  /**
   * 묶음 이름표(응답의 상품 key를 cleanLine으로 정리한 것, 이름이 같아 합친 경우 앞의 것).
   * 사용자가 새 묶음으로 옮기면 그 key다. 화면에는 name을 보이고 key는 구분에만 쓴다.
   */
  readonly key: string
  /** 정리한 상품 이름(화면 표시용). 없을 수 있다 */
  readonly name?: string
  /** 이 묶음의 스크린샷 번호(보낸 순서) */
  readonly images: readonly number[]
  /** 잘라 가구 사진으로 쓸 상품 영역(원래 이미지 픽셀). 앞의 것이 대표 사진 후보다 */
  readonly photos: readonly { readonly image: number; readonly box: ScreenshotBox }[]
  readonly drafts: readonly LibrarySuggestionDraft[]
  readonly questions: readonly DimensionQuestion[]
  /** 제안으로 옮기지 못한 것의 안내 */
  readonly notices: readonly string[]
  readonly confidence: number
}

export interface ScreenshotGrouping {
  readonly products: readonly ScreenshotProduct[]
  /** 어느 상품에도 묶이지 않은 스크린샷 번호 */
  readonly unassigned: readonly number[]
}

/** 스크린샷 번호 → 묶음 key. null이면 상품이 아닌 장이다. */
export type ScreenshotAssignment = Readonly<Record<number, string | null>>

export interface ScreenshotGroupOptions {
  /** 사용자가 옮긴 묶음. 적지 않은 장은 응답(defaultScreenshotAssignment)을 따른다. 응답에 없는 key는 새 묶음이다 */
  readonly assignment?: ScreenshotAssignment
  /** 양식에서 정한 가구 종류. 치수가 이상한지 볼 때 쓴다. 없으면 읽은 종류, 그것도 없으면 other */
  readonly category?: FurnitureCategory
  /** 비고의 '출처:' 줄. 없으면 '스크린샷 N장에서 읽음'이다(상품 페이지 글 정리 M4-12는 그 글에서 읽었다고 적는다) */
  readonly source?: string
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

/** 이름이 같은 상품의 key를 앞의 상품 key로 모은다(FN-10: Claude가 같은 상품을 둘로 적은 경우) */
function canonicalKeys(reading: ScreenshotReading): (key: string) => string {
  const byName = new Map<string, string>()
  const map = new Map<string, string>()
  for (const p of reading.products) {
    const key = screenshotKey(p.key)
    const name = cleanLine(p.name)
    const n = name === undefined ? undefined : normalize(name)
    const first = n === undefined ? undefined : byName.get(n)
    map.set(key, first ?? key)
    if (n !== undefined && first === undefined) byName.set(n, key)
  }
  return (raw) => {
    const key = screenshotKey(raw)
    return map.get(key) ?? key
  }
}

/** 응답대로의 묶음. 이름이 같은 상품은 한 key로 모은다. 응답에 없는 장은 null이다 */
export function defaultScreenshotAssignment(reading: ScreenshotReading): Record<number, string | null> {
  const canonical = canonicalKeys(reading)
  const assignment: Record<number, string | null> = {}
  reading.images.forEach((_, i) => { assignment[i] = null })
  for (const s of reading.screenshots) assignment[s.image] = s.product === null ? null : canonical(s.product)
  return assignment
}

/** 장 하나를 다른 묶음(또는 상품 아님 null)으로 옮긴 새 assignment(M4-10b의 묶음 옮기기) */
export function moveScreenshot(assignment: ScreenshotAssignment, image: number, key: string | null): Record<number, string | null> {
  return { ...assignment, [image]: key }
}

type Unit = 'mm' | 'cm' | 'm' | 'in' | 'ft'

const UNITS: Record<string, Unit> = {
  mm: 'mm', '㎜': 'mm', 밀리: 'mm', 밀리미터: 'mm', millimeter: 'mm', millimetre: 'mm',
  cm: 'cm', '㎝': 'cm', 센티: 'cm', 센치: 'cm', 센티미터: 'cm', centimeter: 'cm', centimetre: 'cm',
  m: 'm', 미터: 'm', meter: 'm', metre: 'm',
  in: 'in', inch: 'in', inches: 'in', '"': 'in', '″': 'in', 인치: 'in',
  ft: 'ft', foot: 'ft', feet: 'ft', "'": 'ft', '′': 'ft', 피트: 'ft',
}

/** 인치·피트 → mm 배수. 반올림해 정수로 한다(치수 제안은 어차피 '확인 필요'로 남는다) */
const IMPERIAL = { in: 25.4, ft: 304.8 } as const

/** 정리한 단위 표기. 숨은 문자를 지우고 길이를 자른다. 비면 undefined(단위 표기 없음) */
const unitText = (unit: string | null) => cleanLine(unit ?? undefined, 20)

/** 단위 표기 원문을 단위로. "(단위: cm)" 같은 표기도 읽는다. 없거나 모르면 undefined(되묻는다) */
export function readUnit(unit: string | null): Unit | undefined {
  const cleaned = unitText(unit)
  if (cleaned === undefined) return undefined
  const text = normalize(cleaned).replace(/[()[\]{}.]/g, '').replace(/^단위[:：]?/, '')
  return UNITS[text]
}

type Resolved =
  | { kind: 'ok'; mm: number }
  | { kind: 'NO_UNIT' | 'INVALID'; choices: number[] }
  | { kind: 'UNKNOWN_UNIT'; unit: string; choices: number[] }

const validMm = (mm: number) => Number.isSafeInteger(mm) && mm > 0 && mm <= MAX_LENGTH

/** 읽은 값 하나를 mm로. 값을 읽지 못했으면 null */
function resolve(d: DimensionReading): Resolved | null {
  if (d.value === null) return null
  const number = String(d.value)
  const unit = readUnit(d.unit)
  const written = unitText(d.unit)
  if (!unit && written !== undefined) return { kind: 'UNKNOWN_UNIT', unit: written, choices: [] }
  if (unit === 'in' || unit === 'ft') {
    const mm = Math.round(d.value * IMPERIAL[unit])
    return validMm(mm) ? { kind: 'ok', mm } : { kind: 'INVALID', choices: [] }
  }
  if (!unit) {
    const choices = (['mm', 'cm'] as const).flatMap((u) => {
      const parsed = parseLength(number, u)
      return parsed.ok ? [parsed.mm] : []
    })
    return { kind: 'NO_UNIT', choices }
  }
  const parsed = parseLength(`${number}${unit}`)
  if (parsed.ok) return { kind: 'ok', mm: parsed.mm }
  // 1mm보다 작은 자리는 어림하지 않고 반올림한 값을 골라 보게 한다.
  const rounded = Math.round(d.value * { mm: 1, cm: 10, m: 1000 }[unit])
  return { kind: 'INVALID', choices: validMm(rounded) ? [rounded] : [] }
}

const mmLabel = (mm: number) => `${mm.toLocaleString('ko-KR')}mm`

/** 선택지에 흔한 범위 밖 표시를 단다. axis가 없으면(참고 치수) 범위가 없다 */
function choicesOf(
  values: readonly { mm: number; label?: string }[], axis: Axis | undefined, category: FurnitureCategory,
): { choices: DimensionChoice[]; manual: boolean } {
  const choices = values.map(({ mm, label }) => ({
    mm, label: label ?? mmLabel(mm), unusual: axis !== undefined && unusualLengths(category, { [axis]: mm }).length > 0,
  }))
  return { choices, manual: choices.length === 0 || choices.every((c) => c.unusual) }
}

interface Read { image: number; text: string; confidence: number; resolved: Resolved }

/** 단위가 분명한 읽기의 mm. 옵션별 치수에는 그런 읽기만 모은다 */
const mmOf = (r: Read) => (r.resolved.kind === 'ok' ? r.resolved.mm : 0)

const evidence = (reads: readonly Read[]) => reads.map((r) => ({ image: r.image, text: r.text }))
const maxConfidence = (reads: readonly { confidence: number }[]) => reads.reduce((m, r) => Math.max(m, r.confidence), 0)

/** 정리한 글. 비면 undefined. 글자 수는 라이브러리 한도(100)다. */
const clean = (value: string | null | undefined, max: number = LIBRARY_LIMITS.text) => cleanLine(value ?? undefined, max)

/** 코드 포인트 기준으로 자른다(써러게이트 짝을 가르지 않는다). */
function cut(value: string, max: number): string {
  const points = Array.from(value)
  return points.length <= max ? value : `${points.slice(0, max - 1).join('')}…`
}

/**
 * 되묻는 문장. 선택지(choices)에 따라 무엇을 하면 되는지 달리 말한다.
 * 단위가 없는데 mm·cm 어느 쪽으로 읽어도 흔한 범위 밖이면 '골라 주세요'만으로는 맞는 답이 없을 수 있어 직접 넣는 길을 함께 말한다.
 */
function questionMessage(
  reason: 'NO_UNIT' | 'UNKNOWN_UNIT' | 'INVALID', what: string, unit: string | undefined, choices: readonly DimensionChoice[],
): string {
  if (reason === 'UNKNOWN_UNIT') return `${what}의 단위 '${unit ?? ''}'를 알 수 없습니다. mm로 바꾼 값을 직접 넣어 주세요`
  if (reason === 'NO_UNIT') {
    if (choices.length === 0) return `${what}의 단위가 보이지 않고 읽은 값을 mm로 바꿀 수 없습니다. mm로 바꾼 값을 직접 넣어 주세요`
    if (choices.every((c) => c.unusual)) {
      return `${what}의 단위가 보이지 않고, mm로 읽어도 cm로 읽어도 흔한 범위 밖입니다. 맞는 값을 고르거나 mm로 직접 넣어 주세요`
    }
    return `${what}의 단위가 보이지 않습니다. mm인지 cm인지 골라 주세요`
  }
  if (choices.length === 0) return `${what} 값을 mm 정수로 바꿀 수 없습니다. mm로 바꾼 값을 직접 넣어 주세요`
  return `${what} 값을 mm 정수로 바꿀 수 없습니다. 반올림한 값을 고르거나 직접 넣어 주세요`
}

/** 되묻지 않은 값들 중에서 축 하나의 제안 또는 질문 */
function decideAxis(axis: Axis, reads: readonly Read[], category: FurnitureCategory):
  { draft?: { mm: number; confidence: number }; question?: DimensionQuestion } {
  if (reads.length === 0) return {}
  const target = { kind: 'size' as const, axis }
  const id = `size.${axis}`
  const certain = reads.filter((r): r is Read & { resolved: { kind: 'ok'; mm: number } } => r.resolved.kind === 'ok')
  const values = [...new Set(certain.map((r) => r.resolved.mm))]
  if (values.length > 1) {
    return {
      question: {
        id, target, reason: 'CONFLICT', readings: evidence(certain), confidence: maxConfidence(certain),
        message: `${axisNames[axis]}가 스크린샷마다 다르게 읽혔습니다. 맞는 값을 골라 주세요`,
        ...choicesOf(values.map((mm) => ({ mm })), axis, category),
      },
    }
  }
  if (values.length === 1) {
    // 단위가 분명한 값이 있으면 단위 없는 같은 축의 값은 보지 않는다(같은 값을 표기만 달리 적은 경우가 대부분이다).
    const mm = values[0]!
    const unusual = unusualLengths(category, { [axis]: mm })[0]
    if (!unusual) return { draft: { mm, confidence: maxConfidence(certain) } }
    return {
      question: {
        id, target, reason: 'UNUSUAL', readings: evidence(certain), confidence: maxConfidence(certain), message: unusual.message,
        ...choicesOf([{ mm, label: `${mmLabel(mm)}(읽은 대로)` }, ...(validMm(unusual.suggestion) ? [{ mm: unusual.suggestion }] : [])], axis, category),
      },
    }
  }
  return { question: unitQuestion(id, target, axisNames[axis], reads, axis, category) }
}

/** 단위가 분명한 읽기가 하나도 없는 축의 질문. 보통 치수와 옵션 값의 치수가 함께 쓴다 */
function unitQuestion(
  id: string, target: DimensionQuestion['target'], what: string, reads: readonly Read[], axis: Axis, category: FurnitureCategory,
): DimensionQuestion {
  const choices = [...new Set(reads.flatMap((r) => (r.resolved.kind === 'ok' ? [] : r.resolved.choices)))]
  const unknown = reads.find((r) => r.resolved.kind === 'UNKNOWN_UNIT')?.resolved as { unit: string } | undefined
  const reason = reads.some((r) => r.resolved.kind === 'NO_UNIT') ? 'NO_UNIT' : unknown ? 'UNKNOWN_UNIT' : 'INVALID'
  const options = choicesOf(choices.map((mm) => ({ mm })), axis, category)
  return {
    id, target, reason, readings: evidence(reads), confidence: maxConfidence(reads),
    message: questionMessage(reason, what, unknown?.unit, options.choices),
    ...options,
  }
}

interface MergedOption { name: string; values: string[] }

/** 이름이 같은 옵션을 합치고 값을 정리한다 */
function mergeOptions(sources: readonly ScreenshotProductReading[]): MergedOption[] {
  const merged = new Map<string, MergedOption>()
  for (const option of sources.flatMap((p): OptionReading[] => p.options)) {
    const name = clean(option.name)
    if (!name) continue
    const entry = merged.get(normalize(name)) ?? { name, values: [] }
    merged.set(normalize(name), entry)
    for (const v of option.values) {
      const value = clean(v)
      if (value && !entry.values.some((x) => normalize(x) === normalize(value)) && entry.values.length < LIBRARY_LIMITS.values) {
        entry.values.push(value)
      }
    }
  }
  return [...merged.values()].filter((o) => o.values.length > 0)
}

/**
 * 옵션 값 치수의 답을 넣어 묶음을 다시 만드는 데 필요한 것. 옵션 치수는 옵션의 모든 값을 함께 보아야 정해지므로
 * (치수 목록 옵션, 보통 치수, 비고) 답 하나만 초안에 끼워 넣을 수 없어 처음부터 다시 만든다.
 * 묶음 객체의 모양(공개 타입)을 바꾸지 않으려고 따로 둔다.
 */
interface Rebuild {
  build(optionAnswers: ReadonlyMap<string, number>): ScreenshotProduct
  /** 지금까지 받은 옵션 값 치수의 답(질문 id → mm) */
  readonly optionAnswers: ReadonlyMap<string, number>
  /** 지금까지 받은 보통 치수·참고 치수의 답. 다시 만든 뒤 아직 그 질문이 있으면 다시 넣는다 */
  readonly otherAnswers: readonly (readonly [string, number])[]
}
const rebuilds = new WeakMap<ScreenshotProduct, Rebuild>()

function buildProduct(
  key: string, images: readonly number[], sources: readonly ScreenshotProductReading[], reading: ScreenshotReading,
  categoryOption: FurnitureCategory | undefined, source: string | undefined, optionAnswers: ReadonlyMap<string, number>,
): ScreenshotProduct {
  const notices: string[] = []
  const imageSet = new Set(images)
  const first = <K extends 'name' | 'category' | 'brand' | 'price' | 'color'>(field: K) =>
    sources.map((p) => p[field]).find((v) => v !== null) ?? null
  const confidence = maxConfidence(sources)
  const name = clean(first('name'))
  const readCategory = first('category')
  const category = categoryOption ?? readCategory ?? 'other'

  const photos = reading.screenshots
    .filter((s) => imageSet.has(s.image) && s.box !== null)
    .sort((a, b) => a.image - b.image)
    .map((s) => ({ image: s.image, box: s.box! }))

  // 근거 장이 이 묶음에 있는 치수만 쓴다(장을 옮기면 치수도 따라간다). 같은 읽기가 두 상품에 적혀도 값이 같으면 하나로 본다.
  const dims = reading.products.flatMap((p) => p.dimensions).filter((d) => imageSet.has(d.image))
  const toRead = (d: DimensionReading): Read | null => {
    const resolved = resolve(d)
    return resolved && { image: d.image, text: clean(d.text) ?? '', confidence: d.confidence, resolved }
  }

  const options = mergeOptions(sources)
  const optionOf = (d: DimensionReading) => {
    const value = clean(d.option)
    if (!value) return undefined
    const option = options.find((o) => o.values.some((v) => normalize(v) === normalize(value)))
    return option && { option, value: option.values.find((v) => normalize(v) === normalize(value))! }
  }

  const sizeReads = new Map<Axis, Read[]>(axes.map((a) => [a, []]))
  const referenceDims: DimensionReading[] = []
  const optionNotes: string[] = []
  /** 옵션 → 축 → 옵션 값 → 읽은 값들(단위가 분명한 것만) */
  const optionDims = new Map<MergedOption, Map<Axis, Map<string, Read[]>>>()
  /** 단위가 분명하지 않은 옵션 값 치수. 옵션·축·옵션 값마다 모아 되묻는다 */
  const optionUnclear: { option: MergedOption; axis: Axis; value: string; reads: Read[] }[] = []
  const addOptionRead = (option: MergedOption, axis: Axis, value: string, read: Read) => {
    const byAxis = optionDims.get(option) ?? new Map<Axis, Map<string, Read[]>>()
    optionDims.set(option, byAxis)
    const byValue = byAxis.get(axis) ?? new Map<string, Read[]>()
    byAxis.set(axis, byValue)
    byValue.set(value, [...(byValue.get(value) ?? []), read])
  }
  for (const d of dims) {
    const axis = (axes as readonly string[]).includes(d.axis) ? d.axis as Axis : undefined
    if (d.scope === 'part' || !axis) {
      referenceDims.push(d)
      continue
    }
    const read = toRead(d)
    if (!read) continue
    if (d.option === null) {
      sizeReads.get(axis)!.push(read)
      continue
    }
    const matched = optionOf(d)
    if (!matched) {
      // 옵션 목록에 없는 값이라 답을 넣을 옵션이 없다. 비고로만 남긴다.
      optionNotes.push(`${clean(d.option) ?? '옵션'}: ${read.text || axisNames[axis]}${read.resolved.kind === 'ok' ? '' : '(단위 확인 필요)'}`)
      continue
    }
    if (read.resolved.kind !== 'ok') {
      const same = optionUnclear.find((u) => u.option === matched.option && u.axis === axis && u.value === matched.value)
      if (same) same.reads.push(read)
      else optionUnclear.push({ option: matched.option, axis, value: matched.value, reads: [read] })
      continue
    }
    addOptionRead(matched.option, axis, matched.value, read)
  }

  // 단위가 분명하지 않은 옵션 값 치수: 보통 치수(decideAxis)와 같이, 같은 옵션 값·축에 단위가 분명한 값이 있으면 그것을 쓰고
  // 없으면 되묻는다. 답한 것은 그 단위로 적혀 있던 것처럼 넣는다. 묻는 동안 그 옵션의 그 축은 정해지지 않은 것으로 둔다.
  const optionQuestions: DimensionQuestion[] = []
  const pendingAxes = new Map<MergedOption, Set<Axis>>()
  for (const { option, axis, value, reads } of optionUnclear) {
    if ((optionDims.get(option)?.get(axis)?.get(value) ?? []).length > 0) continue
    const id = `option.${options.indexOf(option)}.${option.values.indexOf(value)}.${axis}`
    const answer = optionAnswers.get(id)
    if (answer !== undefined) {
      const first = reads[0]!
      addOptionRead(option, axis, value, { image: first.image, text: first.text, confidence: maxConfidence(reads), resolved: { kind: 'ok', mm: answer } })
      continue
    }
    const target = { kind: 'size' as const, axis, option: { name: option.name, value } }
    optionQuestions.push(unitQuestion(id, target, `'${cut(`${option.name} ${value}`, LIBRARY_LIMITS.text)}' ${axisNames[axis]}`, reads, axis, category))
    pendingAxes.set(option, (pendingAxes.get(option) ?? new Set<Axis>()).add(axis))
  }

  // 옵션별 치수: 한 축만 옵션 값마다 달라지면 치수 목록 옵션으로 둔다. 모든 값에서 같으면 보통 치수로 본다.
  // 두 축 이상이 함께 달라지면 규칙이 필요해 비고로만 남긴다(사용자가 양식에서 규칙을 만든다).
  const dimensionOptions: FurnitureOption[] = []
  const consumed = new Set<MergedOption>()
  for (const [option, byAxis] of optionDims) {
    const varying: { axis: Axis; values: number[] }[] = []
    /** 옵션 값마다 하나씩 정해지지 않은 축(비고로 남긴다) */
    const unsettled = new Set<Axis>(pendingAxes.get(option))
    for (const [axis, byValue] of byAxis) {
      if (unsettled.has(axis)) continue
      const perValue = option.values.map((v) => new Set((byValue.get(v) ?? []).map((r) => mmOf(r))))
      if (perValue.some((s) => s.size !== 1)) {
        unsettled.add(axis)
        continue
      }
      const distinct = [...new Set(perValue.map((s) => [...s][0]!))]
      if (distinct.length === 1) {
        // 모든 옵션 값에서 같은 치수는 옵션과 상관없는 보통 치수다.
        sizeReads.get(axis)!.push(...[...byValue.values()].flat())
      } else {
        varying.push({ axis, values: distinct })
      }
    }
    if (unsettled.size === 0 && varying.length === 1) {
      const { axis, values } = varying[0]!
      dimensionOptions.push({ id: `screenshot-option-${dimensionOptions.length + 1}`, name: option.name, type: 'dimension', axis, values })
      consumed.add(option)
      // 이 축은 옵션이 정하므로 옵션 없는 같은 축의 값은 되묻지 않고 비고로 둔다.
      for (const r of sizeReads.get(axis)!.splice(0)) optionNotes.push(`${axisNames[axis]}: ${r.text}`)
      continue
    }
    for (const axis of [...unsettled, ...varying.map((v) => v.axis)]) {
      for (const [value, reads] of byAxis.get(axis) ?? []) {
        optionNotes.push(`${option.name} ${value}: ${axisNames[axis]} ${[...new Set(reads.map(mmOf))].map(mmLabel).join(', ')}`)
      }
    }
  }
  const drafts: LibrarySuggestionDraft[] = []
  const questions: DimensionQuestion[] = []
  const add = (field: LibrarySuggestionDraft['field'], value: unknown, c: number) =>
    drafts.push({ id: field, field, value, source: 'ai', confidence: c })

  if (name) add('name', name, confidence)
  if (readCategory) add('category', readCategory, confidence)
  for (const axis of axes) {
    const decided = decideAxis(axis, sizeReads.get(axis)!, category)
    if (decided.draft) add(`size.${axis}`, { mm: decided.draft.mm, estimated: false }, decided.draft.confidence)
    if (decided.question) questions.push(decided.question)
  }
  questions.push(...optionQuestions)

  const choiceOptions: FurnitureOption[] = options.filter((o) => !consumed.has(o)).map((o, i) => ({
    id: `screenshot-choice-${i + 1}`, name: o.name, type: 'choice',
    values: o.values.map((v, j) => ({ id: `v${j + 1}`, name: v })),
  }))
  const allOptions = [...dimensionOptions, ...choiceOptions]
  if (allOptions.length > LIBRARY_LIMITS.options) notices.push(`옵션이 ${allOptions.length}개라 앞의 ${LIBRARY_LIMITS.options}개만 제안합니다`)
  if (allOptions.length > 0) add('options', allOptions.slice(0, LIBRARY_LIMITS.options), confidence)

  // 참고 치수: 단위가 분명한 것만 넣고 나머지는 되묻는다.
  // 전체 치수인데 축이 other인 값은 단위가 분명해도 되묻는다. 상품 이름에만 적힌 크기처럼 어느 축인지 모르는 값을
  // 너비 등으로 짐작하면 틀린 값이 조용히 들어갈 수 있어서다(M4-1 실측의 bali3·aslan, 사용자 결정 '항상 되묻기').
  const references: Reference[] = []
  const referenceReads: Read[] = []
  /** 같은 이름·같은 값의 축 질문은 하나로 모으고 근거만 더한다(같은 크기를 여러 장에서 읽은 경우) */
  const axisQuestions = new Map<string, { index: number; reads: Read[] }>()
  referenceDims.forEach((d, i) => {
    const read = toRead(d)
    if (!read) return
    const axis = (axes as readonly string[]).includes(d.axis) ? axisNames[d.axis as Axis] : undefined
    const label = clean(d.label) ?? axis ?? (read.text || '참고 치수')
    const refName = d.option === null ? label : cut(`${clean(d.option) ?? ''} ${label}`.trim(), LIBRARY_LIMITS.text)
    const unknownAxis = d.scope === 'overall' && d.axis === 'other'
    if (unknownAxis && read.resolved.kind === 'ok') {
      const mm = read.resolved.mm
      const same = axisQuestions.get(JSON.stringify([refName, mm]))
      if (same) {
        same.reads.push(read)
        const q = questions[same.index]!
        questions[same.index] = { ...q, readings: evidence(same.reads), confidence: maxConfidence(same.reads) }
        return
      }
      axisQuestions.set(JSON.stringify([refName, mm]), { index: questions.length, reads: [read] })
      questions.push({
        id: `reference.${i}`, target: { kind: 'reference', name: refName }, reason: 'UNKNOWN_AXIS',
        readings: evidence([read]), confidence: read.confidence,
        message: `'${refName}' ${mmLabel(mm)}가 너비·깊이·높이 중 어느 축인지 알 수 없습니다. 값이 맞으면 골라 참고 치수로 넣고, 축을 알면 양식의 그 칸에 직접 넣어 주세요`,
        ...choicesOf([{ mm }], undefined, category),
      })
      return
    }
    if (read.resolved.kind === 'ok') {
      const mm = read.resolved.mm
      if (!references.some((r) => r.name === refName && r.mm === mm)) {
        references.push({ name: refName, mm })
        referenceReads.push(read)
      }
      return
    }
    const resolved = read.resolved
    const options = choicesOf(resolved.choices.map((mm) => ({ mm })), undefined, category)
    questions.push({
      id: `reference.${i}`, target: { kind: 'reference', name: refName }, reason: resolved.kind,
      readings: evidence([read]), confidence: read.confidence,
      message: questionMessage(resolved.kind, `참고 치수 '${refName}'`, resolved.kind === 'UNKNOWN_UNIT' ? resolved.unit : undefined, options.choices)
        + (unknownAxis ? '. 어느 축(너비·깊이·높이)인지도 알 수 없어 답은 참고 치수로 넣습니다. 축을 알면 양식의 그 칸에 직접 넣어 주세요' : ''),
      ...options,
    })
  })
  if (references.length > LIBRARY_LIMITS.references) notices.push(`참고 치수가 ${references.length}개라 앞의 ${LIBRARY_LIMITS.references}개만 제안합니다`)
  if (references.length > 0) add('references', references.slice(0, LIBRARY_LIMITS.references), maxConfidence(referenceReads))

  const brand = clean(first('brand'))
  const price = clean(first('price'))
  const color = clean(first('color'))
  const lines = [
    brand && `브랜드: ${brand}`,
    price && `가격: ${price}`,
    color && `색상: ${color}`,
    ...[...new Set(optionNotes)].map((l) => `옵션 치수: ${clean(l) ?? ''}`),
    `출처: ${source ?? `스크린샷 ${images.length}장에서 읽음`}`,
  ].filter((l): l is string => typeof l === 'string')
  if (lines.length > 1) add('note', cut(lines.join('\n'), LIBRARY_LIMITS.note), confidence)

  return {
    key, ...(name && { name }), images: [...images], photos,
    drafts: validDrafts(drafts), questions, notices, confidence,
  }
}

/** 새 항목에 넣어 보아 형식에 맞는 초안만 남긴다(productPageDrafts와 같다). 앱은 지금 항목으로 다시 묶는다 */
function validDrafts(drafts: readonly LibrarySuggestionDraft[]): LibrarySuggestionDraft[] {
  const blank = createItem({ id: 'screenshot', name: '스크린샷 가구' })
  return drafts.filter((draft) => {
    try {
      createLibrarySuggestions(blank, { items: [draft] })
      return true
    } catch {
      return false
    }
  })
}

/**
 * 읽기 결과를 상품별로 묶고 묶음마다 양식 제안 초안을 만든다. 묶음 순서는 첫 스크린샷 번호 순서다.
 * 응답에 장이 하나도 묶이지 않은 상품은 버린다(근거가 없다).
 */
export function groupScreenshots(reading: ScreenshotReading, options: ScreenshotGroupOptions = {}): ScreenshotGrouping {
  const canonical = canonicalKeys(reading)
  const assignment = defaultScreenshotAssignment(reading)
  for (const [image, key] of Object.entries(options.assignment ?? {})) {
    const i = Number(image)
    if (Number.isInteger(i) && i >= 0 && i < reading.images.length) assignment[i] = key === null ? null : canonical(key)
  }
  const groups = new Map<string, number[]>()
  const unassigned: number[] = []
  for (let i = 0; i < reading.images.length; i++) {
    const key = assignment[i] ?? null
    if (key === null) {
      unassigned.push(i)
      continue
    }
    groups.set(key, [...(groups.get(key) ?? []), i])
  }
  const products = [...groups].map(([key, images]) => {
    const sources = reading.products.filter((p) => canonical(p.key) === key)
    const build = (optionAnswers: ReadonlyMap<string, number>) =>
      buildProduct(key, images, sources, reading, options.category, options.source, optionAnswers)
    const product = build(new Map())
    rebuilds.set(product, { build, optionAnswers: new Map(), otherAnswers: [] })
    return product
  })
  return { products, unassigned }
}

/**
 * 되묻기에 답한다. 고른 값(mm)을 그 축의 치수 제안이나 참고 치수 제안에 넣고 질문을 지운 새 묶음을 돌려준다.
 * 옵션 값의 치수 질문(target.option)이면 그 값이 처음부터 mm로 적혀 있던 것처럼 묶음을 다시 만든다(치수 목록 옵션이 되거나
 * 비고에 남는다). 앞서 넣은 다른 답은 이어진다. 이런 질문은 groupScreenshots나 이 함수가 돌려준 묶음에만 답할 수 있다.
 * 값은 여전히 스크린샷에서 읽은 것이라 출처는 'ai'('확인 필요')다. 잘못된 값이나 없는 질문이면 FurnitureError(INVALID).
 */
export function answerDimensionQuestion(product: ScreenshotProduct, questionId: string, mm: number): ScreenshotProduct {
  const question = product.questions.find((q) => q.id === questionId)
  if (!question) throw new FurnitureError('INVALID', `없는 질문입니다: ${questionId}`)
  if (!validMm(mm)) throw new FurnitureError('INVALID', `${mm}: 1mm부터 10km까지의 정수만 됩니다`)
  const rebuild = rebuilds.get(product)
  if (question.target.kind === 'size' && question.target.option) {
    if (!rebuild) throw new FurnitureError('INVALID', '옵션 치수의 답은 groupScreenshots가 만든 묶음에만 넣을 수 있습니다')
    const optionAnswers = new Map(rebuild.optionAnswers).set(questionId, mm)
    let next = rebuild.build(optionAnswers)
    rebuilds.set(next, { ...rebuild, optionAnswers, otherAnswers: [] })
    // 다시 만들면 앞서 답한 보통 치수·참고 치수의 질문도 되살아나므로 그 답을 다시 넣는다. 그 질문이 없어졌으면(옵션 답으로
    // 정해진 경우 등) 버린다.
    for (const [id, answer] of rebuild.otherAnswers) {
      if (next.questions.some((q) => q.id === id)) next = answerDimensionQuestion(next, id, answer)
    }
    return next
  }
  let drafts: LibrarySuggestionDraft[]
  if (question.target.kind === 'size') {
    const field = `size.${question.target.axis}` as const
    drafts = [
      ...product.drafts.filter((d) => d.field !== field),
      { id: field, field, value: { mm, estimated: false }, source: 'ai', confidence: question.confidence },
    ]
  } else {
    const existing = product.drafts.find((d) => d.field === 'references')
    const list = [...((existing?.value as Reference[] | undefined) ?? [])]
    const name = question.target.name
    if (!list.some((r) => r.name === name && r.mm === mm)) list.push({ name, mm })
    if (list.length > LIBRARY_LIMITS.references) throw new FurnitureError('INVALID', `참고 치수는 ${LIBRARY_LIMITS.references}개까지입니다`)
    const draft: LibrarySuggestionDraft = {
      id: 'references', field: 'references', value: list, source: 'ai',
      confidence: Math.max(existing?.confidence ?? 0, question.confidence),
    }
    drafts = existing ? product.drafts.map((d) => (d === existing ? draft : d)) : [...product.drafts, draft]
  }
  const next = { ...product, drafts: validDrafts(drafts), questions: product.questions.filter((q) => q !== question) }
  if (rebuild) rebuilds.set(next, { ...rebuild, otherAnswers: [...rebuild.otherAnswers, [questionId, mm]] })
  return next
}
