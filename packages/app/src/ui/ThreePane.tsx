import { Minimap } from '@home-renderer/editor-2d'
import {
  DEFAULT_EYE_HEIGHT, SceneView, type BodyGhost, type MovingBody, type PresenceMark, type PresenceViewer, type SceneTool, type SceneViewHandle,
  type ViewMode,
} from '@home-renderer/renderer-3d'
import type { Change, Emphasis, EmphasisGhost, Scene, Selection, Viewpoint } from '@home-renderer/scene-core'
import { useRef, useState } from 'react'
import { useStore, type Store } from '../state/store.ts'

export interface ThreeState {
  mode: ViewMode
  viewpoint: Viewpoint | null
}

/**
 * 3D 화면과 미니맵. 시점은 움직이는 동안 프레임마다 바뀌므로 이 컴포넌트만 다시 그리도록 store로 받는다.
 * 화면을 닫았다 열어도 보던 곳에서 이어진다.
 */
export default function ThreePane({
  scene, levelId, selection, onSelect, view, onMode, onEmpty, tool, snap, onChange, onExitTool, readOnly = false, onMoving, ghosts, marks, emphasis,
  viewers, onOwnMove, chrome = true,
}: {
  scene: Scene
  /**
   * 보기 방법 버튼, 안내, 미니맵을 둘지. 나란히 비교(M5-9)에서 시점을 함께 쓰는 두 화면 가운데 한쪽만 둔다.
   * 시점과 모드는 view를 함께 쓰므로 한쪽의 버튼이 양쪽을 바꾼다.
   */
  chrome?: boolean
  /** 보기만 한다(서버 집에서 고칠 수 없게 되었을 때). */
  readOnly?: boolean
  /** 끄는 동안의 자리(다른 사람에게 보낸다) */
  onMoving?: ((bodies: MovingBody[]) => void) | undefined
  /** 다른 사람이 끄는 중인 물체, 비교의 지운 것과 옮기기 전 자리 */
  ghosts?: readonly (BodyGhost | EmphasisGhost)[] | undefined
  /** 비교 색(M5-7). 재질은 바꾸지 않고 덧그린다. */
  emphasis?: readonly Emphasis[] | undefined
  /** 다른 사람의 선택 */
  marks?: readonly PresenceMark[] | undefined
  /** 다른 사람의 3D 시점(M5-11). 3D와 미니맵에 그린다. */
  viewers?: readonly PresenceViewer[] | undefined
  /**
   * 내가 시점을 움직였다(끌기, 걷기, 확대, 처음 시점, 미니맵으로 옮기기, 보기 방법 단추). 따라가기를 풀 때 쓴다(M5-11).
   * 모드나 층을 바꿔 3D가 스스로 옮긴 것은 아니다.
   */
  onOwnMove?: (() => void) | undefined
  /** 놓기 도구. 평면도와 같은 것을 넘긴다. */
  tool: SceneTool
  /** 맞춤을 켰는지. 평면도와 같은 값이라 같은 자리에 맞는다. */
  snap: boolean
  /** 끝난 동작 하나(놓기, 옮기기, 돌리기, 복제, 삭제) */
  onChange(changes: Change[], label: string): void
  onExitTool(): void
  levelId: string
  selection: Selection
  onSelect(selection: Selection): void
  view: Store<ThreeState>
  onMode(mode: ViewMode): void
  onEmpty(): void
}) {
  const { mode, viewpoint } = useStore(view)
  const [fullscreen, setFullscreen] = useState(false)
  const handle = useRef<SceneViewHandle>(null)
  const empty = !Object.values(scene.walls).some((w) => w.levelId === levelId)
  return (
    <div className="three">
      <SceneView ref={handle} scene={scene} levelId={levelId} mode={mode} viewpoint={viewpoint} selection={selection} onSelect={onSelect}
        tool={tool} snap={{ enabled: snap }} onChange={(changes, { label }) => onChange(changes, label)} onExitTool={onExitTool}
        readOnly={readOnly} {...(onMoving && { onMoving })} {...(ghosts && { ghosts })} {...(marks && { marks })} {...(emphasis && { emphasis })}
        {...(viewers && { viewers })}
        // 받은 값을 고치지 않고 돌려준다. 달라지면 새 시점으로 보고 다시 움직인다.
        onViewpointChange={(next, { user }) => {
          if (user) onOwnMove?.()
          view.set({ ...view.get(), viewpoint: next })
        }} />
      {chrome && <>
      <div className="three-bar" role="group" aria-label="3D 보기 방법">
        <button type="button" aria-pressed={mode === 'orbit'} onClick={() => { onOwnMove?.(); onMode('orbit') }}>둘러보기</button>
        <button type="button" aria-pressed={mode === 'first-person'} onClick={() => { onOwnMove?.(); onMode('first-person') }}>걷기</button>
        <button type="button" onClick={() => { onOwnMove?.(); handle.current?.resetView() }}>처음 시점</button>
      </div>
      <p className="three-hint">
        {mode === 'orbit'
          ? <><span className="mouse">끌어서 돌리기, 휠로 확대, 오른쪽 버튼으로 이동</span><span className="touch">한 손가락으로 돌리기, 두 손가락으로 확대·이동</span></>
          : <><span className="mouse">화살표나 WASD로 걷기, 끌어서 둘러보기. 벽은 지나갈 수 없습니다</span><span className="touch">왼쪽 아래 동그라미로 걷기, 화면을 끌어 둘러보기</span></>}
      </p>
      <div className="three-map">
        <Minimap scene={scene} levelId={levelId} selection={selection} viewpoint={viewpoint} fullscreen={fullscreen} onFullscreenChange={setFullscreen}
          viewers={viewers}
          onNavigate={({ levelId, position }) => {
            onOwnMove?.()
            const old = view.get()
            // 위에서 보던 높이와 각도로는 방 안을 볼 수 없으므로 눈높이에서 앞을 보게 한다. 방향은 그대로 둔다.
            const pitch = old.mode === 'first-person' ? old.viewpoint?.pitch ?? 0 : 0
            view.set({
              mode: 'first-person',
              viewpoint: { levelId, position, eyeHeight: DEFAULT_EYE_HEIGHT, heading: old.viewpoint?.heading ?? 0, pitch },
            })
            onMode('first-person')
            setFullscreen(false)
          }} />
      </div>
      </>}
      {empty && !readOnly && (
        <div className="three-empty">
          <p>아직 벽이 없습니다. 평면도에서 벽을 그리면 여기에 3D로 나타납니다.</p>
          <button type="button" className="main" onClick={onEmpty}>벽 그리러 가기</button>
        </div>
      )}
    </div>
  )
}
