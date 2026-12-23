import type { Emphasis, EmphasisGhost, Point, Scene, Selection, Viewpoint } from '@home-renderer/scene-core'
import { Profiler, StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Minimap, PlanSpace, PlanView, usePlanViewport, type MinimapViewer, type PlanTool } from '../src/index.ts'
import { EditorDemo } from './EditorDemo.tsx'
import { PairDemo } from './PairDemo.tsx'
import { compare, crowded, rearranged, uncertain } from './emphasis.ts'
import { add, scenes, underlayImage } from './scenes.ts'

const query = new URLSearchParams(location.search)

/** 강조 예시. 비교는 고친 배치안을 원래 장면과, 신뢰도는 인식 결과(M4-7)처럼 일부를 표시한다. */
type Marking = 'none' | 'compare' | 'uncertain' | 'many'
const markings: Record<Marking, { label: string; make(): { scene: Scene; emphasis: Emphasis[]; ghosts: EmphasisGhost[] } }> = {
  none: { label: '없음', make: () => ({ scene: scenes.furnished!(), emphasis: [], ghosts: [] }) },
  compare: { label: '비교', make: () => { const scene = rearranged(); return { scene, ...compare(scenes.furnished!(), scene) } } },
  uncertain: { label: '신뢰도 낮음', make: () => ({ scene: scenes.furnished!(), emphasis: uncertain, ghosts: [] }) },
  many: { label: '가구 100개', make: () => { const { before, after } = crowded(); return { scene: after, ...compare(before, after) } } },
}
const NONE: never[] = []
/** ?viewers: 다른 사람의 3D 시점(M5-11). 하나는 다른 층이라 보이지 않아야 한다. */
const VIEWERS: MinimapViewer[] = [
  { key: 'tab-a', name: '지원', color: '#16a34a', viewpoint: { levelId: 'level-1', position: { x: 6000, y: 2400 }, eyeHeight: 1500, heading: 180, pitch: 0 } },
  { key: 'tab-b', name: null, color: '#c026d3', viewpoint: { levelId: 'level-1', position: { x: 3000, y: 3000 }, eyeHeight: 1500, heading: 270, pitch: 0 } },
  { key: 'tab-c', name: '다른 층', color: '#0891b2', viewpoint: { levelId: 'level-2', position: { x: 3000, y: 2000 }, eyeHeight: 1500, heading: 0, pitch: 0 } },
]

/** 시험이 화면 조작 중 평면도를 다시 그린 시간을 읽는다(개발용 React라 실제보다 느리다). */
const renders: number[] = []
;(window as unknown as { renders: number[] }).renders = renders

/** 도구가 화면 위에 그림을 얹는 예. 끌면 사각형을 그리고, 누르면 점을 찍는다. */
function Sketch({ box, dots }: { box: [Point, Point] | null; dots: Point[] }) {
  const view = usePlanViewport()
  return (
    <g pointerEvents="none">
      {box && (
        <PlanSpace>
          <rect data-testid="box" x={Math.min(box[0].x, box[1].x)} y={Math.min(box[0].y, box[1].y)}
            width={Math.abs(box[0].x - box[1].x)} height={Math.abs(box[0].y - box[1].y)}
            fill="rgb(22 163 74 / .2)" stroke="#16a34a" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </PlanSpace>
      )}
      {dots.map((dot, i) => {
        const { x, y } = view.toScreen(dot)
        return <circle key={i} data-testid="dot" cx={x} cy={y} r="6" fill="#16a34a" stroke="#fff" strokeWidth="2" />
      })}
    </g>
  )
}

function Demo() {
  const [name, setName] = useState(query.get('scene') ?? 'furnished')
  const [scene, setScene] = useState(() => scenes[name]!())
  const [selection, setSelection] = useState<Selection>(null)
  const [opacity, setOpacity] = useState(0.5)
  const [fullscreen, setFullscreen] = useState(false)
  const [viewpoint, setViewpoint] = useState<Viewpoint>({
    levelId: query.get('viewpointLevel') ?? 'level-1', position: { x: 1300, y: 1550 }, eyeHeight: 1600, heading: 90, pitch: 0,
  })
  const [drawing, setDrawing] = useState(false)
  const [box, setBox] = useState<[Point, Point] | null>(null)
  const [dots, setDots] = useState<Point[]>([])
  const [log, setLog] = useState('')
  const [marking, setMarking] = useState<{ emphasis: Emphasis[]; ghosts: EmphasisGhost[] }>({ emphasis: NONE, ghosts: NONE })

  // 미니맵의 버튼이 아니라 앱이 속성으로 전체 화면을 여는 경우
  useEffect(() => {
    const open = (event: KeyboardEvent) => { if (event.key === 'f') setFullscreen(true) }
    window.addEventListener('keydown', open)
    return () => window.removeEventListener('keydown', open)
  }, [])

  const tool: PlanTool = {
    id: 'sketch',
    cursor: 'crosshair',
    onPointerDown: ({ point, shiftKey }) => {
      if (shiftKey) return false
      setBox([point, point])
      return true
    },
    onPointerMove: ({ point }) => setBox((old) => old && [old[0], point]),
    onPointerUp: ({ hit }) => {
      setLog(`끝: ${hit()?.id ?? '없음'}`)
      if (box && box[0].x === box[1].x && box[0].y === box[1].y) setDots((old) => [...old, box[0]])
      setBox(null)
    },
    onPointerCancel: () => {
      setLog('취소')
      setBox(null)
    },
    onTap: ({ point }) => {
      setDots((old) => [...old, point])
      return true
    },
    onKeyDown: (event) => {
      if (event.key !== 'Escape') return false
      setDots([])
      return true
    },
  }

  return (
    <main>
      <div className="bar">
        <label>장면
          <select value={name} onChange={(e) => {
            setName(e.target.value)
            setScene(scenes[e.target.value]!())
            setMarking({ emphasis: NONE, ghosts: NONE })
            setSelection(null)
          }}>
            {Object.keys(scenes).map((key) => <option key={key}>{key}</option>)}
          </select>
        </label>
        <label>배경
          <input type="range" min="0" max="1" step="0.05" value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
        </label>
        <label>방향
          <input type="range" min="0" max="359" value={viewpoint.heading}
            onChange={(e) => setViewpoint({ ...viewpoint, heading: Number(e.target.value) })} />
        </label>
        <label>
          <input type="checkbox" checked={drawing} onChange={(e) => setDrawing(e.target.checked)} />도구 예시
        </label>
        <button type="button" onClick={() => setScene(add(scene, 'placements', {
          levelId: 'level-1', name: '먼 가구', rotation: 0, position: { x: 15_000, y: 12_000, elevation: 0 },
          size: { width: 1000, depth: 1000, height: 500 }, item: { type: 'furniture', variantVersionId: 'demo' },
        }))}>멀리 추가</button>
        <label>강조
          <select data-testid="marking" defaultValue="none" onChange={(e) => {
            const made = markings[e.target.value as Marking].make()
            setScene(made.scene)
            setMarking({ emphasis: made.emphasis, ghosts: made.ghosts })
            setSelection(null)
          }}>
            {Object.entries(markings).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <output data-testid="selection">{selection ? `${selection.kind}:${selection.id}` : '선택 없음'}</output>
        <output data-testid="viewpoint">{Math.round(viewpoint.position.x)},{Math.round(viewpoint.position.y)}</output>
        <output data-testid="log">{log}</output>
      </div>
      <div className="stage">
        <Profiler id="plan" onRender={(_id, _phase, duration) => { renders.push(duration) }}>
          <PlanView scene={scene} levelId="level-1" selection={selection} onSelect={setSelection}
            underlayUrl={() => underlayImage} underlayOpacity={opacity} tool={drawing ? tool : null}
            emphasis={marking.emphasis} ghosts={marking.ghosts}>
            <Sketch box={box} dots={dots} />
          </PlanView>
        </Profiler>
        <div className="minimap">
          <Minimap scene={scene} levelId="level-1" selection={selection} viewpoint={viewpoint}
            onNavigate={({ levelId, position }) => setViewpoint((old) => ({ ...old, levelId, position }))}
            viewers={query.has('viewers') ? VIEWERS : undefined}
            fullscreen={fullscreen} onFullscreenChange={setFullscreen} />
        </div>
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{query.has('edit') ? <EditorDemo /> : query.has('pair') ? <PairDemo /> : <Demo />}</StrictMode>,
)
