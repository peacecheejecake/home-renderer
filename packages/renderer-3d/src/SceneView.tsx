import type { Change, Emphasis, EmphasisGhost, Scene, Selection, Viewpoint } from '@home-renderer/scene-core'
import { Canvas } from '@react-three/fiber'
import {
  Component, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type ReactNode, type Ref,
} from 'react'
import type { BodyGhost, EditInfo, EditorSnapSettings, MovingBody, SceneTool } from './arrange.ts'
import { Guides, LabelTracker, Phantom, type LabelAnchor } from './Arrangement.tsx'
import { CameraRig, type Probe } from './CameraRig.tsx'
import { BACKGROUND, SELECTED } from './colors.ts'
import { CameraController } from './controller.ts'
import { Elements } from './Elements.tsx'
import { emphasisItems, ghostItems as emphasisGhostItems, isEmphasisGhost } from './highlight.ts'
import { Highlights } from './Highlights.tsx'
import { OVERLAY, attachGestures } from './gestures.ts'
import { Joystick } from './Joystick.tsx'
import { Lights } from './Lights.tsx'
import { buildLevelModel, draftItem, ghostItem, reuseItems, type Item, type LevelModel } from './model.ts'
import {
  markAnchor, markName, markedItems, PresenceOutlines, VIEWER_HIDE_WITHIN, VIEWER_LABEL_ABOVE, ViewerMarkers, type PresenceMark, type PresenceViewer,
} from './Presence.tsx'
import { Toolbar } from './Toolbar.tsx'
import { useArrange } from './useArrange.ts'
import type { ViewMode } from './view-math.ts'

export interface SceneViewHandle {
  /** 처음 시점으로 돌아간다. 궤도에서는 층 전체가 보이고, 1인칭에서는 층 가운데의 방에 선다. */
  resetView(): void
  /** 선택한 가구를 지운다. 읽기 전용이거나 가구를 고르지 않았으면 아무것도 하지 않는다. */
  removeSelection(): void
  /** 선택한 가구를 옆에 하나 더 놓고 새 것을 고른다. */
  duplicateSelection(): void
  /** 선택한 가구를 제자리에서 degrees(기본 90)도 돌린다. 위에서 볼 때 시계 방향이 양수다. */
  rotateSelection(degrees?: number): void
}

export interface SceneViewProps {
  scene: Scene
  /** 보여줄 층. 장면에 없으면 빈 화면이다. */
  levelId: string
  /**
   * 궤도(orbit)에서는 천장을 숨기고, 1인칭(first-person)에서는 눈높이로 걷는다.
   * 모드만 바꾸면 그 모드에서 마지막으로 보던 곳으로 가고 onViewpointChange로 알린다.
   * viewpoint를 함께 새 값으로 바꾸면 그 시점을 쓴다.
   */
  mode: ViewMode
  /**
   * 두 모드 모두 눈의 위치와 방향이다. 값이 바뀌면 그리로 옮기고, 이때는 onViewpointChange를 부르지 않는다.
   * onViewpointChange로 받은 값을 그대로 넣어도 된다. levelId가 다른 시점은 무시한다. null이면 기본 시점에서 시작한다.
   */
  viewpoint: Viewpoint | null
  /**
   * 조작이나 모드 전환으로 시점이 바뀌었다. 움직이는 동안 프레임마다 온다.
   * info.user는 사용자가 움직였는지다(끌기, 확대, 걷기, resetView). 모드나 층을 바꿔 스스로 옮긴 것과 화면 크기에 맞춘 것은 false다.
   * 남의 시점을 따라가다가 내가 움직이면 풀 때 쓴다(M5-11).
   */
  onViewpointChange?: (viewpoint: Viewpoint, info: { user: boolean }) => void
  selection: Selection
  /** 요소를 눌렀다. 빈 곳을 누르거나 Esc를 누르면 null이 온다. 새로 놓거나 복제한 가구도 이것으로 고른다. */
  onSelect?: (selection: Selection) => void
  /**
   * 끝난 동작 하나의 변경(옮기기, 놓기, 돌리기, 복제, 삭제). 한 번에 적용하고 한 번에 취소한다.
   * 끄는 도중에는 부르지 않는다. 없으면 보기만 한다.
   */
  onChange?: (changes: Change[], info: EditInfo) => void
  /** 기본은 선택이다. 놓기에서는 마우스로 가리킨 곳(손가락은 끄는 곳)에 놓을 자리를 보여주고 누르면 놓는다. */
  tool?: SceneTool
  /** 놓기 도구에서 Esc를 눌렀을 때. 보통 선택 도구로 바꾼다. */
  onExitTool?: () => void
  /** 빠진 값은 기본값을 쓴다. 끄는 동안 Alt를 누르면 모두 꺼진다. 평면도와 같은 값을 넘기면 같은 자리에 맞는다. */
  snap?: Partial<EditorSnapSettings>
  /** 보기만 한다. 고르고 시점을 옮길 수 있지만 장면을 바꾸는 조작과 버튼이 없다. 도구는 선택으로 본다. */
  readOnly?: boolean
  /**
   * 가구를 끄는 동안 그 자리(위에 얹혀 함께 움직이는 것 포함)가 바뀔 때마다 알린다. 끝나거나 취소하면 빈 목록이다.
   * 장면은 바뀌지 않으며, 놓을 때의 변경은 onChange로 따로 온다. 다른 사람에게 실시간으로 보여줄 때 쓴다.
   */
  onMoving?: (bodies: MovingBody[]) => void
  /**
   * 밖에서 받은 임시 위치. 다른 사람이 끄는 중이거나 과거의 자리를 반투명하게 덧그린다. 장면은 바뀌지 않는다.
   * 지금 장면에 없는 요소(EmphasisGhost: 지운 것, 옮기기 전 자리)도 같은 목록으로 받아 그 tone의 색으로 그린다.
   * 지운 것은 진하게 칠하고 실선, 옮기기 전 자리는 옅게 칠하고 점선이다. 벽, 문·창, 경계선, 방, 설비, 배치를 그린다.
   */
  ghosts?: readonly (BodyGhost | EmphasisGhost)[]
  /**
   * 읽기 전용 강조(비교의 추가·이동·변경, AI 인식의 신뢰도 낮음). 그 요소에 tone의 색으로 윤곽선과 반투명 면을 덧그린다.
   * 요소의 재질은 바꾸지 않고, 눌러 고르기와 끌기도 그대로다. 신뢰도 낮음(uncertain)은 점선이다.
   * 층, 사진, 가구 사본은 그림이 없어 무시한다. 장면에 없는 요소도 무시한다.
   */
  emphasis?: readonly Emphasis[]
  /**
   * 다른 사람이 고른 요소(M3-9). 그 사람의 색으로 윤곽을 그리고 이름표를 띄운다. 눌리지 않고 장면은 바뀌지 않는다.
   * 다른 사람의 커서는 평면도(editor-2d)에만 그린다.
   */
  marks?: readonly PresenceMark[]
  /**
   * 다른 사람의 3D 시점(M5-11, RT-3). 그 사람의 색으로 눈 자리에 머리와 시선 방향을 그리고 이름표를 띄운다.
   * 다른 층의 시점은 그리지 않는다. 내 눈 바로 앞(VIEWER_HIDE_WITHIN 안)의 것은 가리지 않게 숨긴다. 눌리지 않는다.
   */
  viewers?: readonly PresenceViewer[]
  ref?: Ref<SceneViewHandle>
  className?: string
  style?: CSSProperties
}

/** 장면을 3D로 보여준다. 부모 요소를 가득 채운다. */
export function SceneView({
  scene, levelId, mode, viewpoint, onViewpointChange, selection, onSelect, onChange, tool = SELECT, onExitTool, snap,
  readOnly = false, onMoving, ghosts, emphasis, marks, viewers, ref, className, style,
}: SceneViewProps) {
  const model = useLevelModel(scene, levelId)
  // 그래픽을 다시 시작해도 시점이 남도록 Canvas 밖에 둔다.
  const [controller] = useState(() => new CameraController(levelId, mode, model))
  const container = useRef<HTMLDivElement>(null)
  const probe = useRef<Probe>(null)
  const select = useRef(onSelect)
  useEffect(() => { select.current = onSelect })
  const arrange = useArrange({
    scene, levelId, selection, tool, readOnly, snap, onChange, onSelect, onMoving, onExitTool,
    eyeHeight: () => controller.view.eyeHeight,
  }, probe)
  const { actions, view: arranged } = arrange
  useLayoutEffect(() => {
    arrange.screenOf.current = (clientX, clientY) => {
      const box = container.current!.getBoundingClientRect()
      return { x: ((clientX - box.left) / box.width) * 2 - 1, y: 1 - ((clientY - box.top) / box.height) * 2 }
    }
  })
  // 끄는 동안 장면이 바뀌면(다른 곳의 편집) 같은 포인터 자리로 다시 맞춘다.
  useLayoutEffect(() => arrange.refresh(), [arrange.refresh, scene, levelId])

  const [supported, setSupported] = useState(hasWebGL)
  const [lost, setLost] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const cancelDrag = arrange.cancel
  const contextChange = useCallback((gone: boolean) => {
    // 그래픽이 끊기면 끌던 가구는 원래 자리로 돌아간다.
    if (gone) cancelDrag()
    setLost(gone)
  }, [cancelDrag])
  const retry = useCallback(() => {
    setSupported(hasWebGL())
    setLost(false)
    setAttempt((n) => n + 1)
  }, [])

  useImperativeHandle(ref, () => ({
    resetView: () => controller.reset(),
    removeSelection: () => { arrange.remove() },
    duplicateSelection: () => { arrange.duplicate() },
    rotateSelection: (degrees = 90) => { arrange.rotate(degrees) },
  }))
  useEffect(() => {
    const element = container.current!
    const choose = (x: number, y: number) => { if (probe.current) select.current?.(probe.current.pick(x, y)?.ref ?? null) }
    return attachGestures(element, controller, {
      tap: (clientX, clientY) => {
        if (actions.tap(clientX, clientY)) return
        const box = element.getBoundingClientRect()
        choose(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2)
      },
      tapCenter: () => { if (!actions.tapCenter()) choose(0, 0) },
      clear: () => select.current?.(null),
      grab: actions.grab,
      hover: actions.hover,
      key: actions.key,
    })
    // actions는 매번 최신 속성을 읽으므로 처음 것으로 충분하다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller])
  const ghostItems = useMemo(() => (ghosts ?? []).flatMap((ghost) => {
    if (isEmphasisGhost(ghost)) return []
    const item = ghostItem(scene, levelId, ghost)
    return item ? [{ ghost, item }] : []
  }), [ghosts, scene, levelId])
  const emphasized = useMemo(() => emphasisItems(model, emphasis ?? []), [model, emphasis])
  const removed = useMemo(
    () => emphasisGhostItems(scene, levelId, (ghosts ?? []).filter(isEmphasisGhost)), [ghosts, scene, levelId],
  )
  const labelNodes = useRef<(HTMLElement | null)[]>([])
  const poses = arranged.poses ?? undefined
  const labels = useMemo((): (LabelAnchor & { text: string; color?: string | undefined; viewer?: string })[] => [
    ...ghostItems.flatMap(({ ghost }) => {
      const body = ghost.label ? (scene[ghost.kind] as Record<string, { position: { elevation: number }; size: { height: number } }>)[ghost.id] : undefined
      return body && ghost.label
        ? [{ x: ghost.position.x, y: ghost.position.y, elevation: body.position.elevation + body.size.height, text: ghost.label, color: ghost.color }]
        : []
    }),
    ...(marks ?? []).flatMap((mark) => {
      const anchor = markAnchor(markedItems(model, mark.selection ?? null), poses)
      return anchor ? [{ ...anchor, text: markName(mark), color: mark.color }] : []
    }),
    ...(viewers ?? []).flatMap(({ key, name, color, viewpoint: v }) => v.levelId !== levelId ? [] : [{
      x: v.position.x, y: v.position.y, elevation: v.eyeHeight + VIEWER_LABEL_ABOVE, hideWithin: VIEWER_HIDE_WITHIN + VIEWER_LABEL_ABOVE,
      text: name ?? '이름 없음', color, viewer: key,
    }]),
  ], [ghostItems, scene, marks, model, poses, viewers, levelId])
  const placeItem = tool.type === 'place' ? tool.item : null
  const draft = useMemo((): Item | null => placeItem && draftItem(scene, levelId, placeItem), [placeItem, scene, levelId])
  const editing = !readOnly && !!onChange
  const chosen = selection?.kind === 'placements' ? scene.placements[selection.id] : undefined
  const body = chosen?.levelId === levelId ? chosen : undefined
  const touch = useMediaQuery('(any-pointer: coarse)')

  return (
    <div
      ref={container}
      className={className}
      tabIndex={0}
      role="application"
      aria-label={(mode === 'orbit'
        ? '3D 공간, 위에서 보기. 화살표로 회전, WASD로 이동, 더하기와 빼기로 확대·축소, Enter로 가운데 요소 선택'
        : '3D 공간, 걸어 다니기. WASD와 위아래 화살표로 걷기, 좌우 화살표로 회전, Enter로 가운데 요소 선택')
        + (!editing ? '' : tool.type === 'place'
          ? '. Enter로 가운데에 놓기, Esc로 놓기 그만두기'
          : '. 선택한 가구는 끌어서 옮기기(Shift 방향 고정, Alt 맞춤 끄기), R 돌리기, Ctrl+D 복제, Delete 삭제')}
      style={{
        position: 'relative', width: '100%', height: '100%', overflow: 'hidden', background: BACKGROUND,
        touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', overscrollBehavior: 'none', ...style,
      }}
    >
      <style href="home-renderer-3d" precedence="default">{FOCUS_STYLE}</style>
      {supported ? (
        <CanvasBoundary key={attempt} fallback={<Notice onRetry={retry}>3D 화면을 만들지 못했습니다.</Notice>}>
          <Canvas
            flat
            frameloop="demand"
            dpr={[1, 2]}
            gl={{ antialias: true, powerPreference: 'high-performance' }}
            style={{ position: 'absolute', inset: 0 }}
          >
            <color attach="background" args={[BACKGROUND]} />
            <Lights />
            <CameraRig
              controller={controller} levelId={levelId} mode={mode} viewpoint={viewpoint} model={model}
              onViewpointChange={onViewpointChange} probeRef={probe} onContextChange={contextChange}
              onMove={arrange.refresh}
            />
            <Elements
              model={model} selection={selection} showCeilings={mode === 'first-person'} poses={arranged.poses ?? undefined}
            />
            <group position-y={model.elevation / 1000}>
              {ghostItems.map(({ ghost, item }) => <Phantom key={item.key} item={item} pose={item.pose} {...(ghost.color && { color: ghost.color })} />)}
              {draft && arranged.draft && editing && (
                <Phantom item={draft} pose={{ ...arranged.draft.position, rotation: arranged.draft.rotation }} />
              )}
              {arranged.guides.length > 0 && <Guides guides={arranged.guides} elevation={arranged.guideElevation} />}
            </group>
            {emphasized.length > 0 && <Highlights elevation={model.elevation} highlights={emphasized} poses={poses} />}
            {removed.length > 0 && <Highlights elevation={model.elevation} highlights={removed} ghost />}
            {marks && marks.length > 0 && <PresenceOutlines model={model} marks={marks} poses={poses} />}
            {viewers && viewers.length > 0 && <ViewerMarkers viewers={viewers} levelId={levelId} elevation={model.elevation} />}
            <LabelTracker anchors={labels} nodes={labelNodes} floor={model.elevation} />
          </Canvas>
          <div className="home-renderer-3d-aim" aria-hidden />
          {labels.map((label, i) => (
            <div
              key={`${i}:${label.text}`} ref={(node) => { labelNodes.current[i] = node }} aria-hidden
              {...(label.viewer !== undefined && { 'data-viewer': label.viewer })}
              style={{
                position: 'absolute', left: 0, top: 0, visibility: 'hidden', pointerEvents: 'none', whiteSpace: 'nowrap',
                padding: '2px 6px', borderRadius: 4, background: label.color ?? 'rgb(255 255 255 / 0.9)', color: label.color ? '#fff' : '#1e293b',
                fontWeight: label.color ? 600 : undefined,
                font: '12px system-ui, sans-serif', boxShadow: '0 0 0 1px rgb(0 0 0 / 0.15)',
              }}
            >
              {label.text}
            </div>
          ))}
          {editing && tool.type === 'select' && (body || arranged.poses) && (
            <Toolbar
              lock={arrange.lockMode} onLock={arrange.setLockMode} onRotate={() => arrange.rotate(90)}
              onDuplicate={() => arrange.duplicate()} onRemove={() => arrange.remove()} name={body?.name || '가구'}
            />
          )}
          {mode === 'first-person' && touch && <Joystick controller={controller} />}
          {lost && <Notice onRetry={retry}>그래픽 연결이 끊겨 복구하고 있습니다.</Notice>}
        </CanvasBoundary>
      ) : (
        <Notice onRetry={retry}>
          이 브라우저에서는 3D를 표시할 수 없습니다. 하드웨어 가속(WebGL 2)을 켜거나 다른 브라우저를 사용해 주세요.
        </Notice>
      )}
    </div>
  )
}

/** 가운데 표시는 키보드로 고를 때만 필요하다. */
const FOCUS_STYLE = `
[role=application]:has(> .home-renderer-3d-aim):focus { outline: none }
[role=application]:has(> .home-renderer-3d-aim):focus-visible { outline: 3px solid ${SELECTED}; outline-offset: -3px }
.home-renderer-3d-aim {
  display: none; position: absolute; left: 50%; top: 50%; width: 10px; height: 10px; margin: -7px 0 0 -7px;
  border: 2px solid white; border-radius: 50%; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.5); pointer-events: none;
}
:focus-visible > .home-renderer-3d-aim { display: block }
`

const SELECT: SceneTool = { type: 'select' }

function useLevelModel(scene: Scene, levelId: string): LevelModel {
  const previous = useRef<LevelModel | null>(null)
  const model = useMemo(() => {
    const next = buildLevelModel(scene, levelId)
    return previous.current ? { ...next, items: reuseItems(previous.current.items, next.items) } : next
  }, [scene, levelId])
  useEffect(() => { previous.current = model }, [model])
  return model
}

function useMediaQuery(query: string): boolean {
  const list = useMemo(() => window.matchMedia(query), [query])
  return useSyncExternalStore(
    useCallback((notify) => {
      list.addEventListener('change', notify)
      return () => list.removeEventListener('change', notify)
    }, [list]),
    () => list.matches,
  )
}

function hasWebGL(): boolean {
  try {
    const context = document.createElement('canvas').getContext('webgl2')
    // 동시에 열 수 있는 컨텍스트 수가 정해져 있어 확인에 쓴 것은 바로 돌려준다.
    context?.getExtension('WEBGL_lose_context')?.loseContext()
    return context !== null
  } catch {
    return false
  }
}

class CanvasBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  override render() { return this.state.failed ? this.props.fallback : this.props.children }
}

function Notice({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  return (
    <div
      {...{ [OVERLAY]: '' }}
      role="alert"
      style={{
        position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', gap: 16, padding: 24, textAlign: 'center', lineHeight: 1.5,
        background: 'rgb(221 228 234 / 0.92)', color: '#1e293b', font: '16px system-ui, sans-serif',
      }}
    >
      <p style={{ margin: 0, maxWidth: 420, wordBreak: 'keep-all' }}>{children}</p>
      <button
        type="button" onClick={onRetry}
        style={{
          minHeight: 44, padding: '0 20px', borderRadius: 8, border: 0, background: SELECTED, color: 'white',
          font: 'inherit', cursor: 'pointer',
        }}
      >
        다시 시도
      </button>
    </div>
  )
}
