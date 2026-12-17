import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Store } from '../state/store.ts'

/** 열려 있는 창. 맨 위의 창 밖은 눌리지 않으므로 알림은 그 안에 그린다. */
export const openDialogs = new Store<readonly HTMLElement[]>([])

/** 화면 위에 띄우는 창. 브라우저의 dialog를 써서 뒤쪽 화면으로 포커스와 키 입력이 가지 않는다. */
export function Modal({ title, onClose, children, className = '', actions }: {
  title: string
  onClose(): void
  children?: ReactNode
  className?: string
  actions?: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  // 창이 사라지는 것과 같은 때에 목록에서 빠져야 한다. 늦으면 알림이 이미 떨어져 나간 창에 그려진다.
  useLayoutEffect(() => {
    const element = dialog.current!
    if (!element.open) element.showModal()
    openDialogs.set([...openDialogs.get(), element])
    return () => {
      element.close()
      openDialogs.set(openDialogs.get().filter((d) => d !== element))
    }
  }, [])
  return (
    <dialog ref={dialog} className={`modal ${className}`} aria-labelledby={id}
      onCancel={(event) => {
        // 안에 있는 파일 선택 등의 취소가 올라온 것은 창을 닫으라는 뜻이 아니다.
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        onClose()
      }}>
      <h2 id={id}>{title}</h2>
      {children}
      {actions && <div className="modal-actions">{actions}</div>}
    </dialog>
  )
}
