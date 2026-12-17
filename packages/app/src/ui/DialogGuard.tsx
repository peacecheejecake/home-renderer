import type { ReactNode } from 'react'
import { Guard } from './Guard.tsx'
import { notify } from './toasts.tsx'

/** 창 하나가 잘못되면 그 창만 닫고 알린다. */
export const DialogGuard = ({ current, onClose, children }: { /** 지금 띄울 창. 바뀌면 다시 그려 본다. */ current: unknown; onClose(): void; children: ReactNode }) => (
  <Guard what="창" resetKey={current} onFail={() => {
    onClose()
    notify('창을 여는 중에 문제가 생겨 닫았습니다. 편집한 내용은 남아 있습니다.', { error: true })
  }}>{children}</Guard>
)
