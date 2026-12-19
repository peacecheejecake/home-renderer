import { furnitureCategories, partsSchema, type FurnitureCategory } from '@home-renderer/scene-core'
import { z } from 'zod'

/**
 * 라이브러리의 가구. 사용자가 고쳐 쓰는 원본이며 장면에는 들어가지 않는다.
 * 놓을 때 makeVersion으로 고른 조합의 바뀌지 않는 사본(scene-core의 FurnitureVersion)을 만들어 장면에 넣는다.
 * 그래서 이것을 고쳐도 놓인 가구는 바뀌지 않는다.
 *
 * 길이는 모두 mm 정수다. 입력 단위 변환은 units.ts가 맡는다.
 */

/** 라이브러리 항목에 들어가는 개수와 글자 수의 한도. 저장소 하나가 커지지 않게 한다. */
export const LIBRARY_LIMITS = {
  /** 이름, 옵션 이름과 값 이름, 참고 치수 이름. 사본의 글자 한도(FURNITURE_LIMITS.text)와 같다. */
  text: 100,
  note: 2000,
  link: 2000,
  photos: 20,
  /** 사본에 넣을 수 있는 옵션 수(FURNITURE_LIMITS.options)와 같다. */
  options: 20,
  /** 옵션 하나의 값 수 */
  values: 30,
  rules: 50,
  /** 규칙 하나의 조건 수 */
  conditions: 10,
  variants: 50,
  references: 20,
} as const

/** 길이의 상한(10km). scene-core의 장면 길이 상한과 같다. */
export const MAX_LENGTH = 10_000_000

const id = z.string().min(1).max(200).refine((s) => s !== '__proto__', '쓸 수 없는 id입니다')
const text = z.string().max(LIBRARY_LIMITS.text)
const label = text.refine((s) => s.trim().length > 0, '비어 있습니다')
const length = z.int().positive().max(MAX_LENGTH)
const color = z.string().regex(/^#[0-9a-f]{6}$/i)
const source = z.enum(['user', 'document', 'ai'])

export const axes = ['width', 'depth', 'height'] as const
export type Axis = (typeof axes)[number]
export const axisNames: Record<Axis, string> = { width: '너비', depth: '깊이', height: '높이' }

/** 가구 종류의 이름. 화면과 Claude에게 보내는 글(부품 제안)이 함께 쓴다 */
export const categoryNames: Record<FurnitureCategory, string> = {
  sofa: '소파', chair: '의자', table: '테이블·식탁', desk: '책상', bed: '침대', bookshelf: '책장', drawers: '서랍장',
  cabinet: '수납장', appliance: '가전', rug: '깔개', other: '기타',
}

/**
 * 치수 하나. 출처가 'ai'인 값은 사용자가 확인하기 전까지 '확인 필요'다.
 * estimated는 치수 표기 없이 사진만 보고 짐작한 값이다(FN-4의 '추정'). 출처와 따로 남는다.
 */
export const dimensionSchema = z.strictObject({
  mm: length,
  source,
  estimated: z.boolean(),
})

/**
 * 치수 방식(요구사항 4.5).
 * - fixed: 등록한 치수와 값 목록 옵션의 값만 된다. 범위 옵션과 모듈 옵션을 쓸 수 없다.
 * - stretch: 범위와 간격으로 정한 치수 옵션을 쓸 수 있다. 부품은 각 면의 비율과 mm로 늘어난다.
 * - module: 모듈 옵션 하나가 너비를 정한다(개수 × 모듈 너비). 너비 치수 옵션은 쓸 수 없다.
 */
export const sizingModes = ['fixed', 'stretch', 'module'] as const
export type SizingMode = (typeof sizingModes)[number]

const optionBase = { id, name: label }

/** 값 목록으로 고르는 치수. 모든 방식에서 쓸 수 있다. */
const dimensionListOption = z.strictObject({
  ...optionBase,
  type: z.literal('dimension'),
  axis: z.enum(axes),
  values: z.array(length).min(1).max(LIBRARY_LIMITS.values)
    .refine((v) => new Set(v).size === v.length, '값이 겹칩니다'),
})

/** 범위와 간격으로 고르는 치수. 늘이기 방식에서만 쓴다. 규칙의 조건에는 쓸 수 없다. */
const dimensionRangeOption = z.strictObject({
  ...optionBase,
  type: z.literal('range'),
  axis: z.enum(axes),
  min: length,
  max: length,
  step: length,
}).refine((o) => o.min <= o.max, '최소가 최대보다 큽니다')

/** 색상, 재질처럼 이름으로 고르는 값 */
const choiceOption = z.strictObject({
  ...optionBase,
  type: z.literal('choice'),
  values: z.array(z.strictObject({ id, name: label, color: color.optional() })).min(1).max(LIBRARY_LIMITS.values)
    .refine((v) => new Set(v.map((x) => x.id)).size === v.length, '값의 id가 겹칩니다'),
})

/** 모듈 개수. 너비는 개수 × width다. 모듈 방식에서만 쓴다. */
const moduleOption = z.strictObject({
  ...optionBase,
  type: z.literal('module'),
  width: length,
  counts: z.array(z.int().min(1).max(20)).min(1).max(LIBRARY_LIMITS.values)
    .refine((v) => new Set(v).size === v.length, '값이 겹칩니다'),
})

export const optionSchema = z.union([dimensionListOption, dimensionRangeOption, choiceOption, moduleOption])

/** 옵션의 값. 치수와 범위는 mm, 모듈은 개수, 선택은 값의 id다. */
const optionValue = z.union([z.int(), id])

/** 조건 하나: option이 values 중 하나일 때. 같은 규칙의 조건은 모두 맞아야 한다. */
export const conditionSchema = z.strictObject({
  option: id,
  values: z.array(optionValue).min(1).max(LIBRARY_LIMITS.values),
})

const when = z.array(conditionSchema).min(1).max(LIBRARY_LIMITS.conditions)

/**
 * 규칙. 식 입력은 두지 않는다(계획 2.3).
 * - set: 조건이면 그 치수를 value로 정한다. 옵션이 고른 값보다 앞선다.
 * - add: 조건이면 그 치수에 value를 더한다. set 다음에 더한다.
 * - exclude: 이 조합은 팔지 않는다.
 */
export const ruleSchema = z.union([
  z.strictObject({ id, when, type: z.literal('set'), axis: z.enum(axes), value: length }),
  z.strictObject({ id, when, type: z.literal('add'), axis: z.enum(axes), value: z.int().min(-MAX_LENGTH).max(MAX_LENGTH) }),
  z.strictObject({ id, when, type: z.literal('exclude') }),
])

/** 고른 옵션 값. 옵션 id별이다. 없는 옵션은 기본값(목록의 첫 값, 범위의 최소)으로 본다. */
export const selectionSchema = z.record(id, optionValue)

/** 저장한 변형. 자주 쓰는 조합에 이름을 붙여 둔다. */
export const savedVariantSchema = z.strictObject({ id, name: text.optional(), selection: selectionSchema })

/** 참고 치수(내부 칸, 상판 두께 등). 계산에 쓰지 않는다. 전체 치수로 오인하지 않게 따로 둔다. */
export const referenceSchema = z.strictObject({ name: label, mm: length })

export const photoSchema = z.strictObject({ imageId: id, width: z.int().positive(), height: z.int().positive() })

const link = z.string().max(LIBRARY_LIMITS.link).refine((s) => {
  try {
    const url = new URL(s)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}, 'http나 https 주소만 됩니다')

/** 기본 모양의 이름. 없으면 종류(category)의 기본 모양을 쓴다(shapes.ts). */
export const shapeKinds = [
  'table', 'chair', 'sofa', 'modular-sofa', 'bed', 'bookshelf', 'drawers', 'cabinet', 'appliance', 'rug', 'box',
] as const
export type ShapeKind = (typeof shapeKinds)[number]

/** 출처를 남기는 필드. 치수는 각 치수가 출처를 가진다. */
export const trackedFields = [
  'name', 'category', 'sizing', 'shape', 'options', 'rules', 'variants', 'references', 'parts', 'color', 'primaryPhoto',
  'link', 'note', 'mount', 'rug',
] as const
export type TrackedField = (typeof trackedFields)[number]

/** 치수의 출처 기록 자리. 값이 있는 치수는 치수의 source가 출처이고, 여기에는 사용자가 일부러 비운 치수만 남는다. */
export const dimensionKeys = ['size.width', 'size.depth', 'size.height'] as const
export type DimensionKey = (typeof dimensionKeys)[number]

/**
 * 필드별 출처. 장면과 같은 규칙이다: 값이 있는데 기록이 없으면 사용자가 정한 값이고,
 * 'user'는 사용자가 일부러 비운 필드에만 남긴다.
 */
const provenance = z.partialRecord(z.enum([...trackedFields, ...dimensionKeys]), z.strictObject({
  source,
  confidence: z.number().min(0).max(1).optional(),
})).refine((p) => Object.keys(p).length > 0, '빈 출처 기록은 저장하지 않습니다')

export const furnitureItemSchema = z.strictObject({
  id,
  /** 이것만 있어도 초안으로 저장할 수 있다. */
  name: label,
  category: z.enum(furnitureCategories),
  sizing: z.enum(sizingModes),
  shape: z.enum(shapeKinds).optional(),
  /** 기본 치수. 빠진 치수가 있으면 초안이며, 옵션이나 규칙이 채우지 않는 한 놓을 수 없다. */
  size: z.strictObject({
    width: dimensionSchema.optional(),
    depth: dimensionSchema.optional(),
    height: dimensionSchema.optional(),
  }),
  options: z.array(optionSchema).max(LIBRARY_LIMITS.options)
    .refine((o) => new Set(o.map((x) => x.id)).size === o.length, '옵션 id가 겹칩니다')
    .refine((o) => new Set(o.map((x) => x.name.trim())).size === o.length, '옵션 이름이 겹칩니다'),
  rules: z.array(ruleSchema).max(LIBRARY_LIMITS.rules)
    .refine((r) => new Set(r.map((x) => x.id)).size === r.length, '규칙 id가 겹칩니다'),
  variants: z.array(savedVariantSchema).max(LIBRARY_LIMITS.variants)
    .refine((v) => new Set(v.map((x) => x.id)).size === v.length, '변형 id가 겹칩니다'),
  references: z.array(referenceSchema).max(LIBRARY_LIMITS.references),
  /** 직접 정한 부품. 없으면 기본 모양이다. */
  parts: partsSchema.optional(),
  /** 대표 색. 선택 옵션의 값에 색이 있으면 그 색이 앞선다. */
  color: color.optional(),
  photos: z.array(photoSchema).max(LIBRARY_LIMITS.photos)
    .refine((p) => new Set(p.map((x) => x.imageId)).size === p.length, '같은 사진이 두 번 있습니다'),
  /** 대표 사진. photos 중 하나다. 사본에는 이 사진만 들어간다. */
  primaryPhoto: id.optional(),
  /** 상품 링크. 장면에 넣지 않는다. */
  link: link.optional(),
  /** 비고. 장면에 넣지 않는다. */
  note: z.string().max(LIBRARY_LIMITS.note).optional(),
  mount: z.enum(['floor', 'wall']),
  rug: z.boolean(),
  provenance: provenance.optional(),
}).refine((item) => item.primaryPhoto === undefined || item.photos.some((p) => p.imageId === item.primaryPhoto),
  { message: '대표 사진이 사진 목록에 없습니다', path: ['primaryPhoto'] })

export type Dimension = z.infer<typeof dimensionSchema>
export type FurnitureOption = z.infer<typeof optionSchema>
export type Condition = z.infer<typeof conditionSchema>
export type Rule = z.infer<typeof ruleSchema>
export type Selection = z.infer<typeof selectionSchema>
export type SavedVariant = z.infer<typeof savedVariantSchema>
export type Reference = z.infer<typeof referenceSchema>
export type LibraryPhoto = z.infer<typeof photoSchema>
export type FurnitureItem = z.infer<typeof furnitureItemSchema>
export type Source = z.infer<typeof source>
export type { FurnitureCategory }

export type FurnitureErrorCode =
  /** 형식에 맞지 않는 값 */
  | 'INVALID'
  /** 빠진 치수가 있어 놓을 수 없다. */
  | 'MISSING_DIMENSIONS'
  /** 등록되지 않은 값이나 없는 옵션을 골랐다. */
  | 'NOT_REGISTERED'
  /** 규칙이 팔지 않는다고 한 조합이다. */
  | 'EXCLUDED'
  /** 두 규칙이 같은 치수를 다르게 정한다. */
  | 'RULE_CONFLICT'
  /** 반복을 펼친 부품이 사본의 한도를 넘는다. */
  | 'TOO_MANY_PARTS'

export class FurnitureError extends Error {
  readonly code: FurnitureErrorCode
  constructor(code: FurnitureErrorCode, message: string) {
    super(message)
    this.name = 'FurnitureError'
    this.code = code
  }
}

/** zod의 첫 오류를 사람이 읽을 문장으로 */
function describe(error: z.ZodError): string {
  const issue = error.issues[0]
  if (!issue) return '형식이 맞지 않습니다'
  return issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message
}

/** 형식을 검사하고 정규화한 사본을 돌려준다. 맞지 않으면 FurnitureError(INVALID). */
export function parseItem(input: unknown): FurnitureItem {
  const parsed = furnitureItemSchema.safeParse(input)
  if (!parsed.success) throw new FurnitureError('INVALID', describe(parsed.error))
  return parsed.data
}

export interface NewItem {
  id: string
  name: string
  category?: FurnitureCategory
  sizing?: SizingMode
}

/** 바꾼 쪽. 사용자가 아니면 사용자가 정한 값을 덮어쓰지 않는다(update.ts). */
export type UpdateOrigin = { source: 'user' } | { source: 'ai' | 'document'; confidence?: number }

/** 아무도 정하지 않은 기본값의 출처 기록. 사용자 값이 아니므로 AI가 채울 수 있다. */
export const DEFAULT_VALUE = { source: 'document', confidence: 0 } as const

/**
 * 이름만 있는 초안. 깔개 종류는 깔개로, 나머지는 바닥에 놓는 가구로 시작한다.
 * 주지 않아 기본값으로 채운 필드는 DEFAULT_VALUE로 남겨, 사용자가 정한 값으로 보지 않는다.
 * AI나 문서가 만든 항목은 준 필드에 그 출처를 남겨, 사용자가 고치기 전까지 다시 고칠 수 있게 한다.
 */
export function createItem({ id, name, category, sizing }: NewItem, origin: UpdateOrigin = { source: 'user' }): FurnitureItem {
  const record = origin.source === 'user' ? undefined
    : { source: origin.source, ...(origin.confidence !== undefined && { confidence: origin.confidence }) }
  const provenance: NonNullable<FurnitureItem['provenance']> = {
    mount: DEFAULT_VALUE, rug: DEFAULT_VALUE,
    ...(category === undefined && { category: DEFAULT_VALUE }),
    ...(sizing === undefined && { sizing: DEFAULT_VALUE }),
    ...(record && { name: record }),
    ...(record && category !== undefined && { category: record }),
    ...(record && sizing !== undefined && { sizing: record }),
  }
  return parseItem({
    id, name: name.trim(), category: category ?? 'other', sizing: sizing ?? 'fixed',
    size: {}, options: [], rules: [], variants: [], references: [], photos: [],
    mount: 'floor', rug: category === 'rug', provenance,
  })
}
