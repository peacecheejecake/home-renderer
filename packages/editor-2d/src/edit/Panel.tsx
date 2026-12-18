import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react'
import type { Point } from '@home-renderer/scene-core'
import type { LengthBasis } from './edits.ts'

const STYLE = `
.hr2d-panel { position: absolute; left: 8px; right: 8px; top: 8px; display: flex; justify-content: center; pointer-events: none;
  font: 14px system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: #1f2937; }
.hr2d-card { pointer-events: auto; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; max-width: 100%; box-sizing: border-box;
  padding: 6px 10px; border-radius: 10px; background: rgb(255 255 255 / .95); box-shadow: 0 1px 6px rgb(0 0 0 / .28); }
.hr2d-card p { margin: 0; }
.hr2d-caption { font-variant-numeric: tabular-nums; font-weight: 600; color: #0f766e; }
.hr2d-status { line-height: 1.35; }
.hr2d-lengths { font-variant-numeric: tabular-nums; font-size: 13px; }
.hr2d-message { flex-basis: 100%; }
.hr2d-message:empty { display: none; }
.hr2d-message[data-error] { color: #b91c1c; font-weight: 600; }
.hr2d-group { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.hr2d-group label { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.hr2d-group input { width: 6em; height: 40px; box-sizing: border-box; padding: 0 8px; border: 1px solid #6b7280; border-radius: 6px;
  font: inherit; font-size: 16px; text-align: right; background: #fff; color: inherit; }
.hr2d-group select { height: 40px; max-width: 10em; box-sizing: border-box; padding: 0 6px; border: 1px solid #6b7280; border-radius: 6px;
  font: inherit; font-size: 16px; background: #fff; color: inherit; }
.hr2d-group input[aria-invalid=true] { border-color: #b91c1c; }
.hr2d-action { min-width: 40px; min-height: 40px; padding: 0 12px; border: 1px solid #9ca3af; border-radius: 6px; background: #fff;
  color: inherit; font: inherit; cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
.hr2d-action:disabled { opacity: .45; cursor: default; }
.hr2d-action[data-main] { background: #2563eb; border-color: #2563eb; color: #fff; }
.hr2d-action[data-danger] { border-color: #b91c1c; color: #b91c1c; }
.hr2d-icon { padding: 0; }
.hr2d-arrows { flex-wrap: nowrap; }
@media (max-width: 480px) { .hr2d-group input { width: 4.6em; } }
/* 좁은 화면: 고르기 전부터 같은 높이의 띠를 차지한다. 고를 때 커지면 방금 누른 요소를 덮는다. */
.hr2d-small { left: 8px; right: 8px; top: 4px; }
.hr2d-small .hr2d-card { position: relative; width: 100%; min-height: 48px; gap: 4px; padding: 3px 4px; }
.hr2d-small :is(.hr2d-tools, .hr2d-group:not(.hr2d-arrows)) { display: contents; }
.hr2d-small .hr2d-text { display: block; flex: 1 1 0; min-width: 0; max-height: 42px; overflow-y: auto; padding: 1px 4px; box-sizing: border-box;
  font-size: 12px; line-height: 13px; word-break: keep-all; overflow-wrap: anywhere; }
.hr2d-small .hr2d-lengths { font-size: inherit; }
/* 자리가 하나뿐이라 가장 급한 것만 보인다. 나머지도 화면 낭독기는 읽는다. */
.hr2d-small .hr2d-unseen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.hr2d-small .hr2d-action { flex: none; padding: 0 6px; font-size: 13px; line-height: 15px; word-break: keep-all; }
.hr2d-small .hr2d-tools .hr2d-action { max-width: 64px; }
.hr2d-small .hr2d-tools .hr2d-action:has(small) { max-width: none; }
.hr2d-small .hr2d-action small { display: block; font-size: 11px; }
.hr2d-small .hr2d-card > .hr2d-action { order: -1; }
.hr2d-small label { gap: 4px; }
.hr2d-small .hr2d-group input { width: 4.6em; }
.hr2d-small select { flex: 1 1 96px; min-width: 0; }
.hr2d-small[data-field] .hr2d-text { order: 1; flex-basis: 100px; }
/* 속성 시트를 펼친 것처럼 낮은 화면: 입력도 한 줄에 담고, 알릴 것이 있을 때만 그 아래에 한 줄을 더한다. */
.hr2d-short { top: 2px; }
.hr2d-short .hr2d-card { min-height: 42px; padding: 1px 4px; gap: 0 3px; }
.hr2d-short .hr2d-text { max-height: 40px; padding: 0 4px; }
.hr2d-short[data-field] .hr2d-text { flex-basis: 100%; max-height: 15px; }
.hr2d-short select { flex: 2 1 44px; min-width: 44px; padding: 0 1px; }
.hr2d-short label { flex: 1 1 76px; min-width: 0; font-size: 13px; }
.hr2d-short .hr2d-group input { flex: 1 1 48px; width: 48px; min-width: 0; max-width: 100px; padding: 0 4px; }
.hr2d-short .hr2d-name { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.hr2d-short .hr2d-arrows { gap: 0; }
/* 시트가 열려 있으면 그림 위에 남기는 것도 그 아래를 누르고 끌 수 있게 한다. */
.hr2d-quiet { top: 2px; }
.hr2d-quiet .hr2d-card { width: auto; min-height: 0; padding: 1px 4px; pointer-events: none; }
.hr2d-quiet .hr2d-text { flex: 0 1 auto; }
.hr2d-quiet[data-empty] .hr2d-card { padding: 0; background: none; box-shadow: none; }
.hr2d-action:focus-visible, .hr2d-group input:focus-visible, .hr2d-group select:focus-visible { outline: 3px solid #2563eb; outline-offset: 1px; }
`

/** 사용자가 적은 길이(mm). 쉼표와 단위는 받아 주고, 숫자가 아니거나 범위를 벗어나면 null이다. */
export function parseLength(text: string): number | null {
  const plain = text.replaceAll(/[,\s]|mm$/gi, '')
  if (!/^\d+(\.\d+)?$/.test(plain)) return null
  const value = Number(plain)
  return value > 0 && value <= 10_000_000 ? value : null
}

export interface PanelAction {
  label: string
  /** 이름 뒤에 붙는 설명. 좁은 화면에서는 이름 아래에 작게 보인다. */
  note?: string | undefined
  onPress(): void
  danger?: boolean
  /** 좁은 화면에서는 '더 보기'를 눌러야 보인다. */
  extra?: boolean
}

export interface LengthField {
  label: string
  text: string
  placeholder: string
  /** 확정하는 버튼의 이름. 없으면 Enter로만 확정한다. */
  submit?: string
  onChange(text: string): void
  onSubmit(): void
  onEscape(): void
  ref: Ref<HTMLInputElement>
  /** 길이를 재는 기준. 고를 것이 없으면 생략한다. */
  basis?: {
    value: LengthBasis
    onChange(value: LengthBasis): void
    /** 기준을 고른 채로 숫자를 치면 길이 입력으로 넘어간다. */
    onDigit(digit: string): void
  } | undefined
}

const bases: Record<LengthBasis, string> = {
  center: '중심선', inner: '안목 (방 안쪽)', left: '안목 (진행 방향 왼쪽)', right: '안목 (진행 방향 오른쪽)',
}

const arrows: { label: string; direction: Point; path: string }[] = [
  { label: '왼쪽으로', direction: { x: -1, y: 0 }, path: 'M15 9H3M8 4L3 9l5 5' },
  { label: '위쪽으로', direction: { x: 0, y: -1 }, path: 'M9 15V3M4 8l5-5 5 5' },
  { label: '아래쪽으로', direction: { x: 0, y: 1 }, path: 'M9 3v12M4 10l5 5 5-5' },
  { label: '오른쪽으로', direction: { x: 1, y: 0 }, path: 'M3 9h12M10 4l5 5-5 5' },
]

/** 안내를 놓을 자리. small은 휴대폰 크기, short는 그중 속성 시트 등으로 낮아진 것이다. */
export type PanelSize = 'wide' | 'small' | 'short'

/**
 * 휴대폰인지는 창의 크기로 본다. 넓은 화면에서 3D와 나란히 놓은 평면도도 휴대폰만큼 좁다.
 * 평면도가 낮을 때 안내가 두 줄(96px)이면 3분의 1을 넘게 덮으므로 한 줄로 줄인다.
 */
export const panelSize = (height: number): PanelSize =>
  !window.matchMedia('(max-width: 800px), (max-width: 1099px) and (max-height: 480px)').matches ? 'wide' : height >= 288 ? 'small' : 'short'

interface Props {
  size: PanelSize
  /** 벽의 길이와 알림만 작게 보여준다. */
  quiet: boolean
  guide: string
  caption: string
  /** 벽의 중심선과 안목 길이 */
  lengths: string | null
  message: { text: string; error: boolean } | null
  field?: LengthField | undefined
  onDirection?: ((direction: Point) => void) | undefined
  actions: readonly PanelAction[]
  finish?: PanelAction | undefined
  /** 덮고 있는 높이(px)가 바뀌면 알린다. */
  onResize(height: number): void
}

/** 도구의 사용법, 지금 치수, 도구에 딸린 입력. 화면 위쪽에 얹는다. */
export function Panel({ size, quiet, guide, caption, lengths, message, field, onDirection, actions, finish, onResize }: Props) {
  const card = useRef<HTMLDivElement>(null)
  const messageId = useId()
  const invalid = field !== undefined && field.text !== '' && parseLength(field.text) === null
  useEffect(() => {
    const observer = new ResizeObserver(() => onResize(card.current?.offsetHeight ?? 0))
    observer.observe(card.current!)
    return () => observer.disconnect()
  }, [])
  const small = size !== 'wide'
  const [more, setMore] = useState(false)
  // 다른 요소를 고르면 다시 접는다.
  useEffect(() => setMore(false), [guide])
  const hidden = small && !more ? actions.filter((a) => a.extra).length : 0
  const visible = hidden > 0 ? actions.filter((a) => !a.extra) : actions
  const tools = small && actions.some((a) => a.extra)
    ? [...visible, { label: more ? '접기' : '더 보기', onPress: () => setMore(!more) }]
    : visible
  const shown = message?.text ? 'message' : caption || lengths ? 'status' : 'guide'
  const textClass = (part: typeof shown) => (!small ? '' : part === shown && !(part === 'guide' && (quiet || (size === 'short' && field))) ? ' hr2d-text' : ' hr2d-unseen')
  return (
    <div className={`hr2d-panel${small ? ' hr2d-small' : ''}${size === 'short' ? ' hr2d-short' : ''}${quiet ? ' hr2d-quiet' : ''}`} data-empty={quiet && shown === 'guide' ? '' : undefined} data-field={field ? '' : undefined}>
      <style href="home-renderer-editor-2d-panel" precedence="default">{STYLE}</style>
      <div ref={card} className="hr2d-card" role="group" aria-label="편집 도구">
        <p className={textClass('guide').trim() || undefined}>{guide}</p>
        {finish && <Action action={finish} main />}
        {/* 위아래로 쌓아도 버튼 한 줄의 높이라서, 안내가 평면도를 더 가리지 않는다. */}
        {(caption || lengths) && (
          <div className={`hr2d-status${textClass('status')}`}>
            {caption && <p className="hr2d-caption" data-part="caption">{caption}</p>}
            {lengths && <p className="hr2d-lengths" data-part="lengths">{lengths}</p>}
          </div>
        )}
        {field && (
          <div className="hr2d-group">
            {field.basis && (
              <select aria-label="치수 기준" title="치수 기준" value={field.basis.value}
                onChange={(e) => field.basis!.onChange(e.target.value as LengthBasis)}
                onKeyDown={(e) => {
                  if (!/^\d$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
                  e.preventDefault()
                  field.basis!.onDigit(e.key)
                }}>
                {Object.entries(bases).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            )}
            <label><span className="hr2d-name">{field.label}</span>
              <input ref={field.ref} value={field.text} placeholder={field.placeholder} inputMode="decimal" autoComplete="off"
                aria-invalid={invalid} aria-describedby={messageId} onChange={(e) => field.onChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter') field.onSubmit()
                  else if (e.key === 'Escape') field.onEscape()
                  else return
                  e.preventDefault()
                  e.stopPropagation()
                }} />
              mm
            </label>
            {field.submit && <Action action={{ label: field.submit, onPress: field.onSubmit }} main />}
            {onDirection && (
              <div className="hr2d-group hr2d-arrows">
                {arrows.map(({ label, direction, path }) => (
                  <button key={label} type="button" className="hr2d-action hr2d-icon" aria-label={`${label} 그리기`} title={`${label} 그리기`}
                    onClick={() => onDirection(direction)}>
                    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"
                      strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {tools.length > 0 && (
          <div className="hr2d-group hr2d-tools">
            {tools.map((action) => <Action key={action.label} action={action} stack={small} />)}
          </div>
        )}
        <p id={messageId} role="status" className={`hr2d-message${textClass('message')}`} data-part="message" data-error={message?.error ? '' : undefined}>
          {message?.text}
        </p>
      </div>
    </div>
  )
}

const Action = ({ action: { label, note, onPress, danger }, main, stack }: { action: PanelAction; main?: boolean; stack?: boolean }) => (
  <button type="button" className="hr2d-action" data-main={main ? '' : undefined} data-danger={danger ? '' : undefined}
    onClick={onPress}>{note && stack ? <>{label}<small>{` ${note}`}</small></> : note ? `${label} ${note}` : label}</button>
)
