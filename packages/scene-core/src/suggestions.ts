import { z } from 'zod'
import { applyChanges, fieldGroup, isUserOwned, readField, type Change } from './changes.ts'
import { SceneError, addEntity, updateEntity, type EditOrigin, type EntityPatch, type NewEntity } from './commands.ts'
import { createId } from './ids.ts'
import { entitySchemas, findEntity, kinds, type EntityOf, type Kind, type Scene } from './schema.ts'
import { sameEntity } from './diff.ts'

/**
 * AI·문서 인식이 낸 장면 제안(계획 M4 2.5). 장면, 커밋, 실행 취소, 실시간 문서에 들어가지 않는 순수 데이터다.
 * 작업 결과로 서버나 브라우저에 JSON으로 두었다가, 사용자가 고른 항목만 applySceneSuggestions로 편집 명령의 변경으로 만든다.
 *
 * 사용자 값 보호는 편집 명령(EditOrigin, allow.overwrite)이 맡는다. 여기서는 고른 사용자 값 필드만 allow.overwrite에 넣는다.
 */

const id = z.string().min(1).max(200).refine((s) => s !== '__proto__', '쓸 수 없는 id입니다')
/** 새 요소를 제안 안에서 가리키는 이름. 실제 id는 적용할 때 제안 묶음의 id와 합쳐 정한다(suggestedId). */
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)

/** 제안의 근거. 화면에 보이기만 한다. */
export const suggestionEvidenceSchema = z.strictObject({
  imageId: id.optional(),
  /** 이미지 픽셀 좌표의 영역(다각형) */
  region: z.array(z.strictObject({ x: z.number(), y: z.number() })).min(1).max(256).optional(),
  /** 읽은 글자 */
  text: z.string().max(1000).optional(),
})

const madeBy = {
  source: z.enum(['ai', 'document']),
  confidence: z.number().min(0).max(1).optional(),
  evidence: suggestionEvidenceSchema.optional(),
}

/** 제안을 만든 때의 값. value가 없으면 비어 있던 필드다. */
const beforeSchema = z.strictObject({ value: z.unknown().optional(), userValue: z.boolean() })

/** 새로 만들 수 있는 종류. 가구 배치와 사본은 라이브러리를 거쳐 놓는다. */
export const SUGGESTED_KINDS = ['levels', 'walls', 'openings', 'dividers', 'rooms', 'fixtures'] as const
export type SuggestedKind = (typeof SUGGESTED_KINDS)[number]

/** 새 요소가 같은 제안의 다른 새 요소를 가리키는 자리와 그 종류 */
const REF_KINDS = { levelId: 'levels', wallId: 'walls', roomId: 'rooms' } as const satisfies Record<string, Kind>
type RefField = keyof typeof REF_KINDS

const updateItemSchema = z.strictObject({
  type: z.literal('update'),
  /** 제안 묶음 안에서 항목을 고를 때 쓰는 이름 */
  id,
  kind: z.enum(kinds as [Kind, ...Kind[]]),
  target: id,
  field: z.string().min(1),
  value: z.unknown().refine((v) => v !== undefined, '제안 값이 없습니다'),
  before: beforeSchema,
  /**
   * 지금 값이 기록상 사용자 값이어도 실제로는 어림값임을 만든 쪽이 확인했다(예: 축척을 맞추기 전 배경의 어림 축척).
   * '직접 정한 값'으로 보이지 않고 기본으로 고른 상태가 된다. 적용하면 사용자 값 필드라 allow.overwrite로 쓴다.
   * 기본 선택으로 사용자 기록 값을 덮을 수 있으므로 ASSUMED_FIELDS의 필드에만 붙일 수 있다.
   */
  assumed: z.literal(true).optional(),
  ...madeBy,
})

const addItemSchema = z.strictObject({
  type: z.literal('add'),
  id,
  kind: z.enum(SUGGESTED_KINDS),
  key,
  /** id와 출처 기록을 뺀 요소. refs의 자리는 비워 두거나 아무 값이나 두면 적용할 때 채운다. */
  entity: z.record(z.string(), z.unknown()),
  /** levelId, wallId(문·창의 position.wallId), roomId를 같은 제안의 새 요소(key)로 채운다. */
  refs: z.partialRecord(z.enum(Object.keys(REF_KINDS) as [RefField, ...RefField[]]), key).optional(),
  ...madeBy,
})

export const sceneSuggestionSchema = z.discriminatedUnion('type', [updateItemSchema, addItemSchema])

/** assumed를 붙일 수 있는 필드. 축척을 맞추기 전 배경의 어림 축척(levels.underlay) 하나다. */
export const ASSUMED_FIELDS: readonly { kind: Kind; field: string }[] = [{ kind: 'levels', field: 'underlay' }]

export const SUGGESTION_LIMITS = { items: 5000 } as const

export const sceneSuggestionsSchema = z.strictObject({
  id,
  items: z.array(sceneSuggestionSchema).max(SUGGESTION_LIMITS.items),
})

export type SuggestionEvidence = z.infer<typeof suggestionEvidenceSchema>
export type SceneSuggestion = z.infer<typeof sceneSuggestionSchema>
export type UpdateSuggestion = z.infer<typeof updateItemSchema>
export type AddSuggestion = z.infer<typeof addItemSchema>
export type SceneSuggestions = z.infer<typeof sceneSuggestionsSchema>

type Made = Pick<UpdateSuggestion, 'source' | 'confidence' | 'evidence'>
/** createSceneSuggestions에 주는 항목. before는 장면에서 읽어 채운다. id를 주지 않으면 순서로 정한다. */
export type SuggestionDraft =
  | (Made & { type: 'update'; id?: string; kind: Kind; target: string; field: string; value: unknown; assumed?: true })
  | (Made & {
      type: 'add'; id?: string; kind: SuggestedKind; key: string; entity: Record<string, unknown>
      refs?: Partial<Record<RefField, string>>
    })

/**
 * 제안 항목의 상태
 * - ready: 고를 수 있다.
 * - same: 이미 같은 값이다. 보이지 않는다.
 * - changed: 제안을 만든 뒤 값이나 '직접 정한 값' 여부가 바뀌었다('그사이 바뀜'). rebaseSceneSuggestions 뒤에 다시 고른다.
 * - gone: 대상이나 새 요소가 가리키는 요소가 지워졌다('대상 없음').
 * - applied: 새 요소가 이미 만들어졌다.
 */
export type SuggestionStatus = 'ready' | 'same' | 'changed' | 'gone' | 'applied'

export interface ReviewedSuggestion {
  item: SceneSuggestion
  status: SuggestionStatus
  /** 지금 값. 새 요소와 대상 없음에는 없다. */
  current?: unknown
  /** 사용자가 정한 값이라 '직접 정한 값'으로 보인다. 고르면 사용자 값으로 남는다. */
  userValue: boolean
  /** 처음에 고른 상태로 보일지. 고를 수 있고 사용자 값이 아닌 항목이다. */
  selected: boolean
}

export interface SuggestionSkip {
  /** 제안 항목의 id */
  item: string
  /**
   * - CHANGED, GONE, SAME, APPLIED: 적용하는 때의 상태(SuggestionStatus 참고)
   * - NEEDS: 가리키는 새 요소를 고르지 않았거나 만들지 못했다.
   * - PROTECTED: 편집 명령이 사용자 값을 지키느라 건너뛰었다.
   * - INVALID: 편집 명령이 거절했다(message).
   */
  reason: 'CHANGED' | 'GONE' | 'SAME' | 'APPLIED' | 'NEEDS' | 'PROTECTED' | 'INVALID'
  message?: string
}

export interface SuggestionResult {
  /** 고른 항목의 변경. 한 묶음으로 보내고 한 번에 되돌린다. */
  changes: Change[]
  /** changes를 적용한 장면 */
  scene: Scene
  /** 적용한 항목의 id */
  applied: string[]
  skipped: SuggestionSkip[]
  /** 새로 만든 요소의 key와 id */
  created: Record<string, string>
}

/** 새 요소의 id. 같은 제안을 다시 적용해도 같은 id라 두 번 생기지 않는다. */
export const suggestedId = (suggestions: Pick<SceneSuggestions, 'id'>, key: string) => `${suggestions.id}.${key}`

/**
 * 제안의 '지금 값'. 장면의 한 필드와 그 출처(사용자 값인지)를 함께 읽는다. 대상이 없으면 undefined다.
 * '그사이 바뀜'과 '이미 같은 값'은 diffScenes와 같은 비교(sameEntity: 필드 순서와 undefined 필드를 보지 않는다)로 정한다.
 */
export function readSuggestedField(
  scene: Scene, kind: Kind, target: string, field: string,
): { value?: unknown; userValue: boolean } | undefined {
  const entity = findEntity(scene, kind, target)
  if (!entity) return undefined
  const value = readField(entity, field)
  return { ...(value !== undefined && { value }), userValue: isUserOwned(entity, field) }
}

const isStale = (now: { value?: unknown; userValue: boolean }, before: UpdateSuggestion['before']) =>
  now.userValue !== before.userValue || !sameEntity(now.value, before.value)

/** 바꿀 수 있는 필드인지. updateEntity가 받는 필드이고, 다른 필드와 묶여 함께 바뀌어야 하는 필드는 뺀다. */
function checkField(kind: Kind, field: string, value: unknown) {
  const shape = entitySchemas[kind].shape as Record<string, z.ZodType>
  const fixed = ['id', 'provenance', ...(kind === 'walls' || kind === 'dividers' ? ['start', 'end'] : [])]
  if (kind === 'furnitureVersions' || fixed.includes(field) || !Object.hasOwn(shape, field) || fieldGroup(kind, field).length > 1) {
    throw new SceneError('INVALID', `${kind}.${field}: 제안할 수 없는 필드입니다`)
  }
  const parsed = shape[field]!.safeParse(value)
  if (!parsed.success || value === undefined) throw new SceneError('INVALID', `${kind}.${field}: 제안 값이 형식에 맞지 않습니다`)
}

/** 새 요소의 형식을 검사한다. refs의 자리는 아무 id로 채워 본다. 가리키는 요소가 있는지는 적용할 때 본다. */
function checkNew(item: AddSuggestion) {
  if (Object.hasOwn(item.entity, 'id') || Object.hasOwn(item.entity, 'provenance')) {
    throw new SceneError('INVALID', `${item.kind}: 새 요소 제안에는 id와 출처 기록을 넣지 않습니다`)
  }
  const parsed = entitySchemas[item.kind].safeParse(withRefs(item, { id: 'new' }, () => 'ref'))
  if (!parsed.success) throw new SceneError('INVALID', `${item.kind}: ${parsed.error.message}`)
}

/** refs의 자리를 채운 요소. resolve가 undefined를 돌려주면 그 자리를 채우지 않는다. */
function withRefs(item: AddSuggestion, extra: object, resolve: (key: string) => string | undefined): Record<string, unknown> {
  const entity: Record<string, unknown> = { ...copy(item.entity), ...extra }
  for (const [field, ref] of Object.entries(item.refs ?? {}) as [RefField, string][]) {
    const value = resolve(ref)
    if (value === undefined) continue
    if (field === 'wallId') entity.position = { ...(entity.position as object | undefined), wallId: value }
    else entity[field] = value
  }
  return entity
}

/** 새 요소가 가리키는 기존 요소(refs가 아닌 자리)가 모두 있는지 */
function referencesExist(scene: Scene, item: AddSuggestion): boolean {
  const entity = item.entity as { levelId?: unknown; roomId?: unknown; position?: { wallId?: unknown } }
  const exists = (kind: Kind, value: unknown, ref: RefField) =>
    item.refs?.[ref] !== undefined || typeof value !== 'string' || findEntity(scene, kind, value) !== undefined
  return exists('levels', entity.levelId, 'levelId')
    && exists('rooms', entity.roomId, 'roomId')
    && (item.kind !== 'openings' || exists('walls', entity.position?.wallId, 'wallId'))
}

/** 제안은 JSON 데이터다. 호출한 쪽이 나중에 바꿔도 영향이 없게 사본을 쓴다. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const existsAnywhere = (scene: Scene, entityId: string) => kinds.some((k) => findEntity(scene, k, entityId) !== undefined)

/**
 * 제안 묶음을 만든다. 바꾸는 필드의 지금 값과 '직접 정한 값' 여부를 before로 적어 둔다.
 * 형식이 맞지 않는 항목이 있으면 SceneError(INVALID)를 던진다. 대상이 없는 항목은 '대상 없음'으로 남는다.
 */
export function createSceneSuggestions(
  scene: Scene, input: { id?: string; items: readonly SuggestionDraft[] },
): SceneSuggestions {
  const items = input.items.map((draft, index): SceneSuggestion => {
    const itemId = draft.id ?? String(index)
    if (draft.type === 'add') return { ...draft, id: itemId }
    const now = readSuggestedField(scene, draft.kind, draft.target, draft.field)
    return { ...draft, id: itemId, before: now ?? { userValue: false } } as SceneSuggestion
  })
  return parseSceneSuggestions({ id: input.id ?? createId(), items })
}

/**
 * 저장소나 네트워크에서 받은 제안 묶음을 검사한다. 맞지 않으면 SceneError(INVALID).
 * 항목 id와 새 요소의 key는 겹치지 않고, 한 필드에는 제안이 하나이며, refs는 같은 묶음의 맞는 종류를 가리켜야 한다.
 */
export function parseSceneSuggestions(input: unknown): SceneSuggestions {
  const parsed = sceneSuggestionsSchema.safeParse(input)
  if (!parsed.success) throw new SceneError('INVALID', `제안: ${parsed.error.message}`)
  const suggestions = parsed.data
  const ids = new Set<string>()
  const fields = new Set<string>()
  const added = new Map<string, Kind>()
  for (const item of suggestions.items) {
    if (ids.has(item.id)) throw new SceneError('INVALID', `제안 항목 ${item.id}가 겹칩니다`)
    ids.add(item.id)
    if (item.type === 'update') {
      checkField(item.kind, item.field, item.value)
      if (item.assumed && !ASSUMED_FIELDS.some((f) => f.kind === item.kind && f.field === item.field)) {
        throw new SceneError('INVALID', `${item.kind}.${item.field}: 어림값(assumed)으로 표시할 수 없는 필드입니다`)
      }
      const name = JSON.stringify([item.kind, item.target, item.field])
      if (fields.has(name)) throw new SceneError('INVALID', `${item.kind}.${item.target}.${item.field}에 제안이 둘 이상입니다`)
      fields.add(name)
    } else {
      checkNew(item)
      if (added.has(item.key)) throw new SceneError('INVALID', `새 요소 ${item.key}가 겹칩니다`)
      added.set(item.key, item.kind)
    }
  }
  for (const item of suggestions.items) {
    if (item.type !== 'add') continue
    for (const [field, ref] of Object.entries(item.refs ?? {}) as [RefField, string][]) {
      if (field === 'wallId' && item.kind !== 'openings') throw new SceneError('INVALID', `${item.key}: wallId는 문·창만 가리킵니다`)
      if (!Object.hasOwn(entitySchemas[item.kind].shape, field) && field !== 'wallId') {
        throw new SceneError('INVALID', `${item.key}: ${item.kind}에는 ${field}가 없습니다`)
      }
      if (added.get(ref) !== REF_KINDS[field]) throw new SceneError('INVALID', `${item.key}: ${field}가 가리키는 ${ref}가 없습니다`)
    }
  }
  return suggestions
}

function reviewItem(scene: Scene, suggestions: SceneSuggestions, item: SceneSuggestion): ReviewedSuggestion {
  if (item.type === 'add') {
    const status: SuggestionStatus = existsAnywhere(scene, suggestedId(suggestions, item.key)) ? 'applied'
      : referencesExist(scene, item) ? 'ready' : 'gone'
    return { item, status, userValue: false, selected: status === 'ready' }
  }
  const now = readSuggestedField(scene, item.kind, item.target, item.field)
  if (!now) return { item, status: 'gone', userValue: false, selected: false }
  const status: SuggestionStatus = isStale(now, item.before) ? 'changed'
    : sameEntity(now.value, item.value) ? 'same' : 'ready'
  const userValue = now.userValue && item.assumed !== true
  return {
    item, status, ...(now.value !== undefined && { current: now.value }), userValue,
    selected: status === 'ready' && !userValue,
  }
}

/** 지금 장면에서 각 항목의 상태. 화면은 same을 보이지 않고, ready만 고를 수 있게 한다. */
export function reviewSceneSuggestions(scene: Scene, suggestions: SceneSuggestions): ReviewedSuggestion[] {
  return suggestions.items.map((item) => reviewItem(scene, suggestions, item))
}

/**
 * '그사이 바뀜' 항목의 before를 지금 값으로 바꾼 새 묶음. 사용자가 지금 값을 보고 다시 고를 수 있게 한다.
 * itemIds를 주면 그 항목만 바꾼다.
 */
export function rebaseSceneSuggestions(
  scene: Scene, suggestions: SceneSuggestions, itemIds?: readonly string[],
): SceneSuggestions {
  const only = itemIds && new Set(itemIds)
  return {
    ...suggestions,
    items: suggestions.items.map((item) => {
      if (item.type !== 'update' || (only && !only.has(item.id))) return item
      const now = readSuggestedField(scene, item.kind, item.target, item.field)
      return now && isStale(now, item.before) ? { ...item, before: now } : item
    }),
  }
}

/** 종류 순서. 새 요소는 가리키는 요소보다 뒤에 만든다. */
const ORDER: readonly SuggestedKind[] = ['levels', 'walls', 'dividers', 'rooms', 'openings', 'fixtures']

/**
 * 고른 항목만 편집 명령의 변경으로 만든다. 고르지 않은 항목과 고를 수 없는 상태의 항목은 바꾸지 않는다.
 * - 값 수정은 updateEntity에 EditOrigin { source, confidence }를 준다. 비었거나 AI·문서 출처인 필드는 그 출처로 남는다.
 * - 고른 항목이 사용자 값이면 그 필드 하나만 allow.overwrite에 넣는다. 쓴 값은 사용자 값으로 남는다.
 * - 새 요소는 addEntity로 만들고 id는 suggestedId다. 이미 있으면 다시 만들지 않는다.
 * 상태는 적용하는 때의 장면으로 다시 판정한다. 화면을 보인 뒤 장면이 바뀌었을 수 있다.
 */
export function applySceneSuggestions(
  scene: Scene, suggestions: SceneSuggestions, selected: Iterable<string>,
): SuggestionResult {
  const chosen = new Set(selected)
  const changes: Change[] = []
  const applied: string[] = []
  const skipped: SuggestionSkip[] = []
  const created: Record<string, string> = {}
  let current = scene
  const skip = (item: SceneSuggestion, reason: SuggestionSkip['reason'], message?: string) =>
    skipped.push({ item: item.id, reason, ...(message !== undefined && { message }) })
  const run = (item: SceneSuggestion, make: (origin: EditOrigin) => Change[], allow?: EditOrigin['allow']) => {
    let blocked = false
    const origin: EditOrigin = {
      source: item.source, ...(item.confidence !== undefined && { confidence: item.confidence }),
      ...(allow && { allow }), onSkip: () => { blocked = true },
    }
    try {
      const made = make(origin)
      if (blocked) return skip(item, 'PROTECTED')
      changes.push(...made)
      current = applyChanges(current, made)
      applied.push(item.id)
    } catch (error) {
      if (!(error instanceof SceneError)) throw error
      skip(item, 'INVALID', error.message)
    }
  }
  const status: Record<SuggestionStatus, SuggestionSkip['reason'] | undefined> = {
    ready: undefined, same: 'SAME', changed: 'CHANGED', gone: 'GONE', applied: 'APPLIED',
  }

  const adds = suggestions.items.filter((item): item is AddSuggestion => item.type === 'add' && chosen.has(item.id))
  for (const kind of ORDER) {
    for (const item of adds.filter((a) => a.kind === kind)) {
      const entityId = suggestedId(suggestions, item.key)
      const reason = status[reviewItem(current, suggestions, item).status]
      if (reason) {
        if (reason === 'APPLIED') created[item.key] = entityId
        skip(item, reason)
        continue
      }
      // 가리키는 새 요소는 이번에 만들었거나 전에 만들어 둔 것이어야 한다.
      const missing = Object.values(item.refs ?? {}).some((ref) => !existsAnywhere(current, suggestedId(suggestions, ref)))
      if (missing) {
        skip(item, 'NEEDS')
        continue
      }
      const entity = withRefs(item, { id: entityId }, (ref) => suggestedId(suggestions, ref))
      run(item, (origin) => addEntity(current, kind, entity as NewEntity<typeof kind>, origin))
      if (applied.at(-1) === item.id) created[item.key] = entityId
    }
  }

  for (const item of suggestions.items) {
    if (item.type !== 'update' || !chosen.has(item.id)) continue
    const review = reviewItem(current, suggestions, item)
    const reason = status[review.status]
    if (reason) {
      skip(item, reason)
      continue
    }
    const { kind, target, field } = item
    const patch = { [field]: copy(item.value) } as EntityPatch<Kind>
    // assumed 항목은 review.userValue가 거짓이어도 기록상 사용자 값이라 덮어쓰기 허가가 필요하다.
    const owned = readSuggestedField(current, kind, target, field)?.userValue === true
    run(item, (origin) => updateEntity(current, kind, target, patch, origin),
      owned ? { overwrite: [{ kind, id: target, field }] } : undefined)
  }
  return { changes, scene: current, applied, skipped, created }
}

/** 새 요소 제안을 만든 요소. 적용 결과를 화면에 보일 때 쓴다. */
export const suggestedEntity = <K extends SuggestedKind>(scene: Scene, suggestions: SceneSuggestions, kind: K, itemKey: string) =>
  findEntity(scene, kind, suggestedId(suggestions, itemKey)) as EntityOf<K> | undefined
