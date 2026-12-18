import { emptyScene, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { StrictMode, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { furnishedScene } from '../test/furnished.ts'
import {
  DEFAULT_ELEVATION_DEPTH, drawDrawing, drawingToPng, elevationDrawing, elevationWalls, fitCanvas, planDrawing,
  type Drawing, type PngResult,
} from '../src/index.ts'

const scenes: Record<string, { label: string; scene: Scene }> = {
  furnished: { label: '가구 놓은 집', scene: furnishedScene },
  home: { label: '가구 없는 집', scene: homeScene },
  empty: { label: '빈 장면', scene: emptyScene() },
}

/** 화면에 맞춰 그린다. 실제 1mm가 몇 픽셀인지는 화면 폭에 맞춘다. */
function DrawingCanvas({ drawing }: { drawing: Drawing }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const stage = canvas?.parentElement
    if (!canvas || !stage || !drawing.bounds) return
    const margin = 5 * drawing.scale
    const { minX, maxX, minY, maxY } = drawing.bounds
    const cssPxPerMm = Math.min(
      (stage.clientWidth - 2) / (maxX - minX + 2 * margin),
      (stage.clientHeight - 2) / (maxY - minY + 2 * margin),
    )
    const ratio = window.devicePixelRatio || 1
    const fit = fitCanvas(drawing.bounds, cssPxPerMm * ratio, margin)
    canvas.width = fit.width
    canvas.height = fit.height
    canvas.style.width = `${fit.width / ratio}px`
    canvas.style.height = `${fit.height / ratio}px`
    drawDrawing(canvas.getContext('2d')!, drawing, { pxPerMm: fit.pxPerMm, origin: fit.origin, background: '#ffffff' })
  }, [drawing])
  return <canvas ref={ref} role="img" aria-label={drawing.title} data-shapes={drawing.shapes.length} />
}

function Demo() {
  const query = new URLSearchParams(location.search)
  const [sceneKey, setSceneKey] = useState(query.get('scene') ?? 'furnished')
  const scene = scenes[sceneKey]?.scene ?? furnishedScene
  const [kind, setKind] = useState<'plan' | 'elevation'>(query.get('kind') === 'elevation' ? 'elevation' : 'plan')
  const rooms = Object.values(scene.rooms)
  const [roomId, setRoomId] = useState(query.get('room') ?? '')
  const walls = useMemo(() => (roomId ? elevationWalls(scene, roomId) : []), [scene, roomId])
  const [wallKey, setWallKey] = useState(query.get('wall') ?? '')
  const [depth, setDepth] = useState(DEFAULT_ELEVATION_DEPTH)
  const [names, setNames] = useState(true)
  const [dimensions, setDimensions] = useState(true)
  const [png, setPng] = useState<(PngResult & { url: string }) | null>(null)
  const [error, setError] = useState('')

  const key = (w: (typeof walls)[number]) => `${w.wallId}:${w.side}:${Math.round(w.at.x)},${Math.round(w.at.y)}`
  const wall = walls.find((w) => key(w) === wallKey || `${w.wallId}:${w.side}` === wallKey) ?? walls[0]
  const drawing = useMemo(() => {
    if (kind === 'plan') return planDrawing(scene, { ...(roomId && { roomId }), names, dimensions })
    return elevationDrawing(scene, {
      roomId, wallId: wall?.wallId ?? '', ...(wall && { side: wall.side, at: wall.at }), depth, names, dimensions,
    })
  }, [scene, kind, roomId, wall, depth, names, dimensions])

  useEffect(() => { (window as unknown as { demo: unknown }).demo = { drawing, png } }, [drawing, png])
  useEffect(() => () => { if (png) URL.revokeObjectURL(png.url) }, [png])

  const save = async () => {
    setError('')
    try {
      const result = await drawingToPng(drawing)
      setPng({ ...result, url: URL.createObjectURL(result.blob) })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <main>
      <div className="bar">
        <label>장면
          <select aria-label="장면" value={sceneKey} onChange={(e) => { setSceneKey(e.target.value); setRoomId(''); setPng(null) }}>
            {Object.entries(scenes).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label>종류
          <select aria-label="종류" value={kind} onChange={(e) => setKind(e.target.value as 'plan' | 'elevation')}>
            <option value="plan">평면도</option>
            <option value="elevation">입면도</option>
          </select>
        </label>
        <label>방
          <select aria-label="방" value={roomId} onChange={(e) => { setRoomId(e.target.value); setWallKey('') }}>
            <option value="">{kind === 'plan' ? '전체' : '고르기'}</option>
            {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        {kind === 'elevation' && (
          <>
            <label>벽
              <select aria-label="벽" value={wall ? key(wall) : ''} onChange={(e) => setWallKey(e.target.value)}>
                {walls.map((w, i) => (
                  <option key={key(w)} value={key(w)}>{`벽 ${i + 1} (${Math.round(w.length)}mm)`}</option>
                ))}
              </select>
            </label>
            <label>깊이(mm)
              <input aria-label="깊이(mm)" type="number" min={0} step={100} value={depth} onChange={(e) => setDepth(Math.max(0, Number(e.target.value) || 0))} />
            </label>
          </>
        )}
        <label><input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} />이름</label>
        <label><input type="checkbox" checked={dimensions} onChange={(e) => setDimensions(e.target.checked)} />치수</label>
        <button type="button" onClick={() => void save()}>PNG 만들기</button>
        {png && <a href={png.url} download={`${drawing.title}.png`}>{`내려받기 (${png.width}×${png.height})`}</a>}
      </div>
      <ul className="notices" role="status">
        {drawing.notices.map((n, i) => <li key={i}>{n.message}</li>)}
        {error && <li>{error}</li>}
      </ul>
      <div className="stage">{drawing.bounds && <DrawingCanvas drawing={drawing} />}</div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>)
