import { useId, useState } from 'react'
import { parseNumber } from '../state/properties.ts'

/** 적용하고 나서, 적용하지 않았으면 이유를 돌려준다. */
export type Commit<T> = (value: T) => string | null

/** Enter를 누르거나 입력란을 떠날 때 한 번에 적용한다. 잘못된 값은 적은 그대로 두고 이유를 보여준다. */
function useDraft(value: string, commit: Commit<string>) {
  const [state, setState] = useState<{ value: string; draft: string | null; problem: string | null }>({ value, draft: null, problem: null })
  // 실행 취소 등으로 값이 바뀌면 적던 것을 버리고 새 값을 보여준다.
  const current = state.value === value ? state : { value, draft: null, problem: null }
  if (current !== state) setState(current)
  const apply = () => {
    if (current.draft === null) return
    const problem = current.draft === value ? null : commit(current.draft)
    setState(problem ? { ...current, problem } : { value, draft: null, problem: null })
  }
  return {
    text: current.draft ?? value, problem: current.problem, apply,
    change: (draft: string) => setState({ value, draft, problem: null }),
    reset: () => setState({ value, draft: null, problem: null }),
  }
}

function DraftInput({ label, value, commit, unit, placeholder, numeric = false, maxLength }: {
  label: string
  value: string
  commit: Commit<string>
  unit?: string | undefined
  placeholder?: string | undefined
  numeric?: boolean
  maxLength?: number
}) {
  const id = useId()
  const { text, problem, apply, change, reset } = useDraft(value, commit)
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="field-input">
        <input id={id} type="text" inputMode={numeric ? 'numeric' : undefined} data-numeric={numeric || undefined} value={text}
          placeholder={placeholder} autoComplete="off" maxLength={maxLength} aria-invalid={problem !== null} aria-describedby={`${id}-problem`}
          onChange={(e) => change(e.target.value)} onBlur={apply}
          onKeyDown={(e) => {
            // 한글을 조합하는 중의 Enter는 글자를 확정하는 키다.
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') apply()
            else if (e.key === 'Escape') reset()
          }} />
        {unit && <span aria-hidden="true">{unit}</span>}
      </span>
      <p id={`${id}-problem`} className="field-problem" role="alert">{problem}</p>
    </div>
  )
}

export const TextField = (props: { label: string; value: string; commit: Commit<string>; placeholder?: string }) =>
  <DraftInput {...props} maxLength={60} />

export function NumberField({ label, value, min, max, unit = 'mm', placeholder, commit, onClear }: {
  label: string
  value: number | undefined
  min: number
  max: number
  unit?: string
  placeholder?: string | undefined
  commit: Commit<number>
  /** 비워 둘 수 있는 값이면 비웠을 때 부른다. */
  onClear?: () => string | null
}) {
  return (
    <DraftInput label={`${label}(${unit})`} unit={unit} placeholder={placeholder} numeric value={value === undefined ? '' : String(value)}
      commit={(text) => {
        if (text.trim() === '' && onClear) return onClear()
        const number = parseNumber(text, { min, max, unit })
        return typeof number === 'number' ? commit(number) : number.problem
      }} />
  )
}

export function SelectField<T extends string>({ label, value, options, commit }: {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  commit: Commit<T>
}) {
  const id = useId()
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => setProblem(commit(e.target.value as T))}>
        {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <p className="field-problem" role="alert">{problem}</p>
    </div>
  )
}
