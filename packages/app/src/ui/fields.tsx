import { useId, useState } from 'react'
import { parseNumber } from '../state/properties.ts'

/** 적용하고 나서, 적용하지 않았으면 이유를 돌려준다. */
export type Commit<T> = (value: T) => string | null

interface Draft {
  value: string
  draft: string | null
  problem: string | null
  focused: boolean
  /** 적는 동안 다른 쪽에서 값을 바꿨다. */
  changed: boolean
}

/** Enter를 누르거나 입력란을 떠날 때 한 번에 적용한다. 잘못된 값은 적은 그대로 두고 이유를 보여준다. */
function useDraft(value: string, commit: Commit<string>) {
  const [state, setState] = useState<Draft>({ value, draft: null, problem: null, focused: false, changed: false })
  // 실행 취소 등으로 값이 바뀌면 적던 것을 버리고 새 값을 보여준다. 입력란에서 적고 있는 중이면 에이전트가 바꾼 것이므로
  // 적던 글을 지킨다. 사용자의 실행 취소는 입력란을 떠나야 하므로 여기에 해당하지 않는다.
  let current = state
  if (state.value !== value) {
    const typing = state.focused && state.draft !== null
    current = { ...state, value, ...(typing ? { changed: true } : { draft: null, problem: null, changed: false }) }
    setState(current)
  }
  const apply = (focused: boolean) => {
    if (current.draft === null) return setState({ ...current, focused })
    const problem = current.draft === value ? null : commit(current.draft)
    setState(problem ? { ...current, problem, focused } : { value, draft: null, problem: null, focused, changed: false })
  }
  return {
    text: current.draft ?? value, problem: current.problem, typing: current.draft !== null, changed: current.changed, apply,
    change: (draft: string) => setState({ ...current, draft, problem: null }),
    focus: () => setState({ ...current, focused: true }),
    reset: () => setState({ ...current, draft: null, problem: null, changed: false }),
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
  const { text, problem, typing, changed, apply, change, focus, reset } = useDraft(value, commit)
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="field-input">
        <input id={id} type="text" inputMode={numeric ? 'numeric' : undefined} data-numeric={numeric || undefined} value={text}
          placeholder={placeholder} autoComplete="off" maxLength={maxLength} aria-invalid={problem !== null} aria-describedby={`${id}-problem`}
          // 에이전트가 이 요소를 지우지 못하게 알린다(agent/activity.ts).
          data-draft={typing || undefined}
          onFocus={focus} onChange={(e) => change(e.target.value)} onBlur={() => apply(false)}
          onKeyDown={(e) => {
            // 한글을 조합하는 중의 Enter는 글자를 확정하는 키다.
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') apply(true)
            else if (e.key === 'Escape') reset()
          }} />
        {unit && <span aria-hidden="true">{unit}</span>}
      </span>
      <p id={`${id}-problem`} className="field-problem" role="alert">{problem}</p>
      {changed && <p className="hint" role="status">적는 동안 값이 {value ? `${value}${unit ?? ''}` : '빈 값'}(으)로 바뀌었습니다. 적은 값을 확정하면 그 값으로 바뀌고, Esc를 누르면 바뀐 값을 씁니다.</p>}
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
