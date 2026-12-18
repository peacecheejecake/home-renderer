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

/** 화면 대신 물체를 끄는 조작 하나. 장면을 바꾸는 일은 받는 쪽이 한다. */
export interface ItemDrag {
  /** 문턱(slop)을 넘은 뒤부터 포인터가 움직일 때마다. 처음에는 누른 자리로도 한 번 부른다. */
  move(clientX: number, clientY: number, keys: { shift: boolean; alt: boolean }): void
  /** 손을 뗐다. moved는 문턱을 넘었는지. true를 돌려주면 누르기(tap)로 처리하지 않는다. */
  drop(moved: boolean): boolean
  /** 두 번째 손가락, 포인터 취소, Esc 등으로 그만뒀다. 원래 자리로 돌린다. */
  cancel(): void
  /** 끄는 동안 Shift나 Alt를 누르거나 뗐다. */
  keys(keys: { shift: boolean; alt: boolean }): void
}

interface Actions {
  tap: (clientX: number, clientY: number) => void
  /**
   * 첫 손가락이나 왼쪽 단추로 눌렀을 때 화면 대신 물체를 끌지 정한다. null이면 지금처럼 시점을 움직인다.
   * 이미 선택한 가구만 끌게 해서 시점 회전과 구분한다.
   */
  grab?: (clientX: number, clientY: number, pointerType: string) => ItemDrag | null
  /** 아무것도 누르지 않은 채 마우스가 움직였다. 놓을 자리를 미리 보여줄 때 쓴다. */
  hover?: (clientX: number, clientY: number) => void
  /** 처리했으면 true. 시점 조작보다 먼저 본다. */
  key?: (e: KeyboardEvent) => boolean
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
  let gesture: { start: Pointer; slop: number; moved: boolean; panning: boolean; button: number; item: ItemDrag | null } | null = null
  const keysOf = (e: { shiftKey: boolean; altKey: boolean }) => ({ shift: e.shiftKey, alt: e.altKey })
  /** 끌던 물체를 원래 자리로 돌리고 이 조작은 시점 조작으로 이어 간다. */
  const dropItem = () => {
    const item = gesture?.item
    if (!gesture || !item) return
    gesture.item = null
    item.cancel()
  }

  const down = (e: PointerEvent) => {
    if ((e.target as Element).closest(`[${OVERLAY}]`)) return
    // 마우스의 다른 단추를 이어 눌러도 pointerdown은 다시 오지 않으므로 처음 단추가 조작을 정한다.
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (gesture) {
      gesture.moved = true
      // 두 손가락 조작이 끼어들면 끌던 물체는 제자리로 돌아가고 화면을 움직인다.
      dropItem()
    } else {
      // 선택한 가구를 잡았으면 Shift는 화면 이동이 아니라 방향 고정이다(평면도와 같다).
      const item = e.button === 0 ? actions.grab?.(e.clientX, e.clientY, e.pointerType) ?? null : null
      gesture = {
        start: { x: e.clientX, y: e.clientY },
        slop: e.pointerType === 'mouse' ? SLOP.mouse : SLOP.touch,
        moved: false,
        panning: !item && (e.button !== 0 || e.shiftKey),
        button: e.button,
        item,
      }
    }
    element.focus({ preventScroll: true })
    element.setPointerCapture(e.pointerId)
    // 가운데 단추의 자동 스크롤과 글자 선택을 막는다.
    e.preventDefault()
  }

  const move = (e: PointerEvent) => {
    const pointer = pointers.get(e.pointerId)
    if (!pointer || !gesture) {
      if (pointers.size === 0 && e.pointerType === 'mouse' && !(e.target as Element).closest(`[${OVERLAY}]`)) {
        actions.hover?.(e.clientX, e.clientY)
      }
      return
    }
    const now = { x: e.clientX, y: e.clientY }
    if (!gesture.moved) {
      if (Math.hypot(now.x - gesture.start.x, now.y - gesture.start.y) < gesture.slop) return
      gesture.moved = true
      pointers.set(e.pointerId, now)
      gesture.item?.move(e.clientX, e.clientY, keysOf(e))
      return
    }
    if (gesture.item) {
      pointers.set(e.pointerId, now)
      gesture.item.move(e.clientX, e.clientY, keysOf(e))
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
    const { moved, button, item } = gesture
    gesture = null
    if (item && e.type !== 'pointerup') item.cancel()
    else if (item && item.drop(moved)) return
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
    if (gesture?.item && (e.key === 'Shift' || e.key === 'Alt')) {
      gesture.item.keys(keysOf(e))
      e.preventDefault()
      return
    }
    if (e.target !== element) return
    if (e.code === 'Escape' && gesture?.item) {
      dropItem()
      e.preventDefault()
      return
    }
    if (actions.key?.(e)) {
      e.preventDefault()
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return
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
    if (gesture?.item && (e.key === 'Shift' || e.key === 'Alt')) gesture.item.keys(keysOf(e))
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
    dropItem()
  }
}
