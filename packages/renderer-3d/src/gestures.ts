import type { CameraController } from './controller.ts'

/** 이만큼(px) 움직이기 전까지는 누르기로 본다. 손가락은 가만히 눌러도 흔들린다. */
const SLOP = { mouse: 4, touch: 10 }
/** 조이스틱이나 버튼처럼 화면 위에 얹은 것에서 시작한 조작은 카메라를 움직이지 않는다. */
export const OVERLAY = 'data-renderer-overlay'

const HANDLED_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract',
])

interface Pointer {
  x: number
  y: number
}

interface Actions {
  tap: (clientX: number, clientY: number) => void
  /** 화면 가운데의 요소를 고른다. 키보드만으로도 선택할 수 있어야 한다. */
  tapCenter: () => void
  clear: () => void
}

/** 마우스, 터치, 키보드 조작을 controller에 전한다. 되돌리는 함수를 돌려준다. */
export function attachGestures(element: HTMLElement, controller: CameraController, actions: Actions): () => void {
  const abort = new AbortController()
  const { signal } = abort
  const pointers = new Map<number, Pointer>()
  /** 손을 모두 뗄 때까지 이어지는 조작 하나 */
  let gesture: { start: Pointer; slop: number; moved: boolean; panning: boolean; button: number } | null = null

  const down = (e: PointerEvent) => {
    if ((e.target as Element).closest(`[${OVERLAY}]`)) return
    // 마우스의 다른 단추를 이어 눌러도 pointerdown은 다시 오지 않으므로 처음 단추가 조작을 정한다.
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (gesture) gesture.moved = true
    else {
      gesture = {
        start: { x: e.clientX, y: e.clientY },
        slop: e.pointerType === 'mouse' ? SLOP.mouse : SLOP.touch,
        moved: false,
        panning: e.button !== 0 || e.shiftKey,
        button: e.button,
      }
    }
    element.focus({ preventScroll: true })
    element.setPointerCapture(e.pointerId)
    // 가운데 단추의 자동 스크롤과 글자 선택을 막는다.
    e.preventDefault()
  }

  const move = (e: PointerEvent) => {
    const pointer = pointers.get(e.pointerId)
    if (!pointer || !gesture) return
    const now = { x: e.clientX, y: e.clientY }
    if (!gesture.moved) {
      if (Math.hypot(now.x - gesture.start.x, now.y - gesture.start.y) < gesture.slop) return
      gesture.moved = true
      pointers.set(e.pointerId, now)
      return
    }
    const before = [...pointers.values()].slice(0, 2)
    pointers.set(e.pointerId, now)
    const after = [...pointers.values()].slice(0, 2)
    if (after.length === 1) {
      if (gesture.panning) controller.pan(now.x - pointer.x, now.y - pointer.y)
      else controller.drag(now.x - pointer.x, now.y - pointer.y)
      return
    }
    const center = ([a, b]: Pointer[]) => ({ x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 })
    const spread = ([a, b]: Pointer[]) => Math.max(20, Math.hypot(a!.x - b!.x, a!.y - b!.y))
    controller.pan(center(after).x - center(before).x, center(after).y - center(before).y)
    const ratio = spread(before) / spread(after)
    if (ratio !== 1) {
      if (controller.mode === 'orbit') controller.zoom(ratio)
      else controller.walk(0, (spread(after) - spread(before)) * 6)
    }
  }

  const release = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return
    if (pointers.size > 0 || !gesture) return
    const { moved, button } = gesture
    gesture = null
    if (e.type === 'pointerup' && !moved && button === 0) actions.tap(e.clientX, e.clientY)
  }

  const wheel = (e: WheelEvent) => {
    if ((e.target as Element).closest(`[${OVERLAY}]`)) return
    e.preventDefault()
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : 1
    // 트랙패드로 오므리면 ctrlKey와 함께 작은 값이 온다.
    const amount = Math.max(-400, Math.min(400, e.deltaY * unit * (e.ctrlKey ? 6 : 1)))
    if (controller.mode === 'orbit') controller.zoom(Math.exp(amount * 0.0015))
    else controller.walk(0, -amount * 2)
  }

  const keydown = (e: KeyboardEvent) => {
    if (e.target !== element || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.code === 'Enter' && !e.repeat) actions.tapCenter()
    else if (e.code === 'Escape') actions.clear()
    else if (HANDLED_KEYS.has(e.code)) {
      controller.keys.add(e.code)
      controller.requestFrame()
      if (e.code.startsWith('Shift')) return
    } else return
    e.preventDefault()
  }
  const keyup = (e: KeyboardEvent) => {
    controller.keys.delete(e.code)
    // macOS는 Command를 누른 동안 뗀 키를 알려주지 않는다.
    if (e.key === 'Meta') controller.keys.clear()
  }

  element.addEventListener('pointerdown', down, { signal })
  element.addEventListener('pointermove', move, { signal })
  element.addEventListener('pointerup', release, { signal })
  element.addEventListener('pointercancel', release, { signal })
  element.addEventListener('lostpointercapture', release, { signal })
  element.addEventListener('wheel', wheel, { signal, passive: false })
  element.addEventListener('contextmenu', (e) => e.preventDefault(), { signal })
  // iOS Safari는 touch-action과 별개로 두 손가락 동작에 페이지를 확대한다.
  element.addEventListener('gesturestart', (e) => e.preventDefault(), { signal })
  element.addEventListener('keydown', keydown, { signal })
  element.addEventListener('keyup', keyup, { signal })
  element.addEventListener('blur', () => controller.keys.clear(), { signal })
  return () => {
    abort.abort()
    controller.keys.clear()
  }
}
