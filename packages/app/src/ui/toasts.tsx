import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Store, useStore } from '../state/store.ts'
import { errorMessage } from '../state/errors.ts'
import { Guard } from './Guard.tsx'
import { Icon } from './icons.tsx'
import { openDialogs } from './Modal.tsx'

interface Toast {
  id: number
  text: string
  error: boolean
  action?: { label: string; run(): void }
}

const toasts = new Store<readonly Toast[]>([])
let next = 0
const remove = (id: number) => toasts.set(toasts.get().filter((t) => t.id !== id))

export function notify(text: string, options: { error?: boolean; action?: Toast['action'] } = {}) {
  const id = next++
  toasts.set([...toasts.get().slice(-2), { id, text, error: options.error ?? false, ...(options.action && { action: options.action }) }])
  setTimeout(() => remove(id), options.error ? 12_000 : 6_000)
}
export const notifyError = (error: unknown) => notify(errorMessage(error), { error: true })

/** 알림을 그리지 못하면 그 알림만 포기한다. 목록이 바뀌면 다시 그려 본다. */
export function Notices() {
  const list = useStore(toasts)
  return <Guard what="알림" resetKey={list} onFail={() => {}}><Toasts list={list} /></Guard>
}

function Toasts({ list }: { list: readonly Toast[] }) {
  const parent = useStore(openDialogs).at(-1) ?? document.body
  const root = useRef<HTMLDivElement>(null)
  // dialog의 내용과 화면보다 위에 그리고, dialog의 크기에 잘리지 않게 맨 위 레이어에 올린다.
  useLayoutEffect(() => {
    const element = root.current!
    // 창이 닫히는 순간에는 그 안에 있던 알림도 떨어져 나가 있다. 곧 새 자리에 다시 그려지며 이 함수가 또 불린다.
    if (!element.showPopover || !element.isConnected) return
    if (element.matches(':popover-open')) element.hidePopover()
    if (list.length > 0) element.showPopover()
  }, [list, parent])
  return createPortal(
    <div ref={root} className="toasts" role="status" popover="manual">
      {list.map(({ id, text, error, action }) => (
        <div key={id} className="toast" data-error={error || undefined}>
          <span>{text}</span>
          {action && <button type="button" onClick={() => { remove(id); action.run() }}>{action.label}</button>}
          <button type="button" className="icon" aria-label="알림 닫기" onClick={() => remove(id)}><Icon name="close" size={16} /></button>
        </div>
      ))}
    </div>,
    parent,
  )
}
