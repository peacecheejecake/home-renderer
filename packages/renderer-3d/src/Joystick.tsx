import { useEffect, useState, type PointerEvent } from 'react'
import type { CameraController } from './controller.ts'
import { OVERLAY } from './gestures.ts'

const RADIUS = 52
const KNOB = 44

/** 터치로 걷는 조이스틱. 다른 손가락으로는 계속 둘러볼 수 있다. */
export function Joystick({ controller }: { controller: CameraController }) {
  const [knob, setKnob] = useState({ x: 0, y: 0 })
  const [pointer, setPointer] = useState<number | null>(null)

  const release = () => {
    controller.stick = { x: 0, y: 0 }
    setKnob({ x: 0, y: 0 })
    setPointer(null)
  }
  useEffect(() => () => { controller.stick = { x: 0, y: 0 } }, [controller])

  const follow = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - box.left - box.width / 2) / RADIUS
    const y = (e.clientY - box.top - box.height / 2) / RADIUS
    const scale = 1 / Math.max(1, Math.hypot(x, y))
    controller.stick = { x: x * scale, y: -y * scale }
    setKnob({ x: x * scale * RADIUS, y: y * scale * RADIUS })
    controller.requestFrame()
  }
  const end = (e: PointerEvent) => { if (e.pointerId === pointer) release() }

  return (
    <div
      {...{ [OVERLAY]: '' }}
      // 키보드로도 걸을 수 있어 화면 낭독기에는 알리지 않는다.
      aria-hidden
      data-testid="joystick"
      onPointerDown={(e) => {
        if (pointer !== null) return
        e.currentTarget.setPointerCapture(e.pointerId)
        setPointer(e.pointerId)
        follow(e)
      }}
      onPointerMove={(e) => { if (e.pointerId === pointer) follow(e) }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      style={{
        position: 'absolute', left: 'calc(20px + env(safe-area-inset-left))',
        bottom: 'calc(20px + env(safe-area-inset-bottom))', width: RADIUS * 2, height: RADIUS * 2,
        borderRadius: '50%', background: 'rgb(30 41 59 / 0.28)', border: '2px solid rgb(255 255 255 / 0.75)',
        boxSizing: 'border-box', touchAction: 'none',
      }}
    >
      <div
        style={{
          position: 'absolute', left: '50%', top: '50%', width: KNOB, height: KNOB, borderRadius: '50%',
          background: 'rgb(255 255 255 / 0.9)', boxShadow: '0 1px 4px rgb(0 0 0 / 0.35)', pointerEvents: 'none',
          transform: `translate(calc(-50% + ${knob.x}px), calc(-50% + ${knob.y}px))`,
        }}
      />
    </div>
  )
}
