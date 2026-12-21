import { findEntity, type ElementRef, type Emphasis, type EmphasisGhost, type Scene, type Selection } from '@home-renderer/scene-core'
import { createContext, use, useId, useMemo, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import type { Camera as PlanCamera, PlanViewport } from './camera.ts'
import { EmphasisDrawing, EmphasisPatterns, EmphasisPoints } from './Emphasis.tsx'
import { emphasisMarks, ghostPoints } from './emphasis.ts'
import { hitTest } from './hit.ts'
import { bodyLabelSources, labelSources, placeLabels, type LabelSource } from './labels.ts'
import { Labels, OpenRooms, PlanDrawing, PlanSpace as Space, SelectionDrawing, UnderlayLayer } from './PlanDrawing.tsx'
import { elementName, planBounds, type Plan } from './plan.ts'
import { usePlan } from './usePlan.ts'
import { Viewport, type InputEvent, type InputHandler, type ViewportHandle } from './Viewport.tsx'

export interface PlanPointerEvent extends InputEvent {
  /** 이 자리에서 선택될 요소. 좁은 벽이나 문은 손가락 크기를 감안해 찾는다. */
  hit(): ElementRef | null
}

/**
 * 평면도 위에서 포인터와 키보드를 먼저 받는 편집 도구. 그림은 PlanView의 children으로 그린다.
 * 매번 새 객체로 넘겨도 되지만, 같은 도구인 동안에는 id가 같아야 한다.
 * 확대·축소, 두 손가락 조작, 가운데 버튼으로 옮기기는 도구가 있어도 항상 된다.
 */
export interface PlanTool {
  /** 조작 중에 바뀌면 그 조작을 onPointerCancel로 끝낸다. */
  id: string
  cursor?: string | undefined
  /**
   * 왼쪽 버튼이나 첫 손가락을 눌렀을 때. true를 돌려주면 놓을 때까지의 움직임을 이 도구가 받고,
   * 화면은 움직이지 않으며 선택도 바뀌지 않는다. 그 외에는 끌면 화면이 움직이고 제자리에서 떼면 onTap이 온다.
   */
  onPointerDown?(event: PlanPointerEvent): boolean | void
  /** onPointerDown에서 잡은 끌기의 움직임, 그리고 누르지 않은 커서의 움직임 */
  onPointerMove?(event: PlanPointerEvent): void
  /** 잡은 끌기를 끝냈을 때 */
  onPointerUp?(event: PlanPointerEvent): void
  /** 잡은 끌기가 취소됐을 때. 두 번째 손가락이 닿으면 화면 조작으로 바뀌면서 취소된다. */
  onPointerCancel?(): void
  /** 커서가 화면을 벗어났을 때 */
  onPointerLeave?(): void
  /** 끌지 않고 눌렀다 뗐을 때, 또는 키보드로 십자 표시를 눌렀을 때. true를 돌려주면 선택이 바뀌지 않는다. */
  onTap?(event: PlanPointerEvent): boolean | void
  /** true를 돌려주면 화면의 기본 키 동작을 막는다. */
  onKeyDown?(event: KeyboardEvent): boolean | void
}

export interface PlanViewProps {
  scene: Scene
  levelId: string
  selection: Selection
  /** 요소를 누르면 그 요소, 빈 곳을 누르면 null */
  onSelect(selection: Selection): void
  /** 평면도 배경 이미지의 주소. 아직 없으면 null이나 undefined를 돌려준다. */
  underlayUrl?: ((imageId: string) => string | null | undefined) | undefined
  /** 평면도 배경의 투명도. 0은 보이지 않음, 1은 불투명 */
  underlayOpacity?: number | undefined
  tool?: PlanTool | null | undefined
  /** 맨 위에 얹을 SVG. 화면 좌표(px)로 그리며 usePlanViewport와 PlanSpace를 쓸 수 있다. */
  children?: ReactNode
  /** 키보드로 들어왔을 때 보여줄 사용법. 도구가 키를 다르게 쓰면 바꾼다. */
  hint?: string | undefined
  /** 화면 위쪽을 덮는 것이 있을 때, 전체 보기에서 비워 둘 높이(px) */
  insetTop?: number | undefined
  /** 주면 높이만 바뀔 때 그림을 위쪽 기준으로 제자리에 둔다. 더 올릴 거리(px)를 돌려준다. */
  settle?: ((view: PlanViewport) => number) | undefined
  /** 확대·축소 버튼 옆에 더할 버튼 */
  controls?: ReactNode
  /**
   * 방 이름표의 자리를 다시 구하지 않고 직전 것을 쓴다. 물체를 끄는 동안 켠다. 방 이름표는 가구를 피해 자리를 찾느라
   * 가구 100개에서 한 프레임을 넘기므로(M2-7 리뷰) 매 프레임 구하지 않는다. 물체의 이름표는 그대로 따라 움직인다.
   */
  holdRoomLabels?: boolean | undefined
  /**
   * 지금 장면의 요소를 읽기 전용으로 강조한다(비교의 추가·변경·이동, 인식의 신뢰도 낮음). 장면은 바뀌지 않으며
   * 누르기와 편집은 아래 요소에 그대로 간다. 다른 층의 요소나 장면에 없는 요소는 그리지 않는다.
   */
  emphasis?: readonly Emphasis[] | undefined
  /**
   * 지금 장면에 없는 요소(지워진 것, 옮기기 전 자리)를 유령으로 그린다. 고를 수 없고 편집 도구도 잡지 않는다.
   * 문·창은 같은 목록에 그 벽의 옛 모습이 있으면 그 위에, 없으면 지금 벽 위에 그린다.
   */
  ghosts?: readonly EmphasisGhost[] | undefined
  /**
   * 밖에서 맞추는 확대·이동. 두 평면도가 시점을 함께 쓸 때(나란히 비교) 한쪽의 onCameraChange를 양쪽의 camera로 넘긴다.
   * 받은 값으로 옮길 때는 onCameraChange를 부르지 않는다. 층을 바꾸면 각자 전체 보기로 돌아간다.
   */
  camera?: PlanCamera | null | undefined
  onCameraChange?: ((camera: PlanCamera) => void) | undefined
  ref?: Ref<ViewportHandle> | undefined
}

const ViewContext = createContext<PlanViewport | null>(null)
/** 배경과 요소를 그린 그룹의 id. 돋보기가 같은 그림을 다시 쓴다. */
export const DrawingIdContext = createContext('')
/** 지금 그린 평면도. children이 같은 기하(벽 조각, 방 영역)를 다시 구하지 않게 한다(접속 상태의 선택 표시). */
export const PlanContext = createContext<Plan | null>(null)

/** PlanView의 children에서 현재 화면과 평면 사이의 변환을 읽는다. 확대하거나 옮기면 다시 그려진다. */
export function usePlanViewport(): PlanViewport {
  const view = use(ViewContext)
  if (!view) throw new Error('usePlanViewport는 PlanView의 children 안에서만 쓸 수 있습니다')
  return view
}

/** PlanView의 children에서 평면 좌표(mm)로 그릴 때 감싼다. 선 굵기는 vectorEffect로 유지한다. */
export const PlanSpace = ({ children }: { children: ReactNode }) => (
  <Space view={usePlanViewport()}>{children}</Space>
)

const LABEL_SIZE = 13

/** 커서와 손가락이 닿은 것으로 보는 반지름(px) */
const REACH = { mouse: 6, pen: 6, touch: 10, keyboard: 6 }

export function PlanView({
  scene, levelId, selection, onSelect, underlayUrl, underlayOpacity = 0.5, tool, children, ref, insetTop, settle, controls, holdRoomLabels = false,
  emphasis, ghosts, camera, onCameraChange,
  hint = '방향키 이동, +/- 확대·축소, 0 전체 보기, Enter 선택, Esc 선택 해제',
}: PlanViewProps) {
  const plan = usePlan(scene, levelId)
  const heldRooms = useRef<{ levelId: string; sources: LabelSource[] } | null>(null)
  const roomSources = useMemo(() => {
    const held = heldRooms.current
    return holdRoomLabels && held && held.levelId === levelId ? held.sources : labelSources(plan, { size: LABEL_SIZE, area: true, bodies: false })
  }, [plan, holdRoomLabels, levelId])
  heldRooms.current = { levelId, sources: roomSources }
  const bodySources = useMemo(() => bodyLabelSources(plan, LABEL_SIZE), [plan])
  const sources = useMemo(() => [...roomSources, ...bodySources], [roomSources, bodySources])

  const underlay = findEntity(scene, 'levels', levelId)?.underlay
  const url = underlay && underlayOpacity > 0 ? underlayUrl?.(underlay.imageId) : null
  const shown = underlay && url ? underlay : null
  const marks = useMemo(() => emphasisMarks(plan, scene, levelId, emphasis, ghosts), [plan, scene.walls, levelId, emphasis, ghosts])
  // 지워진 요소도 전체 보기에 들어오게 한다.
  const ghostBounds = useMemo(() => ghostPoints(marks), [marks])
  const bounds = useMemo(() => planBounds(plan, shown, ghostBounds), [plan, shown, ghostBounds])

  const extend = (event: InputEvent): PlanPointerEvent => ({
    ...event,
    hit: () => hitTest(plan, event.point, REACH[event.pointerType] / event.view.scale),
  })
  const handler: InputHandler = {
    id: tool?.id ?? '',
    cursor: tool?.cursor,
    onDown: (event) => tool?.onPointerDown?.(extend(event)) === true,
    onMove: (event) => tool?.onPointerMove?.(extend(event)),
    onUp: (event) => tool?.onPointerUp?.(extend(event)),
    onCancel: () => tool?.onPointerCancel?.(),
    onLeave: () => tool?.onPointerLeave?.(),
    onTap: (event) => {
      const extended = extend(event)
      if (tool?.onTap?.(extended) !== true) onSelect(extended.hit())
    },
    onKeyDown: (event, dragging) => {
      if (tool?.onKeyDown?.(event) === true) return true
      if (event.key !== 'Escape' || !selection || dragging) return false
      onSelect(null)
      return true
    },
  }
  const name = selection && elementName(scene, selection)
  const drawingId = useId()
  // 무늬의 id는 url(#...) 안에 쓰므로 useId의 특수 문자를 뺀다. 두 평면도를 나란히 띄워도 겹치지 않는다.
  const patternPrefix = `hr2d-pattern-${useId().replace(/[^\w-]/g, '')}`

  return (
    <Viewport ref={ref} label="평면도" resetKey={levelId} bounds={bounds} holdBounds handler={handler}
      status={name ? `선택: ${name}` : ''}
      hint={hint} settle={settle} controls={controls} camera={camera} onCameraChange={onCameraChange} {...(insetTop !== undefined && { insetTop })}>
      {(view) => (
        <>
          <EmphasisPatterns prefix={patternPrefix} marks={marks} scale={view.scale} />
          <Space view={view} id={drawingId}>
            {shown && <UnderlayLayer underlay={shown} url={url!} opacity={Math.min(1, underlayOpacity)} />}
            <PlanDrawing plan={plan} translucent={shown !== null} />
            <EmphasisDrawing marks={marks} prefix={patternPrefix} />
            <SelectionDrawing plan={plan} selection={selection} />
          </Space>
          <OpenRooms plan={plan} selection={selection} view={view} />
          <EmphasisPoints marks={marks} view={view} />
          <Labels labels={placeLabels(sources, view)} selection={selection} />
          <ViewContext value={view}><DrawingIdContext value={drawingId}><PlanContext value={plan}>{children}</PlanContext></DrawingIdContext></ViewContext>
        </>
      )}
    </Viewport>
  )
}
