import {
  applyChanges, invertChanges, type Change, type Emphasis, type EmphasisGhost, type Scene, type Selection, type Viewpoint,
} from '@home-renderer/scene-core'
import { StrictMode, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  DEFAULT_EYE_HEIGHT, EMPHASIS_COLORS, SceneView, captureLimit, captureScene, releaseCapture,
  type BodyGhost, type EditorSnapSettings, type MovingBody, type PresenceMark, type PresenceViewer, type SceneTool, type SceneViewHandle, type ViewMode,
} from '../src/index.ts'
import { demoVersions, furnish } from './furniture.ts'
import { compareEmphasis, compareGhosts, demoScene } from './scene.ts'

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
  /** 알림마다 사용자가 움직였는지(onViewpointChange의 info.user) */
  reportedByUser: boolean[]
  /** false면 알림을 속성에 되돌려 넣지 않는다. */
  echo: boolean
  setMounted: (mounted: boolean) => void
  /** 화면 밖 이미지. 시험이 직접 부른다. */
  captureScene: typeof captureScene
  captureLimit: typeof captureLimit
  releaseCapture: typeof releaseCapture
  /** 예시 집에 부품 가구 count개를 놓은 장면 */
  furnish: (count: number) => Scene
  /** 받은 편집. 받은 대로 장면에 적용한다. */
  edits: { changes: Change[]; label: string }[]
  /** 받은 끄는 중 알림 */
  moving: MovingBody[][]
  setTool: (tool: SceneTool) => void
  setReadOnly: (readOnly: boolean) => void
  setGhosts: (ghosts: (BodyGhost | EmphasisGhost)[]) => void
  setEmphasis: (emphasis: Emphasis[]) => void
  /** ?pair: 오른쪽 화면(시점을 함께 쓰는 둘째 SceneView)의 장면과 강조 */
  setPairScene: (scene: Scene) => void
  setPairEmphasis: (emphasis: Emphasis[]) => void
  /** ?pair: 오른쪽 화면이 알린 시점 */
  pairReports: Viewpoint[]
  /** 다른 사람의 선택(M3-9) */
  setMarks: (marks: PresenceMark[]) => void
  /** 다른 사람의 3D 시점(M5-11) */
  setViewers: (viewers: PresenceViewer[]) => void
  setSnap: (snap: Partial<EditorSnapSettings>) => void
  view: SceneViewHandle | null
  /** 데모의 부품 가구 사본 */
  versions: typeof demoVersions
}
declare global {
  interface Window { demo: DemoBridge }
}

const reports: Viewpoint[] = []
const reportedByUser: boolean[] = []
const pairReports: Viewpoint[] = []
const edits: DemoBridge['edits'] = []
const moving: MovingBody[][] = []
const SELECT: SceneTool = { type: 'select' }
/** 3D에서는 색과 선 모양으로만 구별하므로 글자 범례를 함께 둔다. */
const LEGEND = [
  ['added', '추가'], ['changed', '변경·이동'], ['removed', '삭제'], ['uncertain', '신뢰도 낮음'],
] as const
const options = { echo: true }

function Demo() {
  const [scene, setScene] = useState(demoScene)
  const [mode, setMode] = useState<ViewMode>('orbit')
  const [viewpoint, setViewpoint] = useState<Viewpoint | null>(null)
  const [latest, setLatest] = useState<Viewpoint | null>(null)
  const [selection, setSelection] = useState<Selection>(null)
  // ?nomount: 3D 화면을 한 번도 띄우지 않은 페이지(MCP처럼). 화면 밖 이미지가 Canvas의 준비에 기대지 않는지 본다.
  const [mounted, setMounted] = useState(() => !new URLSearchParams(location.search).has('nomount'))
  const view = useRef<SceneViewHandle>(null)
  const [tool, setTool] = useState<SceneTool>(SELECT)
  const [readOnly, setReadOnly] = useState(false)
  const [ghosts, setGhosts] = useState<(BodyGhost | EmphasisGhost)[]>([])
  const [emphasis, setEmphasis] = useState<Emphasis[]>([])
  // ?pair: 나란히 비교처럼 두 화면이 시점 하나를 함께 쓴다.
  const [pair] = useState(() => new URLSearchParams(location.search).has('pair'))
  const [pairScene, setPairScene] = useState(demoScene)
  const [pairEmphasis, setPairEmphasis] = useState<Emphasis[]>([])
  const [marks, setMarks] = useState<PresenceMark[]>([])
  const [viewers, setViewers] = useState<PresenceViewer[]>([])
  const [snap, setSnap] = useState<Partial<EditorSnapSettings>>({})
  const [undo, setUndo] = useState<Change[][]>([])

  window.demo = {
    scene, initialScene: demoScene, setScene, setMode, viewpoint, setViewpoint, selection, setSelection, reports,
    setMounted, captureScene, captureLimit, releaseCapture, furnish: (count) => furnish(demoScene, count),
    edits, moving, setTool, setReadOnly, setGhosts, setMarks, setViewers, setSnap, versions: demoVersions, reportedByUser,
    setEmphasis, setPairScene, setPairEmphasis, pairReports,
    get view() { return view.current },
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
  const [image, setImage] = useState<string | null>(null)
  const capture = async () => {
    const stage = document.querySelector('.stage canvas')
    if (!stage) return
    const dpr = window.devicePixelRatio
    try {
      const blob = await captureScene({
        scene, levelId: LEVEL, mode, viewpoint: shown,
        width: Math.round(stage.clientWidth * dpr), height: Math.round(stage.clientHeight * dpr),
      })
      if (image) URL.revokeObjectURL(image)
      setImage(URL.createObjectURL(blob))
    } catch (error) {
      window.alert((error as Error).message)
    }
  }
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
        <button type="button" onClick={() => setScene(furnish(demoScene, 50))}>가구 50개</button>
        <button type="button" onClick={capture}>이미지 만들기</button>
        <select
          aria-label="놓을 가구" value={tool.type === 'place' && tool.item.type === 'furniture' ? tool.item.version.id : ''}
          onChange={(e) => {
            const version = demoVersions.find((v) => v.id === e.target.value)
            setTool(version ? { type: 'place', item: { type: 'furniture', version } } : SELECT)
          }}
        >
          <option value="">놓을 가구</option>
          {demoVersions.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        <button
          type="button" disabled={undo.length === 0}
          onClick={() => {
            const last = undo.at(-1)
            if (!last) return
            setScene(applyChanges(scene, last))
            setUndo(undo.slice(0, -1))
          }}
        >
          실행 취소
        </button>
        <button
          type="button" aria-pressed={emphasis.length > 0}
          onClick={() => {
            const on = emphasis.length === 0
            setEmphasis(on ? compareEmphasis : [])
            setGhosts(on ? compareGhosts : [])
          }}
        >
          비교 강조
        </button>
        <label><input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> 읽기 전용</label>
        {image && <a href={image} target="_blank" rel="noreferrer">만든 이미지</a>}
        <output>
          {shown && `(${Math.round(shown.position.x)}, ${Math.round(shown.position.y)}) ${Math.round(shown.heading)}°`}
          {selection && ` 선택: ${selection.id}`}
        </output>
      </div>
      {emphasis.length > 0 && (
        <p className="legend">
          {LEGEND.map(([tone, text]) => <span key={tone}><i style={{ background: EMPHASIS_COLORS[tone] }} />{text}</span>)}
        </p>
      )}
      <div className="stage">
        {mounted && (
          <SceneView
            ref={view} scene={scene} levelId={LEVEL} mode={mode} viewpoint={viewpoint} selection={selection}
            onSelect={setSelection} tool={tool} readOnly={readOnly} ghosts={ghosts} emphasis={emphasis} marks={marks} viewers={viewers} snap={snap}
            onExitTool={() => setTool(SELECT)}
            onMoving={(bodies) => { moving.push(bodies) }}
            onChange={(changes, info) => {
              edits.push({ changes, label: info.label })
              setUndo([...undo, invertChanges(scene, changes)])
              setScene(applyChanges(scene, changes))
            }}
            onViewpointChange={(v, { user }) => {
              reports.push(v)
              reportedByUser.push(user)
              setLatest(v)
              if (options.echo) setViewpoint(v)
            }}
          />
        )}
        {mounted && pair && (
          <SceneView
            scene={pairScene} levelId={LEVEL} mode={mode} viewpoint={viewpoint} selection={selection} onSelect={setSelection}
            emphasis={pairEmphasis} readOnly
            onViewpointChange={(v) => {
              pairReports.push(v)
              setLatest(v)
              setViewpoint(v)
            }}
          />
        )}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>)
