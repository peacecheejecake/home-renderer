import type { Point } from '@home-renderer/scene-core'
import {
  useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent,
  type ReactNode, type Ref,
} from 'react'
import {
  createViewport, fitCamera, moveAndZoom, type Bounds, type Camera, type PlanViewport, type ScreenSize,
} from './camera.ts'

export interface InputEvent {
  /** 화면 좌표와 평면 좌표. 둘 다 반올림하지 않은 값이다. */
  screen: Point
  point: Point
  /** 이 입력을 처리하는 시점의 변환 */
  view: PlanViewport
  /** keyboard는 화면 가운데의 십자 표시에서 누른 것이다. */
  pointerType: 'mouse' | 'touch' | 'pen' | 'keyboard'
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}

/** 끌기를 가로채거나 누름을 처리하는 쪽. 없으면 끌기는 이동이다. */
export interface InputHandler {
  id: string
  cursor?: string | undefined
  onDown?(event: InputEvent): boolean
  onMove?(event: InputEvent): void
  onUp?(event: InputEvent): void
  onCancel?(): void
  onLeave?(): void
  onTap?(event: InputEvent): void
  /** dragging은 포인터를 누르고 있는 중인지다. */
  onKeyDown?(event: KeyboardEvent, dragging: boolean): boolean
}

export interface ViewportHandle {
  /** 전체 보기 */
  fitAll(): void
  /** 화면 가운데를 기준으로 확대·축소한다. 1보다 크면 확대다. */
  zoomBy(factor: number): void
  /** 현재 변환. 아직 화면 크기를 모르면 null이다. */
  getView(): PlanViewport | null
}

interface Props {
  label: string
  /** 키보드로 쓰는 방법. 키보드로 들어왔을 때 보여준다. */
  hint: string
  /** 바뀌면 전체 보기로 돌아간다. */
  resetKey: string
  bounds: Bounds | null
  /**
   * 처음 맞춘 범위를 유지할지. 편집 화면은 그리는 동안 움직이면 안 되므로 유지하고,
   * 미니맵은 사용자가 옮기기 전까지 내용을 따라간다.
   */
  holdBounds: boolean
  handler: InputHandler
  compact?: boolean
  /** 전체 보기에서 비워 둘 위쪽 높이(px) */
  insetTop?: number
  /**
   * 주면 높이만 바뀔 때 가운데가 아니라 위쪽을 기준으로 그림을 제자리에 둔다. 아래에서 시트가 올라와도 보던 곳이 움직이지 않는다.
   * 그 자리에서 꼭 보여야 할 것이 가려지면 그림을 위로 올릴 거리(px, 내리려면 음수)를 돌려준다.
   */
  settle?: ((view: PlanViewport) => number) | undefined
  controls?: ReactNode
  /** 화면 낭독기에 알릴 현재 상태 */
  status?: string
  /**
   * 밖에서 맞추는 카메라. 두 화면이 확대·이동을 함께 쓸 때 준다(나란히 비교). undefined면 이 화면만의 카메라다.
   * 처음 그릴 때 값이 있으면 그 카메라에서 시작하고, 값이 바뀌면 그리로 옮긴다. 이때는 onCameraChange를 부르지 않는다(되울림 없음).
   * null은 아직 정하지 않음이다. resetKey가 바뀌면 전체 보기로 돌아간다(받은 값이 그대로면 따라가지 않는다).
   */
  camera?: Camera | null | undefined
  /** 사용자가 옮기거나 확대했거나 전체 보기를 눌렀다. 받은 값을 그대로 camera로 돌려줘도 된다. */
  onCameraChange?: ((camera: Camera) => void) | undefined
  ref?: Ref<ViewportHandle> | undefined
  children: (view: PlanViewport) => ReactNode
}

interface ViewState {
  key: string
  /** 사용자가 움직이기 전에는 null이고 전체 보기를 유지한다. */
  camera: Camera | null
  bounds: Bounds | null
}

type Gesture =
  | { mode: 'idle' | 'pan' | 'pinch' | 'handler' | 'ignore' }
  | { mode: 'press'; start: Point; tap: boolean }

/** 누르는 동안 이만큼(px) 움직이면 끌기로 본다. 손가락은 흔들림이 크다. */
const DRAG_THRESHOLD = { mouse: 4, pen: 6, touch: 10 }
const ZOOM_STEP = 1.4
const PAN_STEP = 60

const STYLE = `
.hr2d-canvas { display: block; width: 100%; height: 100%; outline: none; touch-action: none;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
.hr2d-canvas:focus-visible { box-shadow: inset 0 0 0 3px #2563eb; }
.hr2d-button { display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border: 0; border-radius: 8px;
  background: #fff; color: #1f2937; box-shadow: 0 1px 3px rgb(0 0 0 / .3); cursor: pointer; touch-action: manipulation;
  -webkit-tap-highlight-color: transparent; }
.hr2d-compact .hr2d-button { width: 32px; height: 32px; border-radius: 6px; }
.hr2d-button:active { background: #e5e7eb; }
@media (hover: hover) { .hr2d-button:hover { background: #f3f4f6; } }
.hr2d-button[aria-pressed=true] { background: #2563eb; color: #fff; }
.hr2d-button:focus-visible { outline: 3px solid #2563eb; outline-offset: 1px; }
`

export function IconButton({ label, path, onClick, pressed }: { label: string; path: string; onClick: () => void; pressed?: boolean }) {
  return (
    <button type="button" className="hr2d-button" aria-label={label} title={label} aria-pressed={pressed}
      onClick={(event) => {
        // Safari는 버튼을 눌러도 포커스를 주지 않아, 이어지는 키 입력이 갈 곳을 잃는다.
        event.currentTarget.focus({ preventScroll: true })
        onClick()
      }}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={path} />
      </svg>
    </button>
  )
}

/** 확대·축소·이동과 포인터, 키보드 입력을 맡는 SVG 화면. 평면도와 미니맵이 함께 쓴다. */
export function Viewport({
  label, hint, resetKey, bounds, holdBounds, handler, compact = false, insetTop = 0, settle, controls, status, camera: shared, onCameraChange, ref, children,
}: Props) {
  const root = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const hintId = useId()
  const [size, setSize] = useState<ScreenSize | null>(null)
  const [keyboard, setKeyboard] = useState(false)
  const [panning, setPanning] = useState(false)
  // 함께 쓰는 카메라가 이미 있으면 그 자리에서 시작한다(휴대폰에서 이전·이후를 바꾸며 다시 그릴 때).
  const [stored, setState] = useState<ViewState>({ key: resetKey, camera: shared ?? null, bounds: null })

  let state = stored
  if (state.key !== resetKey) state = { key: resetKey, camera: null, bounds: null }
  // 내용이 생긴 뒤에 처음 그릴 때의 범위를 잡아 둔다.
  if (holdBounds && size && !state.camera && !state.bounds && bounds) state = { ...state, bounds }
  // 밖에서 준 카메라가 바뀌었으면 그리로 옮긴다. 같은 값을 다시 받으면(내가 알린 것) 아무것도 하지 않는다.
  const followed = useRef(shared)
  if (shared !== followed.current) {
    followed.current = shared
    if (shared && shared !== state.camera) state = { ...state, camera: shared }
  }
  if (state !== stored) setState(state)

  // 작은 화면에서는 아래쪽 버튼 줄이 그림을 가리지 않게 한다.
  const reserved = compact ? 40 : 0
  const fitted = (holdBounds ? state.bounds : null) ?? bounds
  const camera = size && (state.camera ?? fitCamera(fitted, size, reserved, insetTop))
  const view = camera && createViewport(camera, size)

  // 한 번 그리기 전에 입력이 여러 번 들어올 수 있으므로 최신 값은 ref로 이어서 계산한다.
  const live = useRef({ camera, size, bounds, handler, resetKey, reserved, insetTop, settle, onCameraChange })
  const gesture = useRef<Gesture>({ mode: 'idle' })
  const pointers = useRef(new Map<number, Point>())
  /** 화면 아래쪽 가장자리의 자리(페이지의 px) */
  const lastEdge = useRef(0)
  /** settle이 옮긴 결과와 거리. 그 뒤로 화면을 움직이지 않았으면 다음에 크기가 바뀔 때 되돌린다. */
  const settled = useRef<{ camera: Camera; lift: number } | null>(null)

  // 조작 중에 도구가 바뀌거나 화면이 사라지면 하던 조작을 취소한다. live가 새 값으로 바뀌기 전에 실행된다.
  useLayoutEffect(
    () => () => {
      if (gesture.current.mode === 'handler') live.current.handler.onCancel?.()
      if (gesture.current.mode !== 'idle') gesture.current = { mode: 'ignore' }
    },
    [handler.id, resetKey],
  )
  /** 사용자가 화면이나 요소에 손을 대어 전체 보기를 벗어났는지 */
  const held = useRef(false)
  useLayoutEffect(() => {
    held.current = state.camera !== null
    live.current = { camera, size, bounds, handler, resetKey, reserved, insetTop, settle, onCameraChange }
  })

  const holdTop = (next: ScreenSize) => {
    const { size, camera, settle } = live.current
    const edge = root.current!.getBoundingClientRect().bottom
    // 위쪽에서 안내가 나타나거나 사라진 것이면 아래쪽 가장자리가 그대로다. 그때는 아래쪽을 기준으로 해야 그림이 제자리다.
    const fromTop = Math.abs(edge - lastEdge.current) < 1
    lastEdge.current = edge
    // 손대기 전에는 전체 보기가 새 크기에 맞춘다.
    if (!size || !camera || !settle || !held.current || size.width !== next.width || size.height === next.height) return
    const back = settled.current?.camera === camera ? settled.current.lift : 0
    const down = (px: number, from: Camera): Camera => ({ ...from, center: { x: from.center.x, y: from.center.y + px / from.scale } })
    const anchored = down(((next.height - size.height) / 2) * (fromTop ? -1 : 1) - back, camera)
    const lift = settle(createViewport(anchored, next))
    const moved = down(lift, anchored)
    settled.current = { camera: moved, lift }
    live.current.size = next
    setCamera(moved)
  }

  useLayoutEffect(() => {
    const element = root.current!
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element
      // 숨겨져 있는 동안에는 이전 크기를 그대로 둔다.
      if (width > 0 && height > 0) {
        holdTop({ width, height })
        setSize((old) => (old?.width === width && old.height === height ? old : { width, height }))
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const setCamera = (next: Camera) => {
    const changed = live.current.camera !== next
    live.current.camera = next
    setState((old) => ({ ...old, camera: next }))
    if (changed) live.current.onCameraChange?.(next)
  }
  const transform = (from: Point, to: Point, factor = 1) => {
    const { camera, size, bounds } = live.current
    if (camera && size) setCamera(moveAndZoom(camera, size, from, to, factor, bounds))
  }
  const center = (): Point => {
    const { width, height } = live.current.size ?? { width: 0, height: 0 }
    return { x: width / 2, y: height / 2 }
  }
  const zoomBy = (factor: number) => transform(center(), center(), factor)
  const currentView = () => {
    const { camera, size } = live.current
    return camera && size && createViewport(camera, size)
  }
  const fitAll = () => {
    const { bounds, size, resetKey } = live.current
    if (size) live.current.camera = fitCamera(bounds, size, live.current.reserved, live.current.insetTop)
    setState({ key: resetKey, camera: null, bounds })
    // 함께 쓰는 화면은 이 화면의 전체 보기 카메라로 맞춘다. 돌려받으면 그 카메라에 머문다.
    if (live.current.camera) live.current.onCameraChange?.(live.current.camera)
  }
  useImperativeHandle(ref, () => ({ fitAll, zoomBy, getView: currentView }), [])

  const toScreen = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const rect = svg.current!.getBoundingClientRect()
    const { width, height } = live.current.size!
    // 상위 요소가 CSS transform으로 확대되어 있어도 맞도록 비율을 반영한다.
    return {
      x: ((clientX - rect.left) * width) / rect.width,
      y: ((clientY - rect.top) * height) / rect.height,
    }
  }
  const inputEvent = (
    screen: Point, pointerType: string,
    { shiftKey, altKey, ctrlKey, metaKey }: Pick<MouseEvent, 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>,
  ): InputEvent => {
    const view = currentView()!
    return {
      screen, point: view.toPlan(screen), view, pointerType: (pointerType || 'mouse') as InputEvent['pointerType'],
      shiftKey, altKey, ctrlKey, metaKey,
    }
  }

  useLayoutEffect(() => {
    const element = root.current!
    // React의 onWheel은 passive라서 페이지 스크롤을 막을 수 없다.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      if (!live.current.size) return
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1
      // 트랙패드에서 두 손가락을 벌리면 ctrlKey와 함께 작은 값이 온다.
      const amount = event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.002)
      const at = toScreen(event)
      transform(at, at, Math.exp(-Math.max(-0.5, Math.min(0.5, amount))))
    }
    // Safari는 트랙패드로 벌리는 동작을 wheel이 아닌 자체 이벤트로 보낸다. 터치에서는 포인터 이벤트와 겹친다.
    let last = 1
    const onGesture = (event: Event) => {
      event.preventDefault()
      const { scale, clientX, clientY } = event as Event & { scale: number; clientX: number; clientY: number }
      if (event.type === 'gesturechange' && pointers.current.size === 0 && live.current.size) {
        const at = toScreen({ clientX, clientY })
        transform(at, at, scale / last)
      }
      last = scale
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    element.addEventListener('gesturestart', onGesture)
    element.addEventListener('gesturechange', onGesture)
    return () => {
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('gesturestart', onGesture)
      element.removeEventListener('gesturechange', onGesture)
    }
  }, [])

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    setKeyboard(false)
    if (event.button > 1 || !live.current.camera) return
    // 가운데 버튼의 자동 스크롤을 막는다.
    if (event.button === 1) event.preventDefault()
    const screen = toScreen(event)
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, screen)
    // 편집을 시작했으면 화면 크기가 바뀌어도 전체 보기로 돌아가지 않는다.
    if (holdBounds) setCamera(live.current.camera)
    if (pointers.current.size === 1) {
      const primary = event.button === 0
      const taken = primary && handler.onDown?.(inputEvent(screen, event.pointerType, event))
      gesture.current = taken ? { mode: 'handler' } : { mode: 'press', start: screen, tap: primary }
    } else if (gesture.current.mode !== 'ignore') {
      if (gesture.current.mode === 'handler') handler.onCancel?.()
      gesture.current = { mode: 'pinch' }
    }
  }

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!live.current.camera) return
    const screen = toScreen(event)
    const previous = pointers.current.get(event.pointerId)
    if (!previous) {
      if (pointers.current.size === 0) handler.onMove?.(inputEvent(screen, event.pointerType, event))
      return
    }
    const [first, second] = pointers.current.values()
    pointers.current.set(event.pointerId, screen)
    const now = gesture.current
    if (now.mode === 'handler') {
      handler.onMove?.(inputEvent(screen, event.pointerType, event))
    } else if (now.mode === 'press') {
      const moved = Math.hypot(screen.x - now.start.x, screen.y - now.start.y)
      if (moved <= (DRAG_THRESHOLD[event.pointerType as 'mouse'] ?? DRAG_THRESHOLD.mouse)) return
      gesture.current = { mode: 'pan' }
      setPanning(true)
      transform(now.start, screen)
    } else if (now.mode === 'pan') {
      transform(previous, screen)
    } else if (now.mode === 'pinch' && first && second) {
      const [a, b] = pointers.current.values() as Iterable<Point> as [Point, Point]
      const middle = (p: Point, q: Point) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 })
      const spread = (p: Point, q: Point) => Math.max(1, Math.hypot(p.x - q.x, p.y - q.y))
      transform(middle(first, second), middle(a, b), spread(a, b) / spread(first, second))
    }
  }

  const release = (event: PointerEvent<SVGSVGElement>, cancelled: boolean) => {
    if (!pointers.current.delete(event.pointerId)) return
    const now = gesture.current
    const left = pointers.current.size
    if (left === 0) gesture.current = { mode: 'idle' }
    else if (now.mode === 'pinch' && left === 1) gesture.current = { mode: 'pan' }
    if (left === 0) setPanning(false)
    if (now.mode === 'handler') {
      if (cancelled) handler.onCancel?.()
      else handler.onUp?.(inputEvent(toScreen(event), event.pointerType, event))
    } else if (now.mode === 'press' && now.tap && !cancelled) {
      handler.onTap?.(inputEvent(toScreen(event), event.pointerType, event))
    }
  }

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    setKeyboard(true)
    if (!live.current.camera) return
    const dragging = pointers.current.size > 0
    if (handler.onKeyDown?.(event, dragging)) return event.preventDefault()
    // 끄는 동안에는 포인터만 화면과 도구를 움직인다. 화면 가운데의 좌표가 섞이면 그리던 것이 튄다.
    if (dragging) return
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const middle = center()
    const step = event.shiftKey ? PAN_STEP / 6 : PAN_STEP
    const pan = (x: number, y: number) => () => transform(middle, { x: middle.x - x, y: middle.y - y })
    const actions: Record<string, () => void> = {
      ArrowLeft: pan(-step, 0), ArrowRight: pan(step, 0), ArrowUp: pan(0, -step), ArrowDown: pan(0, step),
      '+': () => zoomBy(ZOOM_STEP), '=': () => zoomBy(ZOOM_STEP), '-': () => zoomBy(1 / ZOOM_STEP), _: () => zoomBy(1 / ZOOM_STEP),
      '0': fitAll, Home: fitAll,
    }
    const action = actions[event.key]
    if (action) {
      event.preventDefault()
      action()
      handler.onMove?.(inputEvent(middle, 'keyboard', event))
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (!event.repeat) handler.onTap?.(inputEvent(middle, 'keyboard', event))
    }
  }

  return (
    <div ref={root} className={compact ? 'hr2d-compact' : undefined}
      style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', background: '#fff' }}>
      <style href="home-renderer-editor-2d" precedence="default">{STYLE}</style>
      <svg ref={svg} className="hr2d-canvas" tabIndex={0} role="application" aria-label={label} aria-describedby={hintId}
        style={{ cursor: panning ? 'grabbing' : (handler.cursor ?? 'default') }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={(e) => release(e, false)} onPointerCancel={(e) => release(e, true)}
        onLostPointerCapture={(e) => release(e, true)} onPointerLeave={() => handler.onLeave?.()}
        onKeyDown={onKeyDown} onBlur={() => setKeyboard(false)}
        onFocus={(e) => { if (e.target === e.currentTarget && e.currentTarget.matches(':focus-visible')) setKeyboard(true) }}>
        {view && children(view)}
        {view && keyboard && (
          <path data-part="crosshair" d={`M${view.width / 2 - 11} ${view.height / 2}h22M${view.width / 2} ${view.height / 2 - 11}v22`}
            stroke="#dc2626" strokeWidth="2" pointerEvents="none" />
        )}
      </svg>
      {status !== undefined && (
        <div role="status" style={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>
          {status}
        </div>
      )}
      <div id={hintId} hidden={!keyboard} style={{
        position: 'absolute', left: 8, top: 'var(--hr2d-hint-top, 8px)', maxWidth: 'calc(100% - 16px)', boxSizing: 'border-box', padding: '4px 8px',
        borderRadius: 6, background: 'rgb(31 41 55 / .9)', color: '#fff', fontSize: compact ? 11 : 13, pointerEvents: 'none',
      }}>{hint}</div>
      <div style={{
        position: 'absolute', display: 'flex', flexDirection: compact ? 'row' : 'column', gap: compact ? 4 : 8,
        right: 'max(8px, env(safe-area-inset-right))', bottom: 'max(8px, env(safe-area-inset-bottom))',
      }}>
        <IconButton label="확대" path="M9 3v12M3 9h12" onClick={() => zoomBy(ZOOM_STEP)} />
        <IconButton label="축소" path="M3 9h12" onClick={() => zoomBy(1 / ZOOM_STEP)} />
        <IconButton label="전체 보기" path="M2 6V2h4M12 2h4v4M16 12v4h-4M6 16H2v-4M6 6h6v6H6z" onClick={fitAll} />
        {controls}
      </div>
    </div>
  )
}
