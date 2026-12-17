import { useEffect, useRef, useState, type ReactNode } from 'react'

/** 누르면 목록을 펼치는 버튼. 바깥을 누르거나 Esc를 누르면 닫힌다. */
export function Menu({ label, className = '', button, pressed, children }: {
  label: string
  className?: string
  button: ReactNode
  /** 목록에서 고른 것이 지금 쓰이고 있는지 */
  pressed?: boolean
  children(close: () => void): ReactNode
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const close = () => {
    if (list.current?.contains(document.activeElement)) trigger.current?.focus()
    setOpen(false)
  }
  useEffect(() => {
    if (!open) return
    // 내용을 늦게 받으면 옮길 버튼이 아직 없다. 그래도 목록 안에 있어야 Esc로 닫힌다.
    ;(list.current?.querySelector<HTMLElement>('button, input') ?? list.current)?.focus({ preventScroll: true })
    const onDown = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [open])
  return (
    <div ref={root} className={`menu ${className}`}
      onKeyDown={(event) => {
        if (!open) return
        if (event.key === 'Escape') {
          event.stopPropagation()
          event.preventDefault()
          close()
          return
        }
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
        if (!step || event.target instanceof HTMLInputElement) return
        event.preventDefault()
        const items = [...list.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')]
        items.at((items.indexOf(document.activeElement as HTMLElement) + step) % items.length)?.focus()
      }}
      onBlur={(event) => { if (event.relatedTarget && !root.current?.contains(event.relatedTarget)) setOpen(false) }}>
      <button ref={trigger} type="button" className="menu-button" aria-label={label} title={label} aria-expanded={open} aria-pressed={pressed}
        onClick={() => setOpen(!open)}>{button}</button>
      {open && <div ref={list} tabIndex={-1} className="menu-list" role="group" aria-label={label}>{children(close)}</div>}
    </div>
  )
}
