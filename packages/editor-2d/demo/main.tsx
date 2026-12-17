import { addEntity, applyChanges, type Point, type Selection, type Viewpoint } from '@home-renderer/scene-core'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Minimap, PlanSpace, PlanView, usePlanViewport, type PlanTool } from '../src/index.ts'
import { EditorDemo } from './EditorDemo.tsx'
import { scenes, underlayImage } from './scenes.ts'

const query = new URLSearchParams(location.search)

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
        <button type="button" onClick={() => setScene(applyChanges(scene, addEntity(scene, 'placements', {
          levelId: 'level-1', name: '먼 가구', rotation: 0, position: { x: 15_000, y: 12_000, elevation: 0 },
          size: { width: 1000, depth: 1000, height: 500 }, item: { type: 'furniture', variantVersionId: 'demo' },
        })))}>멀리 추가</button>
        <output data-testid="selection">{selection ? `${selection.kind}:${selection.id}` : '선택 없음'}</output>
        <output data-testid="viewpoint">{Math.round(viewpoint.position.x)},{Math.round(viewpoint.position.y)}</output>
        <output data-testid="log">{log}</output>
      </div>
      <div className="stage">
        <PlanView scene={scene} levelId="level-1" selection={selection} onSelect={setSelection}
          underlayUrl={() => underlayImage} underlayOpacity={opacity} tool={drawing ? tool : null}>
          <Sketch box={box} dots={dots} />
        </PlanView>
        <div className="minimap">
          <Minimap scene={scene} levelId="level-1" selection={selection} viewpoint={viewpoint}
            onNavigate={({ levelId, position }) => setViewpoint((old) => ({ ...old, levelId, position }))}
            fullscreen={fullscreen} onFullscreenChange={setFullscreen} />
        </div>
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{query.has('edit') ? <EditorDemo /> : <Demo />}</StrictMode>,
)
