import type { AxisLock } from '@home-renderer/scene-core'
import type { CSSProperties } from 'react'
import { SELECTED } from './colors.ts'
import { OVERLAY } from './gestures.ts'

interface Props {
  name: string
  lock: AxisLock
  onLock: (lock: AxisLock) => void
  onRotate: () => void
  onDuplicate: () => void
  onRemove: () => void
}

const LOCK_TEXT: Record<'none' | 'x' | 'y', string> = { none: '방향 고정 안 함', x: '가로로만 옮기기', y: '세로로만 옮기기' }
const NEXT_LOCK: Record<'none' | 'x' | 'y', AxisLock> = { none: 'x', x: 'y', y: null }

const button: CSSProperties = {
  minHeight: 44, minWidth: 44, padding: '0 12px', borderRadius: 8, border: '1px solid rgb(0 0 0 / 0.15)',
  background: 'rgb(255 255 255 / 0.94)', color: '#1e293b', font: '14px system-ui, sans-serif', cursor: 'pointer',
  touchAction: 'manipulation',
}

/**
 * 선택한 가구의 버튼. 화면 위에 얹은 것이라(OVERLAY) 누르는 동안 시점이 움직이지 않고,
 * 한 손가락으로 가구를 끄는 동안 다른 손가락으로 방향 고정을 바꿀 수 있다.
 */
export function Toolbar({ name, lock, onLock, onRotate, onDuplicate, onRemove }: Props) {
  const key = lock ?? 'none'
  return (
    <div
      {...{ [OVERLAY]: '' }}
      role="toolbar"
      aria-label={`${name} 편집`}
      style={{ position: 'absolute', left: 12, bottom: 12, display: 'flex', flexWrap: 'wrap', gap: 8, maxWidth: 'calc(100% - 24px)' }}
    >
      <button
        type="button" aria-pressed={lock !== null} onClick={() => onLock(NEXT_LOCK[key])}
        style={{ ...button, ...(lock !== null && { background: SELECTED, color: 'white', borderColor: SELECTED }) }}
      >
        {LOCK_TEXT[key]}
      </button>
      <button type="button" onClick={onRotate} style={button}>90° 돌리기</button>
      <button type="button" onClick={onDuplicate} style={button}>복제</button>
      <button type="button" onClick={onRemove} style={button}>삭제</button>
    </div>
  )
}
