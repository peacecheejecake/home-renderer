import { emptyScene, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { StrictMode, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { furnishedScene } from '../test/furnished.ts'
import {
  DEFAULT_ELEVATION_DEPTH, PDF_SCALES, drawDrawing, drawingToPdf, drawingToPng, elevationDrawing, elevationWalls, fitCanvas,
  pageLabel, planDrawing, type Drawing, type Orientation, type PaperSize, type PdfNotice, type PdfPage, type PdfScale,
  type PngResult,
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
  const [gaps, setGaps] = useState(query.get('gaps') === '1')
  const [scale, setScale] = useState<PdfScale>(Number(query.get('scale') ?? 50) as PdfScale)
  const [paper, setPaper] = useState<PaperSize>(query.get('paper') === 'A4' ? 'A4' : 'A3')
  const [orientation, setOrientation] = useState<Orientation>(query.get('orientation') === 'portrait' ? 'portrait' : 'landscape')
  const [homeName, setHomeName] = useState(query.get('home') ?? '우리집')
  const [pdf, setPdf] = useState<{ url: string; bytes: number[]; notices: PdfNotice[]; page: PdfPage } | null>(null)
  const [fits, setFits] = useState<PdfPage[]>([])
  const [png, setPng] = useState<(PngResult & { url: string }) | null>(null)
  const [error, setError] = useState('')

  const key = (w: (typeof walls)[number]) => `${w.wallId}:${w.side}:${Math.round(w.at.x)},${Math.round(w.at.y)}`
  const wall = walls.find((w) => key(w) === wallKey || `${w.wallId}:${w.side}` === wallKey) ?? walls[0]
  const drawingAt = useMemo(() => (at: number) => {
    if (kind === 'plan') return planDrawing(scene, { ...(roomId && { roomId }), names, dimensions, gaps, scale: at })
    return elevationDrawing(scene, {
      roomId, wallId: wall?.wallId ?? '', ...(wall && { side: wall.side, at: wall.at }), depth, names, dimensions, scale: at,
    })
  }, [scene, kind, roomId, wall, depth, names, dimensions, gaps])
  const drawing = useMemo(() => drawingAt(scale), [drawingAt, scale])

  useEffect(() => { (window as unknown as { demo: unknown }).demo = { drawing, png, pdf, fits } }, [drawing, png, pdf, fits])
  useEffect(() => () => { if (png) URL.revokeObjectURL(png.url) }, [png])
  useEffect(() => () => { if (pdf) URL.revokeObjectURL(pdf.url) }, [pdf])

  const makePdf = async (page: PdfPage = { scale, paper, orientation }) => {
    setError('')
    setPdf(null)
    setFits([])
    setScale(page.scale)
    setPaper(page.paper)
    setOrientation(page.orientation)
    try {
      const result = await drawingToPdf(drawingAt, {
        ...page, homeName, ...(roomId && { roomName: rooms.find((r) => r.id === roomId)?.name ?? '' }), date: new Date(),
      })
      if (!result.ok) {
        setError(result.message)
        setFits(result.fits)
        return
      }
      setPdf({ url: URL.createObjectURL(result.blob), bytes: [...result.bytes], notices: result.notices, page: result.page })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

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
        {kind === 'plan' && <label><input type="checkbox" checked={gaps} onChange={(e) => setGaps(e.target.checked)} />간격</label>}
        <button type="button" onClick={() => void save()}>PNG 만들기</button>
        <label>집
          <input aria-label="집" value={homeName} onChange={(e) => setHomeName(e.target.value)} />
        </label>
        <label>축척
          <select aria-label="축척" value={scale} onChange={(e) => setScale(Number(e.target.value) as PdfScale)}>
            {PDF_SCALES.map((s) => <option key={s} value={s}>{`1:${s}`}</option>)}
          </select>
        </label>
        <label>용지
          <select aria-label="용지" value={paper} onChange={(e) => setPaper(e.target.value as PaperSize)}>
            <option value="A4">A4</option>
            <option value="A3">A3</option>
          </select>
        </label>
        <label>가로·세로
          <select aria-label="가로·세로" value={orientation} onChange={(e) => setOrientation(e.target.value as Orientation)}>
            <option value="landscape">가로</option>
            <option value="portrait">세로</option>
          </select>
        </label>
        <button type="button" onClick={() => void makePdf()}>PDF 만들기</button>
        {pdf && <a href={pdf.url} download={`${drawing.title}.pdf`}>{`PDF 내려받기 (${pageLabel(pdf.page)})`}</a>}
        {png && <a href={png.url} download={`${drawing.title}.png`}>{`내려받기 (${png.width}×${png.height})`}</a>}
      </div>
      <ul className="notices" role="status">
        {drawing.notices.map((n, i) => <li key={i}>{n.message}</li>)}
        {error && <li>{error}</li>}
        {pdf?.notices.map((n) => <li key={n.code}>{n.message}</li>)}
      </ul>
      {fits.length > 0 && (
        <div className="bar">
          {fits.map((f) => <button key={pageLabel(f)} type="button" onClick={() => void makePdf(f)}>{pageLabel(f)}</button>)}
        </div>
      )}
      <div className="stage">{drawing.bounds && <DrawingCanvas drawing={drawing} />}</div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>)
