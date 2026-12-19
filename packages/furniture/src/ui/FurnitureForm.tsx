import { furnitureCategories } from '@home-renderer/scene-core'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  FurnitureError, LIBRARY_LIMITS, axes, createItem, shapeKinds, sizingModes,
  type Axis, type FurnitureItem, type LibraryPhoto, type ShapeKind, type TrackedField,
} from '../model.ts'
import { defaultShape, itemParts } from '../shapes.ts'
import { isLibraryError, type LibraryStore, type StoredItem } from '../store.ts'
import type { LibrarySuggestionResult, LibrarySuggestions } from '../suggestions.ts'
import type { LengthUnit } from '../units.ts'
import { checkItem, completeSelection, evaluate, optionUsage, valueName, type ItemIssue, type OptionValue } from '../variants.ts'
import {
  applyDraft, applySuggestion, axisLabel, lengthAsks, changedBetween, draftOf, draftProblems, draftUpdate, fieldNames, freshId, isDirty, rebase,
  removeOption, removeOptionValue, replacePhoto, updatedFields, type Draft, type LengthAsk,
} from './draft.ts'
import { Badge, LengthInput, UnitSelect, usePhotoUrl, type ColorInput, type PhotoInput } from './fields.tsx'
import { applyFormSuggestions, blankItem, formItem, withFills, type FormFill } from './form-suggestions.ts'
import { OptionsEditor, RulesEditor } from './OptionsEditor.tsx'
import { CropDialog, PhotosEditor } from './PhotosEditor.tsx'
import { ShapePreview } from './Preview.tsx'
import { Style, categoryNames, mm, shapeNames, sizingNames } from './style.tsx'
import { SelectionFields } from './VariantPicker.tsx'

type Conflict =
  /** 저장된 것이 그사이 바뀌었다. */
  | { kind: 'changed'; latest: StoredItem; theirs: string[] }
  /** 저장된 것이 그사이 지워졌다. */
  | { kind: 'deleted' }

type Pending =
  | { kind: 'value'; optionId: string; value: OptionValue; rules: string[]; variants: string[]; label: string }
  | { kind: 'option'; optionId: string; rules: string[]; variants: string[]; label: string }

const isHttp = (text: string) => {
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 양식에 AI·문서 제안을 넣는 쪽(M4-10b 스크린샷 읽기 등)에 주는 것. 앱이 assist로 단추와 창을 넣는다.
 * furniture는 AI 호출을 모르므로 제안 묶음을 받아 양식에 넣는 일만 한다.
 */
export interface FormAssist {
  /** 지금 양식을 항목으로 본 것. 양식에 적은 값은 사용자 값이라 그 필드의 제안은 기본으로 고르지 않는다 */
  item(): FurnitureItem
  /**
   * 고른 제안을 양식에 넣는다. 사용자 값이 아닌 필드는 제안의 출처로 남아 저장해도 '확인 필요'로 보인다.
   * photos는 함께 넣을 가구 사진이다. 저장해야 라이브러리에 남는다.
   */
  apply(suggestions: LibrarySuggestions, chosen: readonly string[], photos?: readonly LibraryPhoto[]): LibrarySuggestionResult
  /** 더 넣을 수 있는 사진 수 */
  photoRoom(): number
  /** 직접 적는 길: 이름 칸(기본), 또는 기본 모양 고르기로 간다 */
  focus(target?: 'name' | 'shape'): void
}

/** 새 가구의 바탕. 종류와 치수 방식은 양식에서 고른 값이다. */
const newBase = (id: string, draft: Draft) =>
  createItem({ id, name: draft.name.trim() || '새 가구', category: draft.category, sizing: draft.sizing })

/**
 * 가구 등록·수정 양식(FN-1, FN-4~12).
 *
 * - 저장소는 속성으로 받는다. 저장할 때 읽은 때의 revision을 바탕으로 넘겨, 그사이 다른 탭이나 에이전트가 바꿨으면
 *   덮어쓰지 않고 고르게 한다. reloadKey가 바뀌면(앱이 바뀐 것을 알았을 때) 적는 중에도 다시 읽어 비교한다.
 * - 사용자가 손대지 않은 필드는 저장해도 출처가 그대로다. 에이전트가 정한 값은 '확인 필요'로 보이고 확인하면 사용자 값이 된다.
 * - 치수는 적는 단위(mm, cm)를 고르고, 종류에 비해 이상한 값은 되묻는다. 답하기 전에는 저장하지 않는다.
 */
export function FurnitureForm({ store, itemId, newId, photos, colors, reloadKey, assist, onOpenLink, onSaved, onCancel }: {
  store: LibraryStore
  /** 고칠 가구. 없으면 새로 등록한다. */
  itemId?: string | undefined
  /** 새 가구의 id. 등록할 때 한 번 부른다. */
  newId?: (() => string) | undefined
  photos?: PhotoInput | undefined
  colors?: ColorInput | undefined
  reloadKey?: unknown
  /** 양식 위쪽에 넣을 제안 단추(스크린샷으로 채우기 등). 창은 양식 밖(포털)에 띄워야 Enter가 양식을 저장하지 않는다 */
  assist?: ((form: FormAssist) => ReactNode) | undefined
  /** 상품 링크를 누를 때 연다(웹뷰 앱은 시스템 브라우저로). 없으면 브라우저가 새 창으로 연다. 조합키·가운데 단추는 브라우저에 맡긴다. */
  onOpenLink?: ((url: string) => void) | undefined
  onSaved(stored: StoredItem): void
  onCancel?: (() => void) | undefined
}) {
  const ids = useId()
  const [createdId] = useState(() => itemId ?? newId?.() ?? `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`)
  const id = itemId ?? createdId
  /** 편집의 바탕. 새 가구면 null이다. */
  const [base, setBase] = useState<StoredItem | null>(null)
  const [loading, setLoading] = useState(itemId !== undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft>(() => ({ ...draftOf(createItem({ id, name: '새 가구' })), name: '' }))
  const [rugTouched, setRugTouched] = useState(false)
  const [unit, setUnit] = useState<LengthUnit>('mm')
  const [accepted, setAccepted] = useState<string[]>([])
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [rebased, setRebased] = useState<string[] | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedNote, setSavedNote] = useState<string | null>(null)
  const [viewing, setViewing] = useState<string | undefined>()
  const [cropping, setCropping] = useState<LibraryPhoto | null>(null)
  const cropOpener = useRef<HTMLElement | null>(null)
  const [newVariant, setNewVariant] = useState<{ name: string; selection: Record<string, OptionValue> }>({ name: '', selection: {} })
  /** 양식에 넣은 AI·문서 제안. 바탕 항목에 그 출처로 얹어, 저장해도 '확인 필요'가 남게 한다(form-suggestions.ts) */
  const [fills, setFills] = useState<FormFill[]>([])
  const url = usePhotoUrl(photos)
  const nameInput = useRef<HTMLInputElement>(null)
  const shapeSelect = useRef<HTMLSelectElement>(null)

  const baseItem = useMemo(
    () => (fills.length > 0 ? withFills(base?.item ?? blankItem(id), fills) : base?.item ?? newBase(id, draft)),
    [base, id, draft.name, draft.category, draft.sizing, fills],
  )
  /** 제안을 얹기 전의 바탕. 충돌을 풀 때 쓴다 */
  const plainBase = base?.item ?? newBase(id, draft)
  const dirty = base ? isDirty(base.item, draft) : true
  const live = useRef({ base, draft, dirty, saving, fills })
  live.current = { base, draft, dirty, saving, fills }

  const adopt = (stored: StoredItem) => {
    setBase(stored)
    setDraft(draftOf(stored.item))
    setFills([])
    setConflict(null)
    setRebased(null)
  }

  // 처음 읽기와, 바깥에서 바뀌었다고 알려 왔을 때 다시 읽기
  // StrictMode에서 효과가 두 번 돌아도 처음 읽기로 보도록 '읽었는지'와 '처음 받은 reloadKey'로 판단한다.
  const loaded = useRef(false)
  const firstKey = useRef(reloadKey)
  useEffect(() => {
    if (itemId === undefined && reloadKey === firstKey.current) return
    const initial = itemId !== undefined && !loaded.current
    let stopped = false
    void (async () => {
      try {
        const latest = await store.load(id)
        if (stopped) return
        const now = live.current
        // 저장하는 중이면 방금 내가 저장한 것을 남의 변경으로 볼 수 있다. 저장이 끝나면 그 결과를 바탕으로 삼는다.
        if (!initial && now.saving) return
        if (initial) {
          loaded.current = true
          if (latest) adopt(latest)
          else setLoadError('이 가구를 찾을 수 없습니다. 다른 곳에서 지웠을 수 있습니다')
          return
        }
        if (!now.base) {
          // 아직 저장하지 않은 새 가구와 같은 id가 생겼다.
          if (latest) setConflict({ kind: 'changed', latest, theirs: changedBetween(newBase(id, now.draft), latest.item) })
          return
        }
        if (!latest) {
          setConflict({ kind: 'deleted' })
          return
        }
        if (latest.revision === now.base.revision) return
        // 고친 것이 없으면 잃을 것이 없으니 새 내용을 그대로 보여준다.
        if (!now.dirty) {
          adopt(latest)
          setSavedNote('다른 곳에서 바뀐 내용을 불러왔습니다')
        } else setConflict({ kind: 'changed', latest, theirs: changedBetween(now.base.item, latest.item) })
      } catch (error) {
        if (!stopped) setLoadError(`가구를 읽지 못했습니다: ${isLibraryError(error) ? error.message : String((error as Error)?.message ?? error)}`)
      } finally {
        if (!stopped) setLoading(false)
      }
    })()
    return () => { stopped = true }
  }, [store, id, reloadKey])

  const problems = draftProblems(draft)
  const candidate = useMemo((): { item: FurnitureItem } | { error: string } => {
    if (problems.length > 0) return { error: problems[0]!.message }
    try {
      return { item: applyDraft(baseItem, draft) }
    } catch (error) {
      if (error instanceof FurnitureError) return { error: error.message }
      throw error
    }
  }, [baseItem, draft, problems.length])
  const issues: ItemIssue[] = useMemo(() => ('item' in candidate ? checkItem(candidate.item) : []), [candidate])
  const blocking = issues.filter((i) => i.blocking)
  const draftIssue = issues.find((i) => i.code === 'DRAFT')

  const sizes = Object.fromEntries(axes.flatMap((a) => (typeof draft.size[a].mm === 'number' ? [[a, draft.size[a].mm]] : []))) as Partial<Record<Axis, number>>
  const questions = lengthAsks(draft).filter((q) => !accepted.includes(q.key))
  // 저장은 바로 막지만, 알림은 적기를 잠시 멈춘 뒤에 띄운다. 1, 18, 189처럼 칠 때마다 떴다 사라지면 화면 낭독기가 매번 읽는다.
  const questionKeys = questions.map((q) => q.key).join('|')
  const [shownKeys, setShownKeys] = useState('')
  useEffect(() => {
    if (questionKeys === '') return setShownKeys('')
    const timer = setTimeout(() => setShownKeys(questionKeys), 600)
    return () => clearTimeout(timer)
  }, [questionKeys])
  const shownQuestions = questions.filter((q) => shownKeys.split('|').includes(q.key))
  const askList = (list: LengthAsk[]) => list.map((q) => (
    <div key={q.key} className="hrf-notice" data-tone="warn" role="status" data-part="unit-question">
      <p>{q.message}</p>
      <div className="hrf-row">
        <button type="button" onClick={() => update(applySuggestion(draft, q))}>{mm(q.suggestion)}로 바꾸기</button>
        <button type="button" onClick={() => setAccepted((a) => [...a, q.key])}>{mm(q.mm)}가 맞습니다</button>
      </div>
    </div>
  ))

  const preview = useMemo(() => {
    const item = 'item' in candidate ? candidate.item : null
    let size: Partial<Record<Axis, number>> = sizes
    let modules: number | undefined
    if (item) {
      try {
        const selection = completeSelection(item)
        const e = evaluate(item, selection)
        size = Object.fromEntries(axes.flatMap((a) => (e.axes[a].mm !== undefined && e.axes[a].mm! > 0 ? [[a, e.axes[a].mm]] : [])))
        const option = item.options.find((o) => o.type === 'module')
        modules = option && (selection[option.id] as number)
      } catch { /* 옵션 값이 비어 있으면 기본 치수로 보여준다. */ }
    }
    const shapeOf = { ...draft, id } as unknown as FurnitureItem
    return { size, parts: itemParts(item ?? shapeOf, modules) }
  }, [candidate, draft])

  const changedNow = base || fills.length > 0 ? draftUpdate(baseItem, draft) : {}
  const aiFields = trackedFields(base || fills.length > 0 ? baseItem : undefined).filter((f) => !draft.confirmed.includes(f) && !(f in changedNow))
  // 치수는 'ai'뿐 아니라 'document'(상품 페이지에서 읽음, 공유받은 사본)도 확인 전까지 '확인 필요'로 보인다(계획 m4.md 1장 5번).
  // 이 양식에서만의 표시다. 장면과 목록의 불확실 강조 규칙(출처 'ai')은 그대로다.
  const aiAxes = axes.filter((a) => draft.size[a].source === 'ai' || draft.size[a].source === 'document')
  const documentAxes = aiAxes.some((a) => draft.size[a].source === 'document')
  const needsAnswer = questions.length > 0
  const canSave = !saving && !conflict && problems.length === 0 && 'item' in candidate && blocking.length === 0 && !needsAnswer
    && (dirty || !base)

  const save = async () => {
    if (!canSave || !('item' in candidate)) return
    setSaving(true)
    setSaveError(null)
    setSavedNote(null)
    try {
      const info = await store.save(candidate.item, base?.revision ?? null)
      const stored = { ...info, item: candidate.item }
      // 저장하는 동안 더 적은 것은 저장한 내용 위에 남긴다. 저장을 누를 때의 draft와 지금의 draft를 비교한다.
      const now = live.current.draft
      adopt(stored)
      if (now !== draft) {
        const next = rebase(candidate.item, now, candidate.item).draft
        next.confirmed = now.confirmed.filter((f) => !draft.confirmed.includes(f))
        setDraft(next)
      }
      setSavedNote(draftIssue ? '초안으로 저장했습니다. 치수를 모두 넣어야 놓을 수 있습니다' : '저장했습니다')
      onSaved(stored)
    } catch (error) {
      if (isLibraryError(error, 'CONFLICT')) {
        try {
          const latest = await store.load(id)
          if (latest) setConflict({ kind: 'changed', latest, theirs: changedBetween(base?.item ?? newBase(id, draft), latest.item) })
          else setConflict({ kind: 'deleted' })
        } catch (e) {
          setSaveError(`저장하지 못했습니다. 다른 곳에서 바뀐 내용도 읽지 못했습니다: ${String((e as Error)?.message ?? e)}`)
        }
      } else {
        setSaveError(`저장하지 못했습니다: ${String((error as Error)?.message ?? error)}`)
      }
    } finally {
      setSaving(false)
    }
  }

  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }))
    setSavedNote(null)
  }
  const assistApi: FormAssist = {
    item: () => {
      const now = live.current
      const plain = now.base?.item ?? blankItem(id)
      return formItem(now.fills.length > 0 ? withFills(plain, now.fills) : plain, now.draft)
    },
    apply: (suggestions, chosen, added = []) => {
      const now = live.current
      const plain = now.base?.item ?? blankItem(id)
      const current = formItem(now.fills.length > 0 ? withFills(plain, now.fills) : plain, now.draft)
      const next = applyFormSuggestions(current, now.draft, now.fills, suggestions, chosen, added)
      // 다음 호출이 렌더링 전에 와도 넣은 것을 보도록 바로 적어 둔다.
      live.current = { ...now, draft: next.draft, fills: next.fills }
      setDraft(next.draft)
      setFills(next.fills)
      setSavedNote(null)
      return next.result
    },
    photoRoom: () => Math.max(0, LIBRARY_LIMITS.photos - live.current.draft.photos.length),
    focus: (target = 'name') => (target === 'shape' ? shapeSelect : nameInput).current?.focus(),
  }
  const confirm = (field: TrackedField) => update({ confirmed: [...draft.confirmed.filter((f) => f !== field), field] })
  const aiMark = (field: TrackedField) => (aiFields.includes(field) ? (
    <span className="hrf-row" style={{ gap: 4, display: 'inline-flex' }}>
      <Badge tone="check">AI가 채움 · 확인 필요</Badge>
      <button type="button" style={{ minHeight: 32 }} aria-label={`${fieldNames[field]} 확인`} onClick={() => confirm(field)}>확인</button>
    </span>
  ) : null)

  const askRemoveValue = (optionId: string, value: OptionValue) => {
    const option = draft.options.find((o) => o.id === optionId)!
    const usage = optionUsage(draft as unknown as FurnitureItem, optionId, value)
    const label = `${option.name} ${option.type === 'dimension' ? mm(value as number) : valueName(option, value)}`
    if (usage.rules.length === 0 && usage.variants.length === 0) update(removeOptionValue(draft, optionId, value))
    else setPending({ kind: 'value', optionId, value, ...usage, label })
  }
  const askRemoveOption = (optionId: string) => {
    const option = draft.options.find((o) => o.id === optionId)!
    const rules = draft.rules.filter((r) => r.when.some((c) => c.option === optionId)).map((r) => r.id)
    const variants = draft.variants.filter((v) => Object.hasOwn(v.selection, optionId)).map((v) => v.id)
    if (rules.length === 0 && variants.length === 0) update(removeOption(draft, optionId))
    else setPending({ kind: 'option', optionId, rules, variants, label: option.name || optionId })
  }
  const variantName = (vid: string) => draft.variants.find((v) => v.id === vid)?.name ?? vid
  const viewingPhoto = draft.photos.find((p) => p.imageId === viewing)
  const colorPhoto = viewingPhoto ?? draft.photos.find((p) => p.imageId === draft.primaryPhoto) ?? draft.photos[0]

  if (loading) return <section className="hrf"><Style /><p role="status">가구를 읽는 중</p></section>
  if (loadError && !base) {
    return (
      <section className="hrf"><Style />
        <p className="hrf-problem" role="alert">{loadError}</p>
        {onCancel && <button type="button" onClick={onCancel}>닫기</button>}
      </section>
    )
  }

  const photoSrc = viewingPhoto && url(viewingPhoto.imageId)
  return (
    <form className="hrf hrf-form" data-viewing={viewingPhoto ? '' : undefined} aria-labelledby={`${ids}-title`} noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}>
      <Style />
      <h2 id={`${ids}-title`} className="hrf-head">{base ? `${base.item.name} 고치기` : '새 가구 등록'}</h2>
      <div className="hrf-main">

        {conflict && <ConflictNotice conflict={conflict} mine={updatedFields(draftUpdate(plainBase, draft))}
          onTheirs={() => conflict.kind === 'changed' && adopt(conflict.latest)}
          onMine={() => {
            if (conflict.kind === 'deleted') {
              setBase(null)
              setConflict(null)
              setRebased([])
              return
            }
            // 양식에 넣은 제안도 내 수정으로 얹는다. 바뀐 내용 위에서는 제안을 만든 때의 바탕이 아니므로 사용자 값이 된다.
            const result = rebase(plainBase, draft, conflict.latest.item)
            setBase(conflict.latest)
            setFills([])
            setDraft(result.draft)
            setConflict(null)
            setRebased(result.both)
          }}
          onClose={onCancel} />}
        {rebased && (
          <div className="hrf-notice" data-tone="warn" role="status">
            <p>{base ? '다른 곳에서 바뀐 내용 위에 내가 고친 것을 얹었습니다.' : '지워진 가구를 내 입력으로 다시 만듭니다.'} 확인하고 저장을 눌러 주세요.</p>
            {rebased.length > 0 && <p>양쪽이 모두 고친 항목은 내 값이 됩니다: {rebased.map((f) => fieldNames[f] ?? f).join(', ')}</p>}
          </div>
        )}
        {assist?.(assistApi)}
        {(aiFields.length > 0 || aiAxes.length > 0) && (
          <div className="hrf-notice" data-tone="warn" data-part="ai-notice">
            <p>{documentAxes ? 'AI·에이전트가 채우거나 문서에서 읽은 값이 있습니다' : 'AI나 에이전트가 채운 값이 있습니다'}: {[...aiFields.map((f) => fieldNames[f]), ...aiAxes.map((a) => axisLabel[a])].join(', ')}. 확인해 주세요.</p>
            <div className="hrf-row">
              <button type="button" onClick={() => update({
                confirmed: [...new Set([...draft.confirmed, ...aiFields])],
                size: Object.fromEntries(axes.map((a) => [a, aiAxes.includes(a) ? { ...draft.size[a], source: 'user' } : draft.size[a]])) as Draft['size'],
              })}>모두 확인</button>
            </div>
          </div>
        )}

        <fieldset>
          <legend>기본 정보</legend>
          <div className="hrf-row">
            <div className="hrf-field hrf-grow">
              <label htmlFor={`${ids}-name`}>이름</label>{aiMark('name')}
              <input ref={nameInput} id={`${ids}-name`} value={draft.name} maxLength={LIBRARY_LIMITS.text} autoComplete="off" required
                aria-invalid={draft.name.trim() === ''} placeholder="예: 3인용 소파" onChange={(e) => update({ name: e.target.value })} />
            </div>
            <div className="hrf-field">
              <label htmlFor={`${ids}-cat`}>종류</label>{aiMark('category')}
              <select id={`${ids}-cat`} value={draft.category} onChange={(e) => {
                const category = e.target.value as Draft['category']
                update({ category, ...(!rugTouched && { rug: category === 'rug' }) })
              }}>
                {furnitureCategories.map((c) => <option key={c} value={c}>{categoryNames[c]}</option>)}
              </select>
            </div>
          </div>
          <div className="hrf-row">
            <div className="hrf-field">
              <label htmlFor={`${ids}-sizing`}>치수 방식</label>{aiMark('sizing')}
              <select id={`${ids}-sizing`} value={draft.sizing} onChange={(e) => update({ sizing: e.target.value as Draft['sizing'] })}>
                {sizingModes.map((s) => <option key={s} value={s}>{sizingNames[s]}</option>)}
              </select>
            </div>
            <div className="hrf-field">
              <label htmlFor={`${ids}-mount`}>설치</label>{aiMark('mount')}
              <select id={`${ids}-mount`} value={draft.mount} onChange={(e) => update({ mount: e.target.value as Draft['mount'] })}>
                <option value="floor">바닥에 놓기</option>
                <option value="wall">벽에 걸기</option>
              </select>
            </div>
            <label style={{ minHeight: 44 }}>
              <input type="checkbox" checked={draft.rug} onChange={(e) => {
                setRugTouched(true)
                update({ rug: e.target.checked })
              }} />깔개 (다른 가구와 겹쳐도 됨)
            </label>
          </div>
        </fieldset>

        <fieldset data-part="dimensions">
          <legend>치수</legend>
          <div className="hrf-row">
            <UnitSelect unit={unit} onChange={setUnit} />
            <p className="hrf-hint" style={{ alignSelf: 'center', flex: '1 1 200px' }}>상품 표기가 cm면 cm를 고르세요. 숫자 뒤에 단위를 붙여도 됩니다(206cm). 치수 표기 없이 사진만 보고 짐작한 값은 ‘추정’에 표시하세요.</p>
          </div>
          <div className="hrf-row">
            {axes.map((axis) => {
              const d = draft.size[axis]
              return (
                <div key={axis} className="hrf-field" data-axis={axis} data-estimated={d.estimated || undefined} data-check={aiAxes.includes(axis) || undefined}>
                  <LengthInput label={axisLabel[axis]} unit={unit} value={d.mm} onChange={(v) => update({
                    size: { ...draft.size, [axis]: { ...d, mm: v, source: v === d.mm ? d.source : 'user' } },
                  })} />
                  <label style={{ fontSize: 14 }}>
                    <input type="checkbox" checked={d.estimated} onChange={(e) => update({
                      size: { ...draft.size, [axis]: { ...d, estimated: e.target.checked, source: 'user' } },
                    })} />추정<span className="hrf-visually-hidden"> (사진만 보고 짐작)</span>
                  </label>
                  <span className="hrf-row" style={{ gap: 4 }}>
                    {aiAxes.includes(axis) && (
                      <>
                        <Badge tone="check">확인 필요</Badge>
                        <button type="button" style={{ minHeight: 32 }} aria-label={`${axisLabel[axis]} 확인`}
                          onClick={() => update({ size: { ...draft.size, [axis]: { ...d, source: 'user' } } })}>확인</button>
                      </>
                    )}
                  </span>
                </div>
              )
            })}
          </div>
          {askList(shownQuestions.filter((q) => q.place.kind === 'size'))}
          <References draft={draft} unit={unit} onChange={(references) => update({ references })} />
        </fieldset>

        <OptionsEditor draft={draft} unit={unit} colors={colors} colorPhoto={colorPhoto}
          onChange={(options) => update({ options })} onRemoveValue={askRemoveValue} onRemoveOption={askRemoveOption} />
        {pending && (
          <div className="hrf-notice" data-tone="warn" role="alertdialog" aria-labelledby={`${ids}-pending`} data-part="remove-confirm">
            <p id={`${ids}-pending`}>
              {pending.kind === 'value' ? `값 ‘${pending.label}’` : `옵션 ‘${pending.label}’`}을 쓰는 것이 있습니다.
            </p>
            <ul>
              {pending.rules.length > 0 && <li>규칙: {pending.rules.map((r) => `규칙 ${r}`).join(', ')} ({pending.kind === 'value' ? '그 값만 고르는 조건이면 규칙을 지우고, 아니면 조건에서 값만 뺍니다' : '규칙을 지웁니다'})</li>}
              {pending.variants.length > 0 && <li>저장한 변형: {pending.variants.map(variantName).join(', ')} ({pending.kind === 'value' ? '변형을 지웁니다' : '변형에서 이 옵션만 뺍니다'})</li>}
            </ul>
            <div className="hrf-row">
              <button type="button" onClick={() => setPending(null)}>취소</button>
              <button type="button" data-danger="" onClick={() => {
                update(pending.kind === 'value' ? removeOptionValue(draft, pending.optionId, pending.value) : removeOption(draft, pending.optionId))
                setPending(null)
              }}>함께 고치고 지우기</button>
            </div>
          </div>
        )}
        <RulesEditor draft={draft} unit={unit} onChange={(rules) => update({ rules })} />
        {askList(shownQuestions.filter((q) => q.place.kind !== 'size'))}

        <fieldset>
          <legend>저장한 변형</legend>
          <p className="hrf-hint">자주 쓰는 조합에 이름을 붙여 둡니다.</p>
          {draft.variants.length > 0 && (
            <ul className="hrf-chips" aria-label="저장한 변형">
              {draft.variants.map((v) => (
                <li key={v.id}>
                  {v.name ?? v.id}
                  <button type="button" aria-label={`변형 ${v.name ?? v.id} 지우기`} title="지우기"
                    onClick={() => update({ variants: draft.variants.filter((x) => x.id !== v.id) })}>×</button>
                </li>
              ))}
            </ul>
          )}
          {draft.options.length > 0 && draft.variants.length < LIBRARY_LIMITS.variants && (
            <div className="hrf-row">
              <div className="hrf-field">
                <label htmlFor={`${ids}-vname`}>변형 이름</label>
                <input id={`${ids}-vname`} value={newVariant.name} maxLength={LIBRARY_LIMITS.text} autoComplete="off"
                  onChange={(e) => setNewVariant((v) => ({ ...v, name: e.target.value }))} />
              </div>
              <SelectionFields options={draft.options} selection={newVariant.selection}
                onChange={(selection) => setNewVariant((v) => ({ ...v, selection }))} />
              <button type="button" disabled={newVariant.name.trim() === ''} onClick={() => {
                update({ variants: [...draft.variants, { id: freshId(draft.variants.map((v) => v.id), 's'), name: newVariant.name.trim(), selection: { ...newVariant.selection } }] })
                setNewVariant({ name: '', selection: {} })
              }}>이 조합 저장</button>
            </div>
          )}
          {draft.options.length === 0 && <p className="hrf-hint">옵션이 있어야 변형을 저장할 수 있습니다.</p>}
        </fieldset>

        <fieldset>
          <legend>모양과 색</legend>
          <div className="hrf-row">
            <div className="hrf-field">
              <label htmlFor={`${ids}-shape`}>기본 모양</label>{aiMark('shape')}
              <select ref={shapeSelect} id={`${ids}-shape`} value={draft.shape ?? ''} onChange={(e) => {
                const value = e.target.value as ShapeKind | ''
                const { shape: _s, ...rest } = draft
                setDraft(value === '' ? rest : { ...draft, shape: value })
              }}>
                <option value="">종류에 맞게 ({shapeNames[defaultShape(draft.category, draft.sizing)]})</option>
                {shapeKinds.map((s) => <option key={s} value={s}>{shapeNames[s]}</option>)}
              </select>
            </div>
            <div className="hrf-field">
              <span style={{ fontSize: 13 }}>대표 색</span>{aiMark('color')}
              <span className="hrf-row" style={{ gap: 6 }}>
                <label>
                  <input type="checkbox" checked={draft.color !== undefined} onChange={(e) => {
                    const { color: _c, ...rest } = draft
                    setDraft(e.target.checked ? { ...draft, color: '#808080' } : rest)
                  }} />색 정하기
                </label>
                {draft.color !== undefined && <input type="color" aria-label="대표 색" value={draft.color} onChange={(e) => update({ color: e.target.value })} />}
                {colors && <button type="button" onClick={async () => {
                  const picked = await colors.pick(colorPhoto)
                  if (picked) update({ color: picked.toLowerCase() })
                }}>사진에서 색 찍기</button>}
              </span>
            </div>
          </div>
          {draft.parts && (
            <div className="hrf-row">
              <p className="hrf-hint">직접 정한 부품 {draft.parts.length}개로 그립니다.</p>{aiMark('parts')}
              <button type="button" onClick={() => {
                const { parts: _p, ...rest } = draft
                setDraft(rest)
              }}>기본 모양으로 되돌리기</button>
            </div>
          )}
          <h3 style={{ marginTop: 8 }}>미리보기 {draft.options.length > 0 && <span className="hrf-hint">(기본 조합)</span>}</h3>
          <ShapePreview parts={preview.parts} size={preview.size} color={draft.color}
            estimated={Object.fromEntries(axes.map((a) => [a, draft.size[a].estimated]))} needsCheck={aiAxes} />
        </fieldset>

        <fieldset>
          <legend>상품 정보</legend>
          <div className="hrf-row">
            <div className="hrf-field hrf-grow">
              <label htmlFor={`${ids}-link`}>상품 링크 (http, https)</label>{aiMark('link')}
              <input id={`${ids}-link`} type="url" inputMode="url" value={draft.link ?? ''} maxLength={LIBRARY_LIMITS.link} autoComplete="off"
                aria-invalid={draft.link !== undefined && !isHttp(draft.link)} aria-describedby={`${ids}-link-p`}
                onChange={(e) => {
                  const { link: _l, ...rest } = draft
                  setDraft(e.target.value.trim() === '' ? rest : { ...draft, link: e.target.value.trim() })
                }} />
              <p id={`${ids}-link-p`} className="hrf-problem">{draft.link !== undefined && !isHttp(draft.link) ? 'http:// 또는 https://로 시작하는 주소만 됩니다' : ''}</p>
            </div>
            {draft.link !== undefined && isHttp(draft.link) && (
              <a className="hrf-link" href={draft.link} target="_blank" rel="noopener noreferrer" onClick={onOpenLink && ((event) => {
                if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                onOpenLink(draft.link!)
              })}>새 창으로 열기</a>
            )}
          </div>
          <div className="hrf-field">
            <label htmlFor={`${ids}-note`}>비고</label>{aiMark('note')}
            <textarea id={`${ids}-note`} value={draft.note ?? ''} maxLength={LIBRARY_LIMITS.note} onChange={(e) => {
              const { note: _n, ...rest } = draft
              setDraft(e.target.value === '' ? rest : { ...draft, note: e.target.value })
            }} />
          </div>
        </fieldset>

        {(problems.length > 0 || blocking.length > 0 || 'error' in candidate) && (
          <div className="hrf-notice" data-tone="error" data-part="problems">
            <p>저장하기 전에 고칠 것</p>
            <ul>
              {problems.map((p, i) => <li key={`p${i}`}>{p.message}</li>)}
              {problems.length === 0 && 'error' in candidate && <li>{candidate.error}</li>}
              {blocking.map((issue, i) => <li key={`b${i}`}>{issue.message}</li>)}
            </ul>
          </div>
        )}
        {draftIssue && blocking.length === 0 && <p className="hrf-hint" data-part="draft-note"><Badge tone="draft">초안</Badge> {draftIssue.message}. 초안으로 저장할 수 있습니다.</p>}
        {needsAnswer && <p className="hrf-problem">치수의 단위를 확인해 주세요.</p>}
        {saveError && <p className="hrf-problem" role="alert">{saveError}</p>}
        <p role="status" className="hrf-hint" data-part="saved">{savedNote}</p>
        <div className="hrf-actions">
          {onCancel && <button type="button" onClick={onCancel}>닫기</button>}
          <button type="submit" data-main="" disabled={!canSave} aria-disabled={!canSave}>{saving ? '저장하는 중' : base ? '저장' : '등록'}</button>
        </div>
      </div>

      <div className="hrf-side">
        {viewingPhoto && (
          <figure className="hrf-viewer" style={{ margin: 0 }} data-part="viewer">
            {photoSrc ? <img src={photoSrc} alt="보며 적는 사진" /> : <p className="hrf-hint">{photoSrc === null ? '사진을 찾을 수 없습니다' : '불러오는 중'}</p>}
            <figcaption className="hrf-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="hrf-hint">사진을 보며 치수를 적으세요</span>
              <button type="button" onClick={() => setViewing(undefined)}>사진 닫기</button>
            </figcaption>
          </figure>
        )}
        <PhotosEditor photos={draft.photos} primary={draft.primaryPhoto} input={photos} url={url} viewing={viewing} onView={setViewing}
          busy={cropping !== null}
          onChange={(list, primary) => {
            setSavedNote(null)
            setDraft((d) => {
              const { primaryPhoto: _p, ...rest } = d
              return primary === undefined ? { ...rest, photos: list } : { ...d, photos: list, primaryPhoto: primary }
            })
          }}
          onCrop={(photo, opener) => {
            cropOpener.current = opener
            setCropping(photo)
          }} />
      </div>
      {cropping && photos?.crop && (() => {
        const src = url(cropping.imageId)
        if (!src) return null
        return (
          <CropDialog photo={cropping} src={src} opener={cropOpener.current} onCancel={() => setCropping(null)} onDone={async (rect) => {
            try {
              const cropped = await photos.crop!(cropping, rect)
              setDraft((d) => replacePhoto(d, cropping.imageId, cropped))
              if (viewing === cropping.imageId) setViewing(cropped.imageId)
            } catch (e) {
              setSaveError(`사진을 자르지 못했습니다: ${String((e as Error)?.message ?? e)}`)
            } finally {
              setCropping(null)
            }
          }} />
        )
      })()}
    </form>
  )
}

/** AI나 에이전트가 채운 필드(출처 'ai') */
function trackedFields(item: FurnitureItem | undefined): TrackedField[] {
  if (!item?.provenance) return []
  return (Object.entries(item.provenance) as [string, { source: string } | undefined][])
    .filter(([key, p]) => p?.source === 'ai' && !key.startsWith('size.') && (item as Record<string, unknown>)[key] !== undefined)
    .map(([key]) => key as TrackedField)
}

function ConflictNotice({ conflict, mine, onTheirs, onMine, onClose }: {
  conflict: Conflict
  mine: string[]
  onTheirs(): void
  onMine(): void
  onClose?: (() => void) | undefined
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  const names = (fields: string[]) => fields.map((f) => fieldNames[f] ?? f).join(', ') || '없음'
  return (
    <div ref={ref} tabIndex={-1} className="hrf-notice" data-tone="error" role="alert" data-part="conflict">
      {conflict.kind === 'changed' ? (
        <>
          <p><strong>적는 동안 다른 곳(다른 탭이나 에이전트)에서 이 가구를 바꿨습니다.</strong> 덮어쓰지 않았습니다. 어떻게 할지 골라 주세요.</p>
          <ul>
            <li>다른 곳에서 바꾼 항목: {names(conflict.theirs)}</li>
            <li>내가 고친 항목: {names(mine)}</li>
          </ul>
          <div className="hrf-row">
            <button type="button" onClick={onMine}>바뀐 내용에 내 수정 얹기</button>
            <button type="button" onClick={onTheirs}>내 수정 버리고 바뀐 내용 보기</button>
          </div>
        </>
      ) : (
        <>
          <p><strong>적는 동안 다른 곳에서 이 가구를 지웠습니다.</strong></p>
          <div className="hrf-row">
            <button type="button" onClick={onMine}>내 입력으로 다시 만들기</button>
            {onClose && <button type="button" onClick={onClose}>닫기</button>}
          </div>
        </>
      )}
    </div>
  )
}

function References({ draft, unit, onChange }: { draft: Draft; unit: LengthUnit; onChange(references: Draft['references']): void }) {
  const ids = useId()
  return (
    <div style={{ marginTop: 10 }}>
      <h3>참고 치수 <span className="hrf-hint">(내부 칸, 상판 두께처럼 계산에 쓰지 않는 값)</span></h3>
      {draft.references.map((ref, index) => (
        <div key={index} className="hrf-row" role="group" aria-label={`참고 치수 ${index + 1}`}>
          <div className="hrf-field hrf-grow">
            <label htmlFor={`${ids}-${index}`}>이름</label>
            <input id={`${ids}-${index}`} value={ref.name} maxLength={LIBRARY_LIMITS.text} autoComplete="off"
              onChange={(e) => onChange(draft.references.map((r, i) => (i === index ? { ...r, name: e.target.value } : r)))} />
          </div>
          <LengthInput label="길이" unit={unit} value={Number.isInteger(ref.mm) ? ref.mm : undefined}
            onChange={(v) => onChange(draft.references.map((r, i) => (i === index ? { ...r, mm: typeof v === 'number' ? v : Number.NaN } : r)))} />
          <button type="button" data-danger="" aria-label={`참고 치수 ${index + 1} 지우기`} onClick={() => onChange(draft.references.filter((_, i) => i !== index))}>지우기</button>
        </div>
      ))}
      {draft.references.length < LIBRARY_LIMITS.references && (
        <button type="button" onClick={() => onChange([...draft.references, { name: '', mm: Number.NaN }])}>참고 치수 더하기</button>
      )}
    </div>
  )
}

