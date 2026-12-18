import {
  furnitureCategories, partsSchema, type FurnitureCategory, type FurnitureVersion, type Part, type Scene, type Size, type Viewpoint,
} from '@home-renderer/scene-core'
import { z } from 'zod'
import type { Outcome, Request, ToolReply } from './connection.ts'
import { cut } from './text.ts'

/**
 * 가구 라이브러리를 에이전트가 다루는 길. mcp는 furniture 모듈을 참조하지 않으므로(요구사항 5장) 라이브러리 항목의 모양을
 * 여기에 같은 구조로 적고, 집이 있는 쪽(app)이 furniture의 계산으로 구현한다. 이름과 단위를 옵션 id와 mm로 바꾸는 일은
 * 여기서 하고, 저장과 계산(사본, 검색, 들어가는 가구)은 구현하는 쪽이 한다.
 */

export const AXES = ['width', 'depth', 'height'] as const
export type Axis = (typeof AXES)[number]
export type Source = 'user' | 'document' | 'ai'

export interface LibraryDimension { mm: number; source: Source; estimated: boolean }
export type LibraryOption =
  | { id: string; name: string; type: 'dimension'; axis: Axis; values: number[] }
  | { id: string; name: string; type: 'range'; axis: Axis; min: number; max: number; step: number }
  | { id: string; name: string; type: 'choice'; values: { id: string; name: string; color?: string | undefined }[] }
  | { id: string; name: string; type: 'module'; width: number; counts: number[] }
export interface LibraryCondition { option: string; values: (number | string)[] }
export type LibraryRule =
  | { id: string; when: LibraryCondition[]; type: 'set'; axis: Axis; value: number }
  | { id: string; when: LibraryCondition[]; type: 'add'; axis: Axis; value: number }
  | { id: string; when: LibraryCondition[]; type: 'exclude' }
export type LibrarySelection = Record<string, number | string>
export interface LibraryPhoto { imageId: string; width: number; height: number }

export const SIZINGS = ['fixed', 'stretch', 'module'] as const
export const SHAPES = ['table', 'chair', 'sofa', 'modular-sofa', 'bed', 'bookshelf', 'drawers', 'cabinet', 'appliance', 'rug', 'box'] as const

/** 라이브러리의 가구 하나(furniture의 FurnitureItem과 같은 모양) */
export interface LibraryItem {
  id: string
  name: string
  category: FurnitureCategory
  sizing: (typeof SIZINGS)[number]
  shape?: (typeof SHAPES)[number] | undefined
  size: Partial<Record<Axis, LibraryDimension>>
  options: LibraryOption[]
  rules: LibraryRule[]
  variants: { id: string; name?: string | undefined; selection: LibrarySelection }[]
  references: { name: string; mm: number }[]
  parts?: Part[] | undefined
  color?: string | undefined
  photos: LibraryPhoto[]
  primaryPhoto?: string | undefined
  link?: string | undefined
  note?: string | undefined
  mount: 'floor' | 'wall'
  rug: boolean
  provenance?: Partial<Record<string, { source: Source; confidence?: number | undefined }>> | undefined
}

/** 라이브러리 항목 고치기(furniture의 ItemUpdate와 같은 모양). null은 비우기다. */
export interface ItemChange {
  name?: string
  category?: FurnitureCategory
  sizing?: LibraryItem['sizing']
  shape?: LibraryItem['shape'] | null
  options?: LibraryOption[]
  rules?: LibraryRule[]
  variants?: LibraryItem['variants']
  references?: LibraryItem['references']
  parts?: Part[] | null
  color?: string | null
  primaryPhoto?: string | null
  link?: string | null
  note?: string | null
  mount?: 'floor' | 'wall'
  rug?: boolean
  size?: Partial<Record<Axis, { mm: number; estimated?: boolean } | null>>
  addPhotos?: LibraryPhoto[]
}

/** 가구와, 계산해 둔 상태 */
export interface LibraryEntry {
  item: LibraryItem
  /** 기본 조합에서 빠진 치수. 있으면 초안이라 놓을 수 없다. */
  missing: Axis[]
  /** 종류에 비해 지나치게 작거나 큰 기본 치수. 단위를 잘못 적었을 수 있다. */
  unusual: { axis: Axis; mm: number; suggestion: number }[]
  /** 어떤 조합도 놓을 수 없게 하는 구조의 문제(치수 방식과 옵션이 맞지 않음 등). 글에 가구에 적힌 이름이 들 수 있다. */
  problems: string[]
}

export interface Skipped { field: string; reason: 'USER_VALUE' | 'USER_ONLY' | 'LIMIT' }

export interface LibrarySaved {
  entry: LibraryEntry
  /** 사용자 값이라 바꾸지 않은 것 */
  skipped: Skipped[]
}

export interface FurnitureQuery {
  text?: string | undefined
  category?: FurnitureCategory | undefined
  size?: Partial<Record<Axis, { min?: number | undefined; max?: number | undefined }>> | undefined
  color?: string | undefined
  /** 이 크기의 빈 공간에 들어가는 조합을 찾는다. */
  fits?: Size | undefined
}

export interface FurnitureHit {
  entry: LibraryEntry
  /** 조건을 모두 만족하는 조합 하나(들어가는 가구면 가장 큰 것) */
  variant?: { selection: LibrarySelection; size: Size; rotated?: boolean } | undefined
}

export interface SearchOutcome {
  hits: FurnitureHit[]
  /** 조합이 너무 많아 끝까지 보지 못한 가구의 수 */
  incomplete: number
}

/** 등록할 가구. id는 구현하는 쪽이 정한다(같은 요청이면 같은 id). */
export interface NewFurniture {
  name: string
  category: FurnitureCategory
  sizing?: LibraryItem['sizing'] | undefined
  change: Omit<ItemChange, 'name' | 'category' | 'sizing'>
}

/** 사진 파일. 연결 프로그램이 읽어 보낸다. */
export interface PhotoFile {
  /** base64 */
  data: string
  type: string
  bytes: number
}

/** 바꾸는 쪽이 받는 것. 덮어쓰기를 허용한 필드는 사용자가 시킨 것이라 사용자 값이 된다(장면과 같다). */
export interface FurnitureStep {
  change: ItemChange
  /** 사용자 값이어도 덮어쓸 필드(트래킹 필드 이름, 치수는 size.width 등) */
  allow: string[]
}

/**
 * 라이브러리 쪽. HomeConnection이 함께 구현한다. 바꾸는 메서드는 집의 편집과 같은 규칙(요청 한 번만 적용, 저장 확인)을 지킨다.
 * 라이브러리 변경은 집의 실행 취소에 들지 않는다. 구현하는 쪽이 바뀐 내용을 남겨 사용자가 가구별로 되돌릴 수 있게 한다.
 */
export interface LibraryConnection {
  searchFurniture(query: FurnitureQuery): Promise<SearchOutcome>
  /** 없으면 null. 손상됐으면 ConnectionError(FURNITURE_UNREADABLE) */
  readFurniture(id: string): Promise<LibraryEntry | null>
  /**
   * 놓을 사본. pick은 지금 저장된 가구에서 고를 조합을 정한다(옵션 이름을 id로 바꾸는 일).
   * 고를 수 없는 조합이나 빠진 치수면 ConnectionError(FURNITURE_INVALID, 안내, 이유)를 던진다.
   */
  furnitureVersion(id: string, pick: (item: LibraryItem) => LibrarySelection): Promise<FurnitureVersion>
  /** 벽걸이 가구를 놓을 바닥에서의 높이. 바닥에 놓는 가구는 0이다. */
  mountElevation(version: FurnitureVersion, ceiling: number): number
  registerFurniture(request: Request, furniture: NewFurniture, reply: (saved: LibrarySaved) => ToolReply): Promise<Outcome>
  /** step은 지금 저장된 가구를 받아 고칠 것을 정한다. 저장하다 다른 곳의 변경과 부딪히면 새로 읽어 다시 부른다. */
  updateFurniture(request: Request, id: string, step: (item: LibraryItem) => FurnitureStep, reply: (saved: LibrarySaved) => ToolReply): Promise<Outcome>
  /** 사진을 이미지로 바꿔(위치정보 등을 지운다) 가구에 더한다. primary면 대표 사진으로 정한다(사용자 값이면 건너뛴다). */
  addFurniturePhoto(request: Request, id: string, photo: PhotoFile, primary: boolean, reply: (saved: LibrarySaved) => ToolReply): Promise<Outcome>
  /** 이미지를 만든다. 만들 수 없으면 ConnectionError(IMAGE_UNAVAILABLE, 안내, 이유) */
  renderImage(request: ImageRequest): Promise<{ data: string; mimeType: 'image/png'; width: number; height: number }>
}

export type ImageRequest =
  | { view: 'plan'; scene: Scene; levelId: string; roomId?: string | undefined; names: boolean; dimensions: boolean; maxSide: number }
  | { view: 'elevation'; scene: Scene; roomId: string; wallId: string; at?: { x: number; y: number } | undefined; names: boolean; dimensions: boolean; maxSide: number }
  | { view: '3d'; scene: Scene; levelId: string; viewpoint: Viewpoint | null; width: number; height: number }

// ---- 입력 ----

export const UNITS = ['mm', 'cm'] as const
export type Unit = (typeof UNITS)[number]
export const LIBRARY_INPUT = { text: 100, note: 2000, link: 2000, options: 20, values: 30, rules: 50, conditions: 10, variants: 50, references: 20 } as const

const plain = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, '줄 바꿈이나 제어 문자는 쓸 수 없습니다')
const label = plain(LIBRARY_INPUT.text)
/** unit으로 적은 길이. cm이면 소수 첫째 자리까지 된다. */
const amount = z.number().positive().max(1_000_000)
const signedAmount = z.number().min(-1_000_000).max(1_000_000)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, '색은 #RRGGBB로 적습니다').describe('#RRGGBB')
const axis = z.enum(AXES)
const valueRef = z.union([z.number(), label]).describe('선택 옵션이면 값의 이름, 치수 옵션이면 길이(unit), 모듈이면 개수')

const optionInput = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('dimension'), name: label, axis, values: z.array(amount).min(1).max(LIBRARY_INPUT.values) })
    .describe('값 목록으로 고르는 치수(예: 너비 1200, 1400, 1600)'),
  z.strictObject({ type: z.literal('range'), name: label, axis, min: amount, max: amount, step: amount })
    .describe('범위로 고르는 치수. sizing이 stretch일 때만'),
  z.strictObject({ type: z.literal('choice'), name: label, values: z.array(z.strictObject({ name: label, color: color.optional() })).min(1).max(LIBRARY_INPUT.values) })
    .describe('색상, 재질처럼 이름으로 고르는 값'),
  z.strictObject({ type: z.literal('module'), name: label, module_width: amount, counts: z.array(z.int().min(1).max(20)).min(1).max(LIBRARY_INPUT.values) })
    .describe('모듈 개수. 너비는 개수 × module_width. sizing이 module일 때만'),
])
const conditionInput = z.strictObject({ option: label.describe('옵션 이름'), values: z.array(valueRef).min(1).max(LIBRARY_INPUT.values) })
const ruleInput = z.strictObject({
  when: z.array(conditionInput).min(1).max(LIBRARY_INPUT.conditions).describe('모두 맞을 때'),
  set: z.strictObject({ axis, value: amount }).optional().describe('그 치수를 value로 정한다'),
  add: z.strictObject({ axis, value: signedAmount }).optional().describe('그 치수에 value를 더한다'),
  exclude: z.literal(true).optional().describe('이 조합은 팔지 않는다'),
}).refine((r) => [r.set, r.add, r.exclude].filter((x) => x !== undefined).length === 1, 'set, add, exclude 가운데 하나만 적습니다')
const choose = z.record(label, valueRef).describe('{옵션 이름: 값}. 적지 않은 옵션은 기본값(첫 값, 범위의 최소)')
const variantInput = z.strictObject({ name: label.optional(), choose })
const referenceInput = z.strictObject({ name: label, value: amount })
const sizeInput = z.strictObject({ width: amount.optional(), depth: amount.optional(), height: amount.optional() })
  .describe('width는 앞에서 본 폭, depth는 앞뒤 깊이, height는 높이(unit). 모르는 치수는 적지 않는다')

/** 등록과 수정이 함께 받는 필드 */
export const furnitureFields = {
  category: z.enum(furnitureCategories).describe('종류'),
  sizing: z.enum(SIZINGS).describe('fixed는 정해진 치수·변형, stretch는 범위로 늘이는 가구, module은 모듈을 이어 붙이는 가구'),
  shape: z.enum(SHAPES).describe('3D 기본 모양. 안 적으면 종류의 기본 모양'),
  size: sizeInput,
  estimated: z.array(axis).max(3).describe('치수 표기 없이 사진만 보고 짐작한 치수'),
  options: z.array(optionInput).max(LIBRARY_INPUT.options).describe('옵션 전체. 이름이 같은 옵션과 값은 그대로 이어진다'),
  rules: z.array(ruleInput).max(LIBRARY_INPUT.rules).describe('옵션에 따라 치수가 바뀌는 규칙 전체'),
  variants: z.array(variantInput).max(LIBRARY_INPUT.variants).describe('자주 쓰는 조합에 이름을 붙여 둔 것 전체'),
  references: z.array(referenceInput).max(LIBRARY_INPUT.references).describe('계산에 쓰지 않는 참고 치수(내부 칸, 상판 두께 등)'),
  parts: z.array(z.unknown()).min(1).max(40).describe('부품. 각 면은 {ratio, mm}(전체 치수 × ratio + mm, mm에도 unit 적용). 형식은 get_furniture의 parts와 같다'),
  color: color.describe('대표 색'),
  link: z.string().max(LIBRARY_INPUT.link).describe('상품 페이지 주소(http, https)'),
  note: z.string().max(LIBRARY_INPUT.note).describe('비고'),
  mount: z.enum(['floor', 'wall']).describe('floor는 바닥에 놓는 가구, wall은 벽에 거는 가구'),
  rug: z.boolean().describe('깔개'),
}
export type FurnitureFields = { [K in keyof typeof furnitureFields]?: z.infer<(typeof furnitureFields)[K]> }

export const unitInput = z.enum(UNITS).describe('이 요청의 모든 길이(size, 옵션, 규칙, 참고 치수, 부품의 mm)의 단위. 상품 정보에 적힌 단위 그대로 고른다')

/** 고칠 때만: null로 비울 수 있는 필드 */
export const clearable = ['shape', 'parts', 'color', 'link', 'note'] as const

/** 허용 목록에 쓸 수 있는 이름. 출처를 남기는 필드와 치수 */
export const OVERWRITABLE = [
  'name', 'category', 'sizing', 'shape', 'options', 'rules', 'variants', 'references', 'parts', 'color', 'primaryPhoto', 'link', 'note', 'mount', 'rug',
  'size.width', 'size.depth', 'size.height',
] as const

// ---- 변환 ----

export class InputError extends Error {
  readonly path: string
  constructor(path: string, message: string) {
    super(message)
    this.path = path
  }
}

/** unit으로 적은 길이를 mm 정수로. 1mm보다 작은 자리가 있으면 거절한다(조용히 반올림하지 않는다). */
export function toMm(value: number, unit: Unit, path: string, { signed = false } = {}): number {
  const mm = unit === 'cm' ? value * 10 : value
  const rounded = Math.round(mm)
  if (Math.abs(mm - rounded) > 1e-6) throw new InputError(path, unit === 'cm' ? 'cm는 소수 첫째 자리까지 적습니다(1mm보다 작은 자리는 쓸 수 없습니다)' : 'mm는 정수로 적습니다')
  if (!signed && rounded <= 0) throw new InputError(path, '0보다 커야 합니다')
  if (Math.abs(rounded) > 10_000_000) throw new InputError(path, '10km를 넘습니다')
  return rounded + 0
}

const sameText = (a: string, b: string) => a.normalize('NFC').trim().toLowerCase() === b.normalize('NFC').trim().toLowerCase()
/** 이름이 같으면 같은 옵션이나 값으로 본다. 그래야 옵션을 다시 적어도 규칙과 변형이 끊기지 않는다. */
const byName = <T extends { name: string }>(list: readonly T[], name: string) => list.find((x) => sameText(x.name, name))

function freshId(prefix: string, used: Set<string>): string {
  let n = 1
  while (used.has(`${prefix}${n}`)) n++
  const id = `${prefix}${n}`
  used.add(id)
  return id
}

function convertOptions(input: NonNullable<FurnitureFields['options']>, unit: Unit, current: readonly LibraryOption[]): LibraryOption[] {
  const used = new Set(current.map((o) => o.id))
  const names = new Set<string>()
  return input.map((o, i): LibraryOption => {
    const path = `options[${i}]`
    const key = o.name.normalize('NFC').trim().toLowerCase()
    if (names.has(key)) throw new InputError(`${path}.name`, '옵션 이름이 겹칩니다')
    names.add(key)
    const old = byName(current, o.name)
    const id = old?.id ?? freshId('o', used)
    switch (o.type) {
      case 'dimension': return { id, name: o.name, type: 'dimension', axis: o.axis, values: o.values.map((v, j) => toMm(v, unit, `${path}.values[${j}]`)) }
      case 'range': return { id, name: o.name, type: 'range', axis: o.axis, min: toMm(o.min, unit, `${path}.min`), max: toMm(o.max, unit, `${path}.max`), step: toMm(o.step, unit, `${path}.step`) }
      case 'module': return { id, name: o.name, type: 'module', width: toMm(o.module_width, unit, `${path}.module_width`), counts: o.counts }
      case 'choice': {
        const before = old?.type === 'choice' ? old.values : []
        const ids = new Set(before.map((v) => v.id))
        return {
          id, name: o.name, type: 'choice',
          values: o.values.map((v) => ({ id: byName(before, v.name)?.id ?? freshId('v', ids), name: v.name, ...(v.color !== undefined && { color: v.color.toLowerCase() }) })),
        }
      }
    }
  })
}

/** 사람이 적은 값을 옵션의 값으로. 치수는 unit, 모듈은 개수, 선택은 값의 이름이다. */
function optionValue(option: LibraryOption, value: number | string, unit: Unit, path: string): number | string {
  if (option.type === 'choice') {
    const found = typeof value === 'string' ? byName(option.values, value) : undefined
    // 저장된 이름은 사용자가 적은 글이라 이유 문장에 늘어놓지 않는다. 에이전트는 get_furniture에서 자료로 본다.
    if (!found) throw new InputError(path, '이 옵션에 없는 값입니다. get_furniture의 options에서 값의 이름을 봅니다')
    return found.id
  }
  if (typeof value !== 'number') throw new InputError(path, option.type === 'module' ? '모듈 개수를 숫자로 적습니다' : '길이를 숫자로 적습니다')
  return option.type === 'module' ? value : toMm(value, unit, path)
}

function findOption(options: readonly LibraryOption[], name: string, path: string): LibraryOption {
  const option = byName(options, name)
  if (!option) throw new InputError(path, options.length === 0 ? '이 가구에는 옵션이 없습니다' : '그런 옵션이 없습니다. get_furniture의 options에서 이름을 봅니다')
  return option
}

/** {옵션 이름: 값}을 옵션 id의 조합으로. 길이는 unit으로 적은 값이다. */
export function selectionOf(options: readonly LibraryOption[], chosen: Record<string, number | string>, unit: Unit, path: string): LibrarySelection {
  const selection: LibrarySelection = {}
  for (const [name, value] of Object.entries(chosen)) {
    const option = findOption(options, name, `${path}.${name}`)
    selection[option.id] = optionValue(option, value, unit, `${path}.${name}`)
  }
  return selection
}

function convertRules(input: NonNullable<FurnitureFields['rules']>, unit: Unit, options: readonly LibraryOption[], current: readonly LibraryRule[]): LibraryRule[] {
  const used = new Set(current.map((r) => r.id))
  return input.map((r, i): LibraryRule => {
    const path = `rules[${i}]`
    const when = r.when.map((c, j) => {
      const option = findOption(options, c.option, `${path}.when[${j}].option`)
      return { option: option.id, values: c.values.map((v, k) => optionValue(option, v, unit, `${path}.when[${j}].values[${k}]`)) }
    })
    const id = freshId('r', used)
    if (r.set) return { id, when, type: 'set', axis: r.set.axis, value: toMm(r.set.value, unit, `${path}.set.value`) }
    if (r.add) return { id, when, type: 'add', axis: r.add.axis, value: toMm(r.add.value, unit, `${path}.add.value`, { signed: true }) }
    return { id, when, type: 'exclude' }
  })
}

function convertParts(input: readonly unknown[], unit: Unit): Part[] {
  const scale = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(scale)
    if (value === null || typeof value !== 'object') return value
    const entries = Object.entries(value).map(([k, v]) => [k, k === 'mm' && typeof v === 'number' ? (unit === 'cm' ? Math.round(v * 10) : v) : scale(v)])
    return Object.fromEntries(entries)
  }
  const parsed = partsSchema.safeParse(scale(input))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new InputError(`parts${issue?.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('') ?? ''}`, '부품 형식이 맞지 않습니다. 각 부품은 {type:"box"|"cylinder", x:[{ratio,mm},{ratio,mm}], y:[…], z:[…]} 또는 {type:"repeat", axis, count, parts}입니다')
  }
  return parsed.data
}

/**
 * 에이전트가 보낸 필드를 라이브러리의 고칠 것으로 바꾼다. current는 지금 저장된 가구(새 가구면 빈 가구)다.
 * 옵션을 다시 적으면 이름이 같은 옵션과 값은 id를 이어받는다. 맞지 않는 값은 InputError를 던진다.
 */
export function changeOf(fields: FurnitureFields & { name?: string | undefined }, unit: Unit | undefined, current: Pick<LibraryItem, 'options' | 'rules' | 'variants'>, nulls: readonly string[] = []): ItemChange {
  const lengths = fields.size !== undefined || fields.options !== undefined || fields.rules !== undefined || fields.variants !== undefined
    || fields.references !== undefined || fields.parts !== undefined
  if (lengths && unit === undefined) throw new InputError('unit', '길이가 든 항목을 적으면 unit(mm 또는 cm)을 꼭 적습니다')
  const u = unit ?? 'mm'
  const change: ItemChange = {}
  if (fields.name !== undefined) change.name = fields.name
  if (fields.category !== undefined) change.category = fields.category
  if (fields.sizing !== undefined) change.sizing = fields.sizing
  if (fields.shape !== undefined) change.shape = fields.shape
  if (fields.color !== undefined) change.color = fields.color.toLowerCase()
  if (fields.link !== undefined) {
    // 저장할 때 furniture가 URL로 다시 검사한다. 여기서는 흔한 잘못만 일찍 알린다.
    if (!/^https?:\/\/[^\s/]+\S*$/i.test(fields.link)) throw new InputError('link', 'http나 https 주소만 됩니다')
    change.link = fields.link
  }
  if (fields.note !== undefined) change.note = fields.note
  if (fields.mount !== undefined) change.mount = fields.mount
  if (fields.rug !== undefined) change.rug = fields.rug
  if (fields.size !== undefined || fields.estimated !== undefined) {
    const estimated = new Set(fields.estimated ?? [])
    for (const a of estimated) if (fields.size?.[a] === undefined) throw new InputError('estimated', `${a}의 값도 size에 적습니다`)
    change.size = {}
    for (const a of AXES) {
      const value = fields.size?.[a]
      if (value !== undefined) change.size[a] = { mm: toMm(value, u, `size.${a}`), estimated: estimated.has(a) }
    }
  }
  const options = fields.options !== undefined ? convertOptions(fields.options, u, current.options) : current.options
  if (fields.options !== undefined) change.options = options
  if (fields.rules !== undefined) change.rules = convertRules(fields.rules, u, options, current.rules)
  if (fields.variants !== undefined) {
    const used = new Set(current.variants.map((v) => v.id))
    change.variants = fields.variants.map((v, i) => ({
      id: (v.name !== undefined ? current.variants.find((c) => c.name !== undefined && sameText(c.name, v.name!))?.id : undefined) ?? freshId('s', used),
      ...(v.name !== undefined && { name: v.name }), selection: selectionOf(options, v.choose, u, `variants[${i}].choose`),
    }))
  }
  if (fields.references !== undefined) change.references = fields.references.map((r, i) => ({ name: r.name, mm: toMm(r.value, u, `references[${i}].value`) }))
  if (fields.parts !== undefined) change.parts = convertParts(fields.parts, u)
  for (const field of nulls) (change as Record<string, unknown>)[field] = null
  return change
}

// ---- 결과 ----

type Data = Record<string, unknown>

/** 값을 정한 쪽. 출처 기록이 없는데 값이 있으면 사용자다(장면과 같다). */
function sourceOf(item: LibraryItem, field: string): Source | undefined {
  const record = item.provenance?.[field]
  if (record) return record.confidence === 0 && record.source === 'document' ? undefined : record.source
  const value = (item as unknown as Record<string, unknown>)[field]
  return value === undefined || (Array.isArray(value) && value.length === 0) ? undefined : 'user'
}

const valueText = (option: LibraryOption, value: number | string): number | string => {
  if (option.type === 'choice') return option.values.find((v) => v.id === value)?.name ?? String(value)
  return value
}

/** 조합을 {옵션 이름: 값}으로 */
export function chosenOf(item: Pick<LibraryItem, 'options'>, selection: LibrarySelection): Data {
  return Object.fromEntries(item.options.filter((o) => Object.hasOwn(selection, o.id)).map((o) => [cut(o.name, 40), valueText(o, selection[o.id]!)]))
}

function optionOut(option: LibraryOption): Data {
  const name = cut(option.name, 40)
  switch (option.type) {
    case 'dimension': return { name, type: 'dimension', axis: option.axis, values: option.values }
    case 'range': return { name, type: 'range', axis: option.axis, min: option.min, max: option.max, step: option.step }
    case 'module': return { name, type: 'module', module_width: option.width, counts: option.counts }
    case 'choice': return { name, type: 'choice', values: option.values.map((v) => ({ name: cut(v.name, 40), ...(v.color && { color: v.color }) })) }
  }
}

function ruleOut(item: LibraryItem, rule: LibraryRule): Data {
  const when = rule.when.map((c) => {
    const option = item.options.find((o) => o.id === c.option)
    return { option: option ? cut(option.name, 40) : c.option, values: c.values.map((v) => (option ? valueText(option, v) : v)) }
  })
  if (rule.type === 'exclude') return { when, exclude: true }
  return { when, [rule.type]: { axis: rule.axis, value: rule.value } }
}

/** 치수마다: mm, 정한 쪽, 짐작한 값인지. 에이전트가 정한 값은 사용자가 확인하기 전까지 needs_check다. */
function sizeOut(item: LibraryItem): Data {
  return Object.fromEntries(AXES.map((a) => {
    const d = item.size[a]
    if (!d) return [a, null]
    return [a, { mm: d.mm, set_by: d.source, ...(d.estimated && { estimated: true }), ...(d.source === 'ai' && { needs_check: true }) }]
  }))
}

/** 검색 결과에 넣을 만큼 */
export function furnitureBrief(entry: LibraryEntry): Data {
  const { item, missing } = entry
  return {
    id: item.id, name: cut(item.name), category: item.category, size: sizeOut(item),
    ...(missing.length > 0 && { draft: true, missing }),
    ...(entry.problems.length > 0 && { cannot_place: true }),
    ...(item.options.length > 0 && { options: item.options.map((o) => ({ name: cut(o.name, 40), type: o.type })) }),
    ...(item.mount === 'wall' && { mount: 'wall' }), ...(item.rug && { rug: true }),
  }
}

/** get_furniture의 결과. 글(이름, 비고, 링크)은 자료다. */
export function furnitureDetail(entry: LibraryEntry): Data {
  const { item } = entry
  const fields = ['name', 'category', 'sizing', 'shape', 'options', 'rules', 'variants', 'references', 'parts', 'color', 'primaryPhoto', 'link', 'note', 'mount', 'rug'] as const
  const sources: Partial<Record<Source, string[]>> = {}
  for (const f of fields) {
    const s = sourceOf(item, f)
    if (s) (sources[s] ??= []).push(f)
  }
  return {
    ...furnitureBrief(entry),
    sizing: item.sizing, ...(item.shape && { shape: item.shape }), mount: item.mount, rug: item.rug,
    ...(item.color && { color: item.color }),
    options: item.options.map(optionOut),
    rules: item.rules.map((r) => ruleOut(item, r)),
    variants: item.variants.map((v) => ({ ...(v.name !== undefined && { name: cut(v.name, 40) }), choose: chosenOf(item, v.selection) })),
    references: item.references.map((r) => ({ name: cut(r.name, 40), mm: r.mm })),
    ...(item.parts && { parts: item.parts }),
    photos: item.photos.length, ...(item.primaryPhoto !== undefined && { has_primary_photo: true }),
    ...(item.link !== undefined && { link: cut(item.link, 300) }),
    ...(item.note !== undefined && { note: cut(item.note, 500) }),
    ...(entry.unusual.length > 0 && { unusual_sizes: entry.unusual }),
    ...(entry.problems.length > 0 && { problems: entry.problems.slice(0, 5).map((p) => cut(p, 200)) }),
    sources,
  }
}

export const skippedTexts: Record<Skipped['reason'], string> = {
  USER_VALUE: '사용자가 정한 값이라 바꾸지 않았습니다.',
  USER_ONLY: '사용자만 할 수 있는 일입니다.',
  LIMIT: '한도를 넘어 더하지 못했습니다.',
}

/** 등록, 수정, 사진 추가의 결과 */
export function savedReply(saved: LibrarySaved, message: string): ToolReply {
  const { entry, skipped } = saved
  const needs = [...new Set(skipped.filter((s) => s.reason === 'USER_VALUE').map((s) => s.field))]
  const next = [
    ...(entry.missing.length > 0 ? ['빠진 치수가 있어 초안으로 남았습니다. 놓으려면 update_furniture로 치수를 채웁니다. 모르면 사용자에게 묻습니다.'] : []),
    ...(entry.unusual.length > 0 ? ['unusual_sizes의 치수는 종류에 비해 지나치게 작거나 큽니다. 단위를 잘못 적었을 수 있으니 사용자에게 확인합니다.'] : []),
    ...(needs.length > 0 ? ['skipped의 필드는 사용자가 정한 값입니다. 사용자가 이번에 직접 바꾸라고 시킨 것이면 그 필드를 allow_overwrite에 적어 다시 보냅니다. 아니면 사용자에게 묻습니다.'] : []),
    '에이전트가 정한 치수는 앱에서 "확인 필요"로 보입니다. 사용자가 확인하면 사용자 값이 됩니다.',
  ]
  return {
    isError: false,
    body: {
      message: `${message}${skipped.length > 0 ? ` 건너뛴 것이 ${skipped.length}개 있습니다.` : ''}`,
      furniture: furnitureDetail(entry),
      ...(skipped.length > 0 && { skipped: skipped.map((s) => ({ field: s.field, reason: s.reason, explanation: skippedTexts[s.reason] })) }),
      ...(needs.length > 0 && { needs: { allow_overwrite: needs } }),
      next,
    },
  }
}
