import { viewDirection, type Scene, type Selection, type Viewpoint } from '@home-renderer/scene-core'
import { useLayoutEffect, useMemo, useRef } from 'react'
import type { PlanViewport } from './camera.ts'
import { labelSources, placeLabels } from './labels.ts'
import { roomAt, standingPoint, type Destination } from './navigate.ts'
import { Labels, OpenRooms, PlanDrawing, PlanSpace, SelectionDrawing } from './PlanDrawing.tsx'
import { planBounds } from './plan.ts'
import { usePlan } from './usePlan.ts'
import { IconButton, Viewport, type InputHandler } from './Viewport.tsx'

export interface MinimapProps {
  scene: Scene
  levelId: string
  selection: Selection
  /** 현재 시점. 없거나 다른 층이면 위치를 표시하지 않는다. */
  viewpoint: Viewpoint | null
  /**
   * 누른 지점으로 시점을 옮겨 달라고 알린다. 방 이름을 누르면 그 방의 가운데, 벽을 누르면 옆 바닥이다.
   * 시선 방향과 눈높이는 그대로 두면 된다.
   */
  onNavigate(destination: Destination): void
  /** 다른 사람의 3D 시점(M5-11, RT-3). 그 사람의 색으로 위치와 시선 방향을 표시한다. 다른 층의 것은 그리지 않는다. */
  viewers?: readonly MinimapViewer[] | undefined
  fullscreen: boolean
  onFullscreenChange(fullscreen: boolean): void
}

/** 다른 사람(다른 탭) 한 명의 3D 시점. collab의 접속 상태에서 만든다. */
export interface MinimapViewer {
  /** 탭마다 다른 열쇠(collab의 clientId) */
  key: string
  /** 이름. 없으면 '이름 없음' */
  name: string | null
  /** 그 사람의 색(CSS) */
  color: string
  viewpoint: Viewpoint
}

const MARKER = '#dc2626'

/**
 * 시점의 위치와 시선 방향. 화면 밖이면 가장자리에 흐리게 붙여 어느 쪽인지 알린다.
 * other가 있으면 다른 사람의 것이다. 그 사람의 색으로 조금 작게 그리고 이름을 붙인다.
 */
function ViewpointMarker({ viewpoint, view, other }: {
  viewpoint: Viewpoint; view: PlanViewport; other?: { key: string; name: string; color: string }
}) {
  const at = view.toScreen(viewpoint.position)
  const clamp = (n: number, max: number) => Math.max(10, Math.min(max - 10, n))
  const x = clamp(at.x, view.width)
  const y = clamp(at.y, view.height)
  const outside = x !== at.x || y !== at.y
  // 바로 아래를 내려다볼 때도 방향이 남도록 수평으로 놓고 구한다.
  const { x: dx, y: dy } = viewDirection({ heading: viewpoint.heading, pitch: 0 })
  const scale = other ? 0.8 : 1
  const corner = (forward: number, side: number) =>
    `${x + scale * (forward * dx - side * dy)} ${y + scale * (forward * dy + side * dx)}`
  const color = other?.color ?? MARKER
  return (
    <g data-part={other ? 'viewer' : 'viewpoint'} data-viewer={other?.key} role="img"
      aria-label={other ? `${other.name}의 위치` : '현재 위치'} pointerEvents="none" opacity={outside ? 0.55 : 1}>
      <path d={`M${x} ${y}L${corner(26, -15)}A${30 * scale} ${30 * scale} 0 0 1 ${corner(26, 15)}Z`} fill={color} fillOpacity="0.35"
        stroke={color} strokeWidth="1" />
      <circle cx={x} cy={y} r={5.5 * scale} fill={color} stroke="#fff" strokeWidth="2" />
      {other && (
        <text x={x} y={y + 16} textAnchor="middle" fontSize="11" fontWeight="600" fill={color} stroke="#fff" strokeWidth="3"
          paintOrder="stroke">{other.name}</text>
      )}
    </g>
  )
}

export function Minimap({
  scene, levelId, selection, viewpoint, onNavigate, viewers, fullscreen, onFullscreenChange,
}: MinimapProps) {
  const frame = useRef<HTMLDivElement>(null)
  const plan = usePlan(scene, levelId)
  const bounds = useMemo(() => planBounds(plan, null), [plan])
  const size = fullscreen ? 14 : 11.5
  const sources = useMemo(() => labelSources(plan, { size, area: false, bodies: false }), [plan, size])

  // 부모의 transform이나 z-index에 갇히지 않도록 최상위 레이어로 올린다. 지원하지 않으면 fixed로만 덮는다.
  useLayoutEffect(() => {
    const element = frame.current!
    if (!fullscreen || !element.showPopover) return
    element.setAttribute('popover', 'manual')
    element.showPopover()
    return () => element.removeAttribute('popover')
  }, [fullscreen])

  const close = useRef(onFullscreenChange)
  useLayoutEffect(() => {
    close.current = onFullscreenChange
  })
  // 전체 화면 동안에는 가려진 화면으로 키 입력이 가지 않게 포커스를 안에 둔다.
  // Safari처럼 포커스가 어디에도 없을 때도 받을 수 있도록 document에서 듣는다.
  const opener = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const element = frame.current!
    if (!fullscreen) {
      // 정리 함수에서 돌려주면 React가 커밋 뒤에 원래 포커스로 되돌리므로 여기서 한다.
      const back = opener.current
      opener.current = null
      const now = document.activeElement
      // 그사이 앱이 다른 곳으로 옮긴 포커스는 건드리지 않는다.
      const idle = !now || now === document.body || element.contains(now)
      if (idle && (back instanceof HTMLElement || back instanceof SVGElement)) back.focus({ preventScroll: true })
      return
    }
    opener.current ??= document.activeElement
    const stops = () => [...element.querySelectorAll<HTMLElement | SVGElement>('svg[tabindex], button')]
    const canvas = stops()[0]!
    canvas.focus({ preventScroll: true })
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close.current(false)
      } else if (event.key === 'Tab') {
        event.preventDefault()
        const all = stops()
        const index = all.indexOf(document.activeElement as HTMLElement)
        const next = index < 0 ? 0 : index + (event.shiftKey ? -1 : 1)
        all.at(next % all.length)!.focus()
      } else if (!element.contains(document.activeElement)) canvas.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [fullscreen])

  const handler: InputHandler = {
    id: 'navigate',
    cursor: 'pointer',
    onTap: ({ screen, point, view }) => {
      const label = placeLabels(sources, view).find(
        ({ roomId, center, box }) => roomId !== null &&
          Math.abs(screen.x - center.x) * 2 <= box.width && Math.abs(screen.y - center.y) * 2 <= box.height,
      )
      const position = standingPoint(plan, label?.point ?? point)
      onNavigate({ levelId, position, roomId: label?.roomId ?? roomAt(plan, position) })
    },
  }

  return (
    <div ref={frame} role={fullscreen ? 'dialog' : 'group'} aria-modal={fullscreen || undefined} aria-label="미니맵"
      style={fullscreen
        ? { position: 'fixed', inset: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', margin: 0, padding: 0, border: 0, zIndex: 1000 }
        : { width: '100%', height: '100%' }}>
      <Viewport label="미니맵" resetKey={levelId} bounds={bounds} holdBounds={false} handler={handler} compact={!fullscreen}
        hint="방향키 이동, +/- 확대·축소, 0 전체 보기, Enter 시점 이동"
        controls={fullscreen
          ? <IconButton label="전체 화면 닫기" path="M4 4l10 10M14 4L4 14" onClick={() => onFullscreenChange(false)} />
          : <IconButton label="전체 화면" path="M11 2h5v5M16 2l-6 6M7 16H2v-5M2 16l6-6" onClick={() => onFullscreenChange(true)} />}>
        {(view) => (
          <>
            <PlanSpace view={view}>
              <PlanDrawing plan={plan} translucent={false} />
              <SelectionDrawing plan={plan} selection={selection} />
            </PlanSpace>
            <OpenRooms plan={plan} selection={selection} view={view} />
            <Labels labels={placeLabels(sources, view)} selection={selection} />
            {viewers?.filter((v) => v.viewpoint.levelId === levelId).map((v) => (
              <ViewpointMarker key={v.key} viewpoint={v.viewpoint} view={view} other={{ key: v.key, name: v.name ?? '이름 없음', color: v.color }} />
            ))}
            {viewpoint?.levelId === levelId && <ViewpointMarker viewpoint={viewpoint} view={view} />}
          </>
        )}
      </Viewport>
    </div>
  )
}
