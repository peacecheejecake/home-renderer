import { useId, useState } from 'react'
import { LIBRARY_LIMITS, axes, type Axis, type FurnitureOption, type Rule, type SizingMode } from '../model.ts'
import type { LengthUnit } from '../units.ts'
import { valueName, type OptionValue } from '../variants.ts'
import { axisLabel, freshId, type Draft } from './draft.ts'
import { LengthInput, type ColorInput } from './fields.tsx'
import { mm } from './style.tsx'

const typeNames: Record<FurnitureOption['type'], string> = {
  dimension: '치수 (값 목록)', range: '치수 (범위)', choice: '선택 (색상, 재질 등)', module: '모듈 개수',
}

/** 치수 방식에서 쓸 수 있는 옵션 종류(structureIssues와 같은 규칙) */
const allowedTypes = (sizing: SizingMode): FurnitureOption['type'][] => [
  'dimension', 'choice', ...(sizing === 'stretch' ? ['range' as const] : []), ...(sizing === 'module' ? ['module' as const] : []),
]

/** 길이 하나를 적고 더하는 입력. Enter로도 더한다. */
function AddLength({ label, unit, onAdd }: { label: string; unit: LengthUnit; onAdd(mm: number): void }) {
  const [value, setValue] = useState<number | undefined | null>(undefined)
  const [key, setKey] = useState(0)
  const add = () => {
    if (typeof value !== 'number') return
    onAdd(value)
    setValue(undefined)
    setKey((k) => k + 1)
  }
  return (
    <div className="hrf-row" style={{ gap: 6 }} onKeyDown={(e) => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.target as HTMLElement).tagName === 'INPUT') {
        e.preventDefault()
        add()
      }
    }}>
      <LengthInput key={key} label={label} unit={unit} value={value} onChange={setValue} />
      <button type="button" disabled={typeof value !== 'number'} onClick={add}>더하기</button>
    </div>
  )
}

/**
 * 옵션 편집(FN-5). 값이나 옵션을 지우는 것은 바로 하지 않고 onRemoveValue, onRemoveOption으로 알린다.
 * 그것을 쓰는 규칙과 저장한 변형을 보여주고 확인받는 것은 양식이 한다(M2-6 기준 4).
 */
export function OptionsEditor({ draft, unit, onChange, onRemoveValue, onRemoveOption, colors, colorPhoto }: {
  draft: Draft
  unit: LengthUnit
  onChange(options: FurnitureOption[]): void
  onRemoveValue(optionId: string, value: OptionValue): void
  onRemoveOption(optionId: string): void
  colors?: ColorInput | undefined
  colorPhoto?: Parameters<ColorInput['pick']>[0]
}) {
  const ids = useId()
  const allowed = allowedTypes(draft.sizing)
  const [type, setType] = useState<FurnitureOption['type']>('dimension')
  const addType = allowed.includes(type) ? type : 'dimension'
  const options = draft.options
  const replace = (index: number, option: FurnitureOption) => onChange(options.map((o, i) => (i === index ? option : o)))
  const add = () => {
    const id = freshId(options.map((o) => o.id), 'o')
    const usedAxes = new Set(options.flatMap((o) => (o.type === 'dimension' || o.type === 'range' ? [o.axis] : o.type === 'module' ? ['width'] : [])))
    const axis: Axis = axes.find((a) => !usedAxes.has(a)) ?? 'width'
    const name = { dimension: axisLabel[axis], range: axisLabel[axis], choice: '색상', module: '모듈' }[addType]
    const unique = options.some((o) => o.name.trim() === name) ? `${name} ${options.length + 1}` : name
    const option: FurnitureOption = addType === 'dimension' ? { id, name: unique, type: 'dimension', axis, values: [] }
      : addType === 'range' ? { id, name: unique, type: 'range', axis, min: 0, max: 0, step: 10 }
        : addType === 'choice' ? { id, name: unique, type: 'choice', values: [{ id: 'v1', name: '' }] }
          : { id, name: unique, type: 'module', width: 0, counts: [1] }
    onChange([...options, option])
  }
  return (
    <fieldset aria-labelledby={`${ids}-legend`}>
      <legend id={`${ids}-legend`}>옵션</legend>
      <p className="hrf-hint">너비 종류, 색상, 모듈 개수처럼 고를 수 있는 것을 적습니다. 옵션이 정한 치수가 기본 치수보다 앞섭니다.</p>
      {options.map((option, index) => (
        <div key={option.id} className="hrf-card" role="group" aria-label={`옵션 ${option.name || index + 1}`} data-option-editor={option.id}>
          <div className="hrf-row">
            <div className="hrf-field hrf-grow">
              <label htmlFor={`${ids}-${index}-name`}>{typeNames[option.type]} 이름</label>
              <input id={`${ids}-${index}-name`} value={option.name} maxLength={LIBRARY_LIMITS.text} autoComplete="off"
                aria-invalid={option.name.trim() === ''} onChange={(e) => replace(index, { ...option, name: e.target.value })} />
            </div>
            {(option.type === 'dimension' || option.type === 'range') && (
              <div className="hrf-field">
                <label htmlFor={`${ids}-${index}-axis`}>정하는 치수</label>
                <select id={`${ids}-${index}-axis`} value={option.axis} onChange={(e) => replace(index, { ...option, axis: e.target.value as Axis })}>
                  {axes.map((a) => <option key={a} value={a}>{axisLabel[a]}</option>)}
                </select>
              </div>
            )}
            <button type="button" data-danger="" onClick={() => onRemoveOption(option.id)}>옵션 지우기</button>
          </div>
          {option.type === 'dimension' && (
            <>
              <ValueChips option={option} onRemove={(v) => onRemoveValue(option.id, v)} />
              {option.values.length < LIBRARY_LIMITS.values && (
                <AddLength label={`${option.name || '치수'} 값`} unit={unit} onAdd={(v) => {
                  if (!option.values.includes(v)) replace(index, { ...option, values: [...option.values, v] })
                }} />
              )}
            </>
          )}
          {option.type === 'range' && (
            <div className="hrf-row">
              <LengthInput label="최소" unit={unit} value={option.min || undefined} onChange={(v) => replace(index, { ...option, min: v ?? 0 })} />
              <LengthInput label="최대" unit={unit} value={option.max || undefined} onChange={(v) => replace(index, { ...option, max: v ?? 0 })} />
              <LengthInput label="간격" unit={unit} value={option.step || undefined} onChange={(v) => replace(index, { ...option, step: v ?? 0 })} />
            </div>
          )}
          {option.type === 'module' && (
            <>
              <div className="hrf-row">
                <LengthInput label="모듈 하나의 너비" unit={unit} value={option.width || undefined} onChange={(v) => replace(index, { ...option, width: v ?? 0 })} />
              </div>
              <ValueChips option={option} onRemove={(v) => onRemoveValue(option.id, v)} />
              <AddCount onAdd={(n) => {
                if (!option.counts.includes(n)) replace(index, { ...option, counts: [...option.counts, n].sort((a, b) => a - b) })
              }} />
            </>
          )}
          {option.type === 'choice' && (
            <ChoiceValues option={option} colors={colors} colorPhoto={colorPhoto}
              onChange={(next) => replace(index, next)} onRemove={(v) => onRemoveValue(option.id, v)} />
          )}
        </div>
      ))}
      {options.length < LIBRARY_LIMITS.options && (
        <div className="hrf-row" style={{ marginTop: 8 }}>
          <div className="hrf-field">
            <label htmlFor={`${ids}-type`}>더할 옵션</label>
            <select id={`${ids}-type`} value={addType} onChange={(e) => setType(e.target.value as FurnitureOption['type'])}>
              {allowed.map((t) => <option key={t} value={t}>{typeNames[t]}</option>)}
            </select>
          </div>
          <button type="button" onClick={add}>옵션 더하기</button>
        </div>
      )}
    </fieldset>
  )
}

function ValueChips({ option, onRemove }: { option: Extract<FurnitureOption, { type: 'dimension' | 'module' }>; onRemove(v: number): void }) {
  const values = option.type === 'module' ? option.counts : option.values
  if (values.length === 0) return <p className="hrf-hint">아직 값이 없습니다.</p>
  return (
    <ul className="hrf-chips" aria-label={`${option.name} 값`}>
      {values.map((v) => {
        const text = option.type === 'module' ? `${v}개` : mm(v)
        return (
          <li key={v}>{text}<button type="button" aria-label={`${option.name} ${text} 지우기`} title="지우기" onClick={() => onRemove(v)}>×</button></li>
        )
      })}
    </ul>
  )
}

function AddCount({ onAdd }: { onAdd(n: number): void }) {
  const id = useId()
  const [text, setText] = useState('')
  const n = Number(text)
  const ok = /^\d+$/.test(text.trim()) && n >= 1 && n <= 20
  const add = () => {
    if (!ok) return
    onAdd(n)
    setText('')
  }
  return (
    <div className="hrf-row" style={{ gap: 6 }}>
      <div className="hrf-field hrf-length">
        <label htmlFor={id}>개수 (1~20)</label>
        <input id={id} inputMode="numeric" value={text} autoComplete="off" aria-invalid={text !== '' && !ok} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              add()
            }
          }} />
      </div>
      <button type="button" disabled={!ok} onClick={add}>더하기</button>
    </div>
  )
}

function ChoiceValues({ option, onChange, onRemove, colors, colorPhoto }: {
  option: Extract<FurnitureOption, { type: 'choice' }>
  onChange(option: FurnitureOption): void
  onRemove(id: string): void
  colors?: ColorInput | undefined
  colorPhoto?: Parameters<ColorInput['pick']>[0]
}) {
  const ids = useId()
  const set = (index: number, value: Partial<(typeof option.values)[number]>) =>
    onChange({ ...option, values: option.values.map((v, i) => (i === index ? { ...v, ...value } : v)) })
  return (
    <div>
      {option.values.map((v, index) => (
        <div key={v.id} className="hrf-row" role="group" aria-label={`${option.name} 값 ${v.name || index + 1}`}>
          <div className="hrf-field hrf-grow">
            <label htmlFor={`${ids}-${index}`}>값 이름</label>
            <input id={`${ids}-${index}`} value={v.name} maxLength={LIBRARY_LIMITS.text} autoComplete="off" aria-invalid={v.name.trim() === ''}
              onChange={(e) => set(index, { name: e.target.value })} />
          </div>
          <label>
            <input type="checkbox" checked={v.color !== undefined} onChange={(e) => {
              if (e.target.checked) set(index, { color: '#808080' })
              else {
                const { color: _c, ...rest } = v
                onChange({ ...option, values: option.values.map((x, i) => (i === index ? rest : x)) })
              }
            }} />색
          </label>
          {v.color !== undefined && (
            <input type="color" aria-label={`${v.name || '값'} 색`} value={v.color} onChange={(e) => set(index, { color: e.target.value })} />
          )}
          {colors && (
            <button type="button" onClick={async () => {
              const picked = await colors.pick(colorPhoto)
              if (picked) set(index, { color: picked.toLowerCase() })
            }}>사진에서 색 찍기</button>
          )}
          <button type="button" data-danger="" aria-label={`${option.name} ${v.name || `값 ${index + 1}`} 지우기`} onClick={() => onRemove(v.id)}>지우기</button>
        </div>
      ))}
      {option.values.length < LIBRARY_LIMITS.values && (
        <button type="button" onClick={() => onChange({ ...option, values: [...option.values, { id: freshId(option.values.map((v) => v.id), 'v'), name: '' }] })}>
          값 더하기
        </button>
      )}
    </div>
  )
}

const ruleTypeNames: Record<Rule['type'], string> = { set: '치수를 정한다', add: '치수에 더한다', exclude: '이 조합은 없다' }

/**
 * 규칙 편집(FN-12). '조건이면 치수를 정한다·더한다'와 '이 조합은 없다'만 둔다. 식 입력은 없다(계획 2.3).
 * 범위 옵션은 조건에 쓸 수 없어 고르는 목록에서 뺀다.
 */
export function RulesEditor({ draft, unit, onChange }: { draft: Draft; unit: LengthUnit; onChange(rules: Rule[]): void }) {
  const ids = useId()
  const usable = draft.options.filter((o): o is Exclude<FurnitureOption, { type: 'range' }> => o.type !== 'range')
  const replace = (index: number, rule: Rule) => onChange(draft.rules.map((r, i) => (i === index ? rule : r)))
  const valuesOf = (option: FurnitureOption): OptionValue[] =>
    option.type === 'choice' ? option.values.map((v) => v.id) : option.type === 'module' ? option.counts : option.type === 'dimension' ? option.values : []
  const firstCondition = () => {
    const option = usable[0]!
    return { option: option.id, values: valuesOf(option).slice(0, 1) }
  }
  return (
    <fieldset>
      <legend>규칙</legend>
      <p className="hrf-hint">예: 상판 재질이 원목이면 높이를 900mm로 정한다. 조건은 모두 맞아야 합니다.</p>
      {draft.rules.map((rule, index) => (
        <div key={rule.id} className="hrf-card" role="group" aria-label={`규칙 ${rule.id}`} data-rule={rule.id}>
          <h3>규칙 {rule.id}</h3>
          {rule.when.map((condition, ci) => {
            const option = draft.options.find((o) => o.id === condition.option)
            return (
              <div key={ci} className="hrf-row" role="group" aria-label={`조건 ${ci + 1}`}>
                <div className="hrf-field">
                  <label htmlFor={`${ids}-${index}-${ci}`}>{ci === 0 ? '조건: 옵션' : '그리고 옵션'}</label>
                  <select id={`${ids}-${index}-${ci}`} value={condition.option} onChange={(e) => {
                    const next = usable.find((o) => o.id === e.target.value)!
                    replace(index, { ...rule, when: rule.when.map((c, i) => (i === ci ? { option: next.id, values: valuesOf(next).slice(0, 1) } : c)) })
                  }}>
                    {!option && <option value={condition.option}>(없는 옵션)</option>}
                    {usable.map((o) => <option key={o.id} value={o.id}>{o.name || o.id}</option>)}
                  </select>
                </div>
                <fieldset style={{ margin: 0, padding: '2px 8px 6px' }}>
                  <legend>이 값 중 하나일 때</legend>
                  <div className="hrf-row" style={{ gap: 4 }}>
                    {option && valuesOf(option).map((v) => (
                      <label key={String(v)} style={{ minHeight: 44, paddingRight: 8 }}>
                        <input type="checkbox" checked={condition.values.includes(v)} onChange={(e) => {
                          const values = e.target.checked ? [...condition.values, v] : condition.values.filter((x) => x !== v)
                          replace(index, { ...rule, when: rule.when.map((c, i) => (i === ci ? { ...c, values } : c)) })
                        }} />
                        {option.type === 'dimension' ? mm(v as number) : valueName(option, v)}
                      </label>
                    ))}
                  </div>
                </fieldset>
                {rule.when.length > 1 && (
                  <button type="button" aria-label={`조건 ${ci + 1} 지우기`} onClick={() => replace(index, { ...rule, when: rule.when.filter((_, i) => i !== ci) })}>조건 지우기</button>
                )}
              </div>
            )
          })}
          {rule.when.length < LIBRARY_LIMITS.conditions && usable.length > 0 && (
            <button type="button" onClick={() => replace(index, { ...rule, when: [...rule.when, firstCondition()] })}>조건 더하기</button>
          )}
          <div className="hrf-row">
            <div className="hrf-field">
              <label htmlFor={`${ids}-${index}-type`}>그러면</label>
              <select id={`${ids}-${index}-type`} value={rule.type} onChange={(e) => {
                const type = e.target.value as Rule['type']
                const base = { id: rule.id, when: rule.when }
                replace(index, type === 'exclude' ? { ...base, type }
                  : { ...base, type, axis: rule.type === 'exclude' ? 'height' : rule.axis, value: rule.type === 'exclude' ? 0 : rule.value } as Rule)
              }}>
                {(Object.keys(ruleTypeNames) as Rule['type'][]).map((t) => <option key={t} value={t}>{ruleTypeNames[t]}</option>)}
              </select>
            </div>
            {rule.type !== 'exclude' && (
              <>
                <div className="hrf-field">
                  <label htmlFor={`${ids}-${index}-axis`}>치수</label>
                  <select id={`${ids}-${index}-axis`} value={rule.axis} onChange={(e) => replace(index, { ...rule, axis: e.target.value as Axis })}>
                    {axes.map((a) => <option key={a} value={a}>{axisLabel[a]}</option>)}
                  </select>
                </div>
                <LengthInput label={rule.type === 'set' ? '값' : '더할 값 (빼려면 -)'} unit={unit} signed={rule.type === 'add'}
                  value={Number.isInteger(rule.value) && (rule.value !== 0 || rule.type === 'add') ? rule.value : undefined}
                  onChange={(v) => replace(index, { ...rule, value: typeof v === 'number' ? v : Number.NaN })} />
              </>
            )}
            <button type="button" data-danger="" onClick={() => onChange(draft.rules.filter((_, i) => i !== index))}>규칙 지우기</button>
          </div>
        </div>
      ))}
      {usable.length === 0 ? <p className="hrf-hint">규칙을 만들려면 목록이나 선택 옵션이 있어야 합니다.</p>
        : draft.rules.length < LIBRARY_LIMITS.rules && (
          <button type="button" onClick={() => onChange([...draft.rules, {
            id: freshId(draft.rules.map((r) => r.id), ''), when: [firstCondition()], type: 'set', axis: 'height', value: Number.NaN,
          }])}>규칙 더하기</button>
        )}
    </fieldset>
  )
}
