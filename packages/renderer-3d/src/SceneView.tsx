import type { Scene, Selection, Viewpoint } from '@home-renderer/scene-core'
import { Canvas } from '@react-three/fiber'
import {
  Component, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type ReactNode, type Ref,
} from 'react'
import { CameraRig, type Pick } from './CameraRig.tsx'
import { BACKGROUND, SELECTED } from './colors.ts'
import { CameraController } from './controller.ts'
import { Elements } from './Elements.tsx'
import { OVERLAY, attachGestures } from './gestures.ts'
import { Joystick } from './Joystick.tsx'
import { buildLevelModel, reuseItems, type LevelModel } from './model.ts'
import type { ViewMode } from './view-math.ts'

export interface SceneViewHandle {
  /** 처음 시점으로 돌아간다. 궤도에서는 층 전체가 보이고, 1인칭에서는 층 가운데의 방에 선다. */
  resetView(): void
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
  /** 조작이나 모드 전환으로 시점이 바뀌었다. 움직이는 동안 프레임마다 온다. */
  onViewpointChange?: (viewpoint: Viewpoint) => void
  selection: Selection
  /** 요소를 눌렀다. 빈 곳을 누르거나 Esc를 누르면 null이 온다. */
  onSelect?: (selection: Selection) => void
  ref?: Ref<SceneViewHandle>
  className?: string
  style?: CSSProperties
}

/** 장면을 3D로 보여준다. 부모 요소를 가득 채운다. */
export function SceneView(
  { scene, levelId, mode, viewpoint, onViewpointChange, selection, onSelect, ref, className, style }: SceneViewProps,
) {
  const model = useLevelModel(scene, levelId)
  // 그래픽을 다시 시작해도 시점이 남도록 Canvas 밖에 둔다.
  const [controller] = useState(() => new CameraController(levelId, mode, model))
  const container = useRef<HTMLDivElement>(null)
  const pick = useRef<Pick>(null)
  const select = useRef(onSelect)
  useEffect(() => { select.current = onSelect })

  const [supported, setSupported] = useState(hasWebGL)
  const [lost, setLost] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => {
    setSupported(hasWebGL())
    setLost(false)
    setAttempt((n) => n + 1)
  }, [])

  useImperativeHandle(ref, () => ({ resetView: () => controller.reset() }), [controller])
  useEffect(() => {
    const element = container.current!
    const choose = (x: number, y: number) => { if (pick.current) select.current?.(pick.current(x, y)) }
    return attachGestures(element, controller, {
      tap: (clientX, clientY) => {
        const box = element.getBoundingClientRect()
        choose(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2)
      },
      tapCenter: () => choose(0, 0),
      clear: () => select.current?.(null),
    })
  }, [controller])
  const touch = useMediaQuery('(any-pointer: coarse)')

  return (
    <div
      ref={container}
      className={className}
      tabIndex={0}
      role="application"
      aria-label={mode === 'orbit'
        ? '3D 공간, 위에서 보기. 화살표로 회전, WASD로 이동, 더하기와 빼기로 확대·축소, Enter로 가운데 요소 선택'
        : '3D 공간, 걸어 다니기. WASD와 위아래 화살표로 걷기, 좌우 화살표로 회전, Enter로 가운데 요소 선택'}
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
              onViewpointChange={onViewpointChange} pickRef={pick} onContextChange={setLost}
            />
            <Elements model={model} selection={selection} showCeilings={mode === 'first-person'} />
          </Canvas>
          <div className="home-renderer-3d-aim" aria-hidden />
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

/** 바닥이 받는 빛의 합을 1에 맞춰, 바닥에 지정한 색이 그대로 보이게 한다. 벽과 천장은 방향에 따라 조금 어둡다. */
function Lights() {
  return (
    <>
      <ambientLight intensity={Math.PI * 0.78} />
      <directionalLight position={[-3, 4, 2]} intensity={Math.PI * 0.2} />
      <directionalLight position={[2, 3, -4]} intensity={Math.PI * 0.15} />
    </>
  )
}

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
