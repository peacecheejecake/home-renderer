import type { Size } from '@home-renderer/scene-core'
import { useDeferredValue, useId, useMemo, useState } from 'react'
import { axes, type Axis, type FurnitureItem } from '../model.ts'
import { findFits } from '../search.ts'
import { unusualLengths, type LengthUnit } from '../units.ts'
import type { Variant } from '../variants.ts'
import { axisLabel } from './draft.ts'
import { LengthInput, UnitSelect } from './fields.tsx'
import { Style, categoryNames, mm } from './style.tsx'

/**
 * 빈 공간 만들기. 이름과 크기를 받아 알린다. 장면에 넣는 것은 앱이 scene-core 명령으로 한다.
 * 빈 공간은 가구가 아니라 자리라서 종류별 흔한 치수로 되묻지 않고, 기타 종류의 범위로만 단위를 묻는다.
 */
export function SpaceForm({ initial, onCreate, onCancel, submitLabel = '빈 공간 만들기' }: {
  initial?: { name?: string; size?: Partial<Size> } | undefined
  onCreate(space: { name: string; size: Size }): void
  onCancel?: (() => void) | undefined
  submitLabel?: string
}) {
  const ids = useId()
  const [name, setName] = useState(initial?.name ?? '빈 공간')
  const [unit, setUnit] = useState<LengthUnit>('mm')
  const [size, setSize] = useState<Partial<Record<Axis, number | null>>>(() => ({ ...initial?.size }))
  const [accepted, setAccepted] = useState<string[]>([])
  const missing = axes.filter((a) => typeof size[a] !== 'number')
  const known = Object.fromEntries(axes.flatMap((a) => (typeof size[a] === 'number' ? [[a, size[a]]] : []))) as Partial<Record<Axis, number>>
  const questions = unusualLengths('other', known).filter((q) => !accepted.includes(`${q.axis}:${q.mm}`))
  const ready = missing.length === 0 && questions.length === 0 && name.trim() !== ''
  return (
    <form className="hrf hrf-space" aria-labelledby={`${ids}-title`} onSubmit={(e) => {
      e.preventDefault()
      if (!ready) return
      onCreate({ name: name.trim(), size: { width: size.width!, depth: size.depth!, height: size.height! } })
    }}>
      <Style />
      <h2 id={`${ids}-title`}>빈 공간</h2>
      <div className="hrf-row">
        <div className="hrf-field hrf-grow">
          <label htmlFor={`${ids}-name`}>이름</label>
          <input id={`${ids}-name`} value={name} maxLength={100} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </div>
        <UnitSelect unit={unit} onChange={setUnit} />
      </div>
      <div className="hrf-row">
        {axes.map((axis) => (
          <LengthInput key={axis} label={axisLabel[axis]} unit={unit} value={size[axis]} onChange={(v) => setSize((s) => ({ ...s, [axis]: v }))} />
        ))}
      </div>
      {questions.map((q) => (
        <div key={q.axis} className="hrf-notice" data-tone="warn" role="alert">
          <p>{q.message}</p>
          <div className="hrf-row">
            <button type="button" onClick={() => setSize((s) => ({ ...s, [q.axis]: q.suggestion }))}>{mm(q.suggestion)}로 바꾸기</button>
            <button type="button" onClick={() => setAccepted((a) => [...a, `${q.axis}:${q.mm}`])}>{mm(q.mm)}가 맞습니다</button>
          </div>
        </div>
      ))}
      {missing.length > 0 && <p className="hrf-hint">{missing.map((a) => axisLabel[a]).join(', ')}를 넣어 주세요.</p>}
      <div className="hrf-actions">
        {onCancel && <button type="button" onClick={onCancel}>취소</button>}
        <button type="submit" data-main="" disabled={!ready}>{submitLabel}</button>
      </div>
    </form>
  )
}

/**
 * 빈 공간에 들어가는 가구(FN-8). 조합마다 들어가는지 보고, 90도 돌려야 들어가면 그렇게 알린다.
 * 고르면 가구와 조합을 알린다. 회전은 앱이 놓을 때 반영한다.
 */
export function FitFinder({ items, space, onPick }: {
  items: readonly FurnitureItem[]
  space: Size
  onPick(item: FurnitureItem, variant: Variant & { rotated: boolean }): void
}) {
  const ids = useId()
  const [unit, setUnit] = useState<LengthUnit>('mm')
  const [margin, setMargin] = useState<Partial<Record<Axis, number | null>>>({})
  const query = useMemo(() => ({
    space,
    margin: Object.fromEntries(axes.flatMap((a) => (typeof margin[a] === 'number' ? [[a, margin[a]]] : []))),
  }), [space, margin])
  const deferred = useDeferredValue(query)
  const result = useMemo(() => findFits(items, deferred), [items, deferred])
  return (
    <section className="hrf hrf-fits" aria-labelledby={`${ids}-title`}>
      <Style />
      <h2 id={`${ids}-title`}>이 자리에 들어가는 가구</h2>
      <p className="hrf-hint">자리: {axes.map((a) => space[a]).join(' × ')}mm (너비 × 깊이 × 높이)</p>
      <details>
        <summary>여유 두기</summary>
        <div className="hrf-row">
          <UnitSelect unit={unit} onChange={setUnit} />
          {axes.map((axis) => (
            <LengthInput key={axis} label={`${axisLabel[axis]} 여유`} unit={unit} value={margin[axis]}
              onChange={(v) => setMargin((m) => ({ ...m, [axis]: v }))} />
          ))}
        </div>
      </details>
      <p className="hrf-hint" role="status" data-part="fit-count">
        {result.fits.length}개 들어갑니다
        {result.withoutSize > 0 ? ` · 치수가 없어 뺀 가구 ${result.withoutSize}개` : ''}
        {result.incomplete.length > 0 ? ` · 조합이 많아 끝까지 보지 못한 가구 ${result.incomplete.length}개` : ''}
      </p>
      <ul className="hrf-results" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {result.fits.map((fit) => (
          <li key={fit.item.id} className="hrf-card">
            <h3>{fit.item.name} <span className="hrf-hint">{categoryNames[fit.item.category]}</span></h3>
            <div className="hrf-row">
              {fit.variants.map((v) => (
                <button key={JSON.stringify(v.selection)} type="button" onClick={() => onPick(fit.item, v)}>
                  {axes.map((a) => v.size[a]).join(' × ')}{v.name ? ` · ${v.name}` : ''}{v.rotated ? ' · 90도 돌려서' : ''}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
