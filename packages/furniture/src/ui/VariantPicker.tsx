import type { FurnitureVersion } from '@home-renderer/scene-core'
import { useId, useMemo, useState } from 'react'
import { FurnitureError, axes, type FurnitureItem, type FurnitureOption, type Selection } from '../model.ts'
import { itemParts } from '../shapes.ts'
import { combinationColors, completeSelection, defaultValue, isRegistered, resolveVariant, valueName, type OptionValue, type Variant } from '../variants.ts'
import { makeVersion } from '../version.ts'
import { axisLabel } from './draft.ts'
import { Badge, LengthInput } from './fields.tsx'
import { ShapePreview } from './Preview.tsx'
import { Style, categoryNames, mm } from './style.tsx'

/** 옵션마다 값을 고르는 입력. 변형 고르기와 저장한 변형 만들기가 함께 쓴다. */
export function SelectionFields({ options, selection, onChange }: {
  options: readonly FurnitureOption[]
  selection: Selection
  onChange(selection: Selection): void
}) {
  const ids = useId()
  const set = (option: FurnitureOption, value: OptionValue | undefined) => {
    const next = { ...selection }
    if (value === undefined) delete next[option.id]
    else next[option.id] = value
    onChange(next)
  }
  return (
    <>
      {options.map((option, index) => {
        const value = Object.hasOwn(selection, option.id) ? selection[option.id]! : defaultValue(option)
        const id = `${ids}-${index}`
        if (option.type === 'range') {
          const bad = !isRegistered(option, value)
          return (
            <div key={option.id} className="hrf-field" data-option={option.name}>
              {/* 고르지 않은 값은 기본값(최소)을 쓰지만 칸에는 넣지 않고 안내로만 보인다. 넣으면 칸을 비우는 순간 기본값이 다시 들어와 새로 적을 수 없다. */}
              <LengthInput label={option.name} unit="mm" placeholder={`기본 ${option.min}`}
                value={Object.hasOwn(selection, option.id) && typeof selection[option.id] === 'number' ? selection[option.id] as number : undefined}
                describedBy={`${id}-hint`} onChange={(v) => set(option, v ?? undefined)} />
              <p id={`${id}-hint`} className={bad ? 'hrf-problem' : 'hrf-hint'}>
                {mm(option.min)}부터 {mm(option.max)}까지 {mm(option.step)} 간격
              </p>
            </div>
          )
        }
        if (option.type === 'choice') {
          return (
            <fieldset key={option.id} data-option={option.name} style={{ margin: 0 }}>
              <legend>{option.name}</legend>
              <div className="hrf-row">
                {option.values.map((v) => (
                  <label key={v.id} style={{ minHeight: 44 }}>
                    <input type="radio" name={id} checked={value === v.id} onChange={() => set(option, v.id)} />
                    {v.color && <span className="hrf-swatch" style={{ background: v.color }} aria-hidden="true" />}
                    {v.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )
        }
        const values = option.type === 'module' ? option.counts : option.values
        return (
          <div key={option.id} className="hrf-field" data-option={option.name}>
            <label htmlFor={id}>{option.name}</label>
            <select id={id} value={String(value)} onChange={(e) => set(option, Number(e.target.value))}>
              {values.map((v) => <option key={v} value={v}>{option.type === 'module' ? `${v}개 (너비 ${mm(v * option.width)})` : mm(v)}</option>)}
            </select>
          </div>
        )
      })}
    </>
  )
}

export interface Picked {
  version: FurnitureVersion
  variant: Variant
}

/**
 * 변형 고르기(FN-5). 옵션 값을 고르면 규칙(FN-12)까지 계산한 치수와 모양이 바로 보인다.
 * 놓을 수 없는 조합이면 이유를 보여주고 고르기를 막는다. 고르면 장면에 넣을 사본(makeVersion)을 알린다.
 */
export function VariantPicker({ item, initial, onPick, pickLabel = '이 변형으로 고르기', onCancel }: {
  item: FurnitureItem
  initial?: Selection | undefined
  onPick(picked: Picked): void
  pickLabel?: string
  onCancel?: (() => void) | undefined
}) {
  const ids = useId()
  const [selection, setSelection] = useState<Selection>(() => initial ?? {})
  const [pickError, setPickError] = useState<string | null>(null)
  const outcome = useMemo((): { variant: Variant } | { error: string } => {
    try {
      return { variant: resolveVariant(item, selection) }
    } catch (error) {
      if (error instanceof FurnitureError) return { error: error.message }
      throw error
    }
  }, [item, selection])
  const moduleOption = item.options.find((o) => o.type === 'module')
  const preview = useMemo(() => {
    if (!('variant' in outcome)) return null
    const count = moduleOption && (outcome.variant.selection[moduleOption.id] as number)
    return { parts: itemParts(item, count), color: combinationColors(item, outcome.variant.selection)[0] }
  }, [item, outcome, moduleOption])
  const current = (() => {
    try {
      return JSON.stringify(completeSelection(item, selection))
    } catch {
      return null
    }
  })()

  return (
    <section className="hrf hrf-picker" aria-labelledby={`${ids}-title`}>
      <Style />
      <h2 id={`${ids}-title`}>{item.name} <span className="hrf-hint">{categoryNames[item.category]}</span></h2>
      {item.variants.length > 0 && (
        <fieldset>
          <legend>저장한 변형</legend>
          <div className="hrf-row">
            {item.variants.map((v) => {
              let same = false
              try {
                same = JSON.stringify(completeSelection(item, v.selection)) === current
              } catch { /* 옵션이 바뀌어 맞지 않는 변형도 버튼은 보인다. 누르면 이유가 나온다. */ }
              return (
                <button key={v.id} type="button" aria-pressed={same} onClick={() => setSelection({ ...v.selection })}>
                  {v.name ?? v.id}
                </button>
              )
            })}
          </div>
        </fieldset>
      )}
      {item.options.length > 0 && (
        <fieldset>
          <legend>옵션</legend>
          <div className="hrf-row"><SelectionFields options={item.options} selection={selection} onChange={setSelection} /></div>
        </fieldset>
      )}
      <div role="status" aria-live="polite" data-part="result">
        {'variant' in outcome ? (
          <p>
            <strong>{axes.map((a) => outcome.variant.size[a]).join(' × ')}mm</strong>
            {outcome.variant.name && <span className="hrf-hint"> · {outcome.variant.name}</span>}{' '}
            {axes.filter((a) => outcome.variant.estimated[a]).map((a) => <Badge key={a} tone="estimated">{`${axisLabel[a]} 추정`}</Badge>)}
            {outcome.variant.needsCheck.map((a) => <Badge key={`c${a}`} tone="check">{`${axisLabel[a]} 확인 필요`}</Badge>)}
          </p>
        ) : <p className="hrf-problem" data-part="error">{outcome.error}</p>}
      </div>
      {preview && 'variant' in outcome && (
        <ShapePreview parts={preview.parts} size={outcome.variant.size} color={preview.color}
          estimated={outcome.variant.estimated} needsCheck={outcome.variant.needsCheck} />
      )}
      {item.options.length > 0 && 'variant' in outcome && (
        <p className="hrf-hint">고른 옵션: {item.options.map((o) => `${o.name} ${valueName(o, outcome.variant.selection[o.id]!)}`).join(', ')}</p>
      )}
      <div className="hrf-actions">
        {onCancel && <button type="button" onClick={onCancel}>닫기</button>}
        <button type="button" data-main="" disabled={!('variant' in outcome)} onClick={() => {
          if (!('variant' in outcome)) return
          let version: FurnitureVersion
          try {
            version = makeVersion(item, outcome.variant.selection)
          } catch (error) {
            if (!(error instanceof FurnitureError)) throw error
            setPickError(error.message)
            return
          }
          setPickError(null)
          onPick({ version, variant: outcome.variant })
        }}>{pickLabel}</button>
      </div>
      {pickError && <p className="hrf-problem" role="alert">{pickError}</p>}
    </section>
  )
}
