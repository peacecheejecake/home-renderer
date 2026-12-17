import type { Scene, Selection, Viewpoint } from '@home-renderer/scene-core'
import { StrictMode, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DEFAULT_EYE_HEIGHT, SceneView, type SceneViewHandle, type ViewMode } from '../src/index.ts'
import { demoScene } from './scene.ts'

const LEVEL = 'level-1'

/** 브라우저 시험이 장면과 시점을 바꾸고 알림을 읽는 통로 */
export interface DemoBridge {
  scene: Scene
  initialScene: Scene
  setScene: (scene: Scene) => void
  setMode: (mode: ViewMode) => void
  viewpoint: Viewpoint | null
  setViewpoint: (viewpoint: Viewpoint | null) => void
  selection: Selection
  setSelection: (selection: Selection) => void
  /** 지금까지 받은 시점 알림 */
  reports: Viewpoint[]
  /** false면 알림을 속성에 되돌려 넣지 않는다. */
  echo: boolean
  setMounted: (mounted: boolean) => void
}
declare global {
  interface Window { demo: DemoBridge }
}

const reports: Viewpoint[] = []
const options = { echo: true }

function Demo() {
  const [scene, setScene] = useState(demoScene)
  const [mode, setMode] = useState<ViewMode>('orbit')
  const [viewpoint, setViewpoint] = useState<Viewpoint | null>(null)
  const [latest, setLatest] = useState<Viewpoint | null>(null)
  const [selection, setSelection] = useState<Selection>(null)
  const [mounted, setMounted] = useState(true)
  const view = useRef<SceneViewHandle>(null)

  window.demo = {
    scene, initialScene: demoScene, setScene, setMode, viewpoint, setViewpoint, selection, setSelection, reports,
    setMounted,
    get echo() { return options.echo },
    set echo(value) { options.echo = value },
  }

  const goTo = (roomId: string) => {
    const room = scene.rooms[roomId]
    if (!room) return
    setMode('first-person')
    setViewpoint({ levelId: LEVEL, position: room.anchor, eyeHeight: DEFAULT_EYE_HEIGHT, heading: 0, pitch: 0 })
  }
  const shown = viewpoint ?? latest
  return (
    <div className="page">
      <div className="bar">
        <button type="button" aria-pressed={mode === 'orbit'} onClick={() => setMode('orbit')}>둘러보기</button>
        <button type="button" aria-pressed={mode === 'first-person'} onClick={() => setMode('first-person')}>걷기</button>
        <button type="button" onClick={() => view.current?.resetView()}>처음 시점</button>
        <button
          type="button"
          onClick={() => {
            setMode('orbit')
            setViewpoint({ levelId: LEVEL, position: { x: 3750, y: 3150 }, eyeHeight: 11_000, heading: 0, pitch: -90 })
          }}
        >
          바로 위에서
        </button>
        <select aria-label="방으로 이동" value="" onChange={(e) => goTo(e.target.value)}>
          <option value="">방으로 이동</option>
          {Object.values(scene.rooms).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <output>
          {shown && `(${Math.round(shown.position.x)}, ${Math.round(shown.position.y)}) ${Math.round(shown.heading)}°`}
          {selection && ` 선택: ${selection.id}`}
        </output>
      </div>
      <div className="stage">
        {mounted && (
          <SceneView
            ref={view} scene={scene} levelId={LEVEL} mode={mode} viewpoint={viewpoint} selection={selection}
            onSelect={setSelection}
            onViewpointChange={(v) => {
              reports.push(v)
              setLatest(v)
              if (options.echo) setViewpoint(v)
            }}
          />
        )}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>)
