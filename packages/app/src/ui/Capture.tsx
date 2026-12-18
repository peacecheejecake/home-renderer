import {
  DEFAULT_SCALE, PAPER_LABEL, PAPER_SIZES, PDF_SCALES, drawDrawing, drawingToPng, elevationWalls, pageLabel, planDrawing,
  preloadPdf, type ElevationWall, type Orientation, type PaperSize, type PdfPage, type PdfScale,
} from '@home-renderer/drawing'
import type { FileSaver } from '@home-renderer/platform'
import { findEntity, type Scene } from '@home-renderer/scene-core'
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  RESOLUTION_LABEL, captureKind, createCapture, resolutionSize, sameWall, wallNames,
  type CaptureFormat, type CaptureResult, type CaptureTarget, type Resolution,
} from '../state/capture.ts'
import { errorMessage } from '../state/errors.ts'
import type { HomeSession } from '../state/session.ts'
import type { Store } from '../state/store.ts'
import { Modal } from './Modal.tsx'
import type { ThreeState } from './ThreePane.tsx'
import { notify, notifyError } from './toasts.tsx'

type View = CaptureTarget['view']

type Run =
  | { status: 'making'; scene: Scene; key: string }
  | { status: 'done'; scene: Scene; key: string; result: CaptureResult; url: string | null }
  | { status: 'failed'; scene: Scene; key: string; message: string }

/**
 * 캡처 창(CP-1~5). 3D, 평면도, 입면도를 고르고 미리 본 뒤 PNG나 PDF로 저장하거나 공유한다.
 * 고른 것이 바뀌면 그때의 장면으로 새로 만든다. 만드는 동안 에이전트 등이 집을 바꿔도 시작한 때의 장면으로 만들고,
 * 바뀐 것을 알려 다시 만들게 한다.
 */
export default function CaptureDialog({ session, levelId, three, screen, initialView, saver, onClose }: {
  session: HomeSession
  levelId: string
  three: Store<ThreeState>
  /** 3D 이미지의 비율을 맞출 화면 크기(CSS 픽셀). 창을 열기 전에 잰다. */
  screen: { width: number; height: number }
  initialView: View
  saver: FileSaver
  onClose(): void
}) {
  const { scene, title } = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const ids = useId()
  const [view, setView] = useState<View>(initialView)
  const [names, setNames] = useState(true)
  const [dimensions, setDimensions] = useState(true)
  const [gaps, setGaps] = useState(false)
  const rooms = Object.values(scene.rooms).filter((r) => r.levelId === levelId)
    .sort((a, b) => (a.name || '방').localeCompare(b.name || '방', 'ko'))
  const [chosenPlanRoom, setPlanRoom] = useState<string | null>(null)
  const planRoom = chosenPlanRoom !== null && findEntity(scene, 'rooms', chosenPlanRoom) ? chosenPlanRoom : null
  const [chosenRoom, setRoom] = useState<string | null>(null)
  const elevationRoom = chosenRoom !== null && findEntity(scene, 'rooms', chosenRoom) ? chosenRoom : rooms[0]?.id ?? null
  const walls = useMemo(() => (elevationRoom ? elevationWalls(scene, elevationRoom) : []), [scene, elevationRoom])
  const labels = useMemo(() => wallNames(walls), [walls])
  const [chosenWall, setWall] = useState<ElevationWall | null>(null)
  const wallIndex = Math.max(0, chosenWall ? walls.findIndex((w) => sameWall(w, chosenWall)) : 0)
  const wall = walls[wallIndex] ?? null
  const [chosenFormat, setFormat] = useState<'png' | 'pdf'>('png')
  const format = view === '3d' ? 'png' : chosenFormat
  const [page, setPage] = useState<PdfPage>({ scale: DEFAULT_SCALE as PdfScale, paper: 'A4', orientation: 'landscape' })
  const [resolution, setResolution] = useState<Resolution>('screen')
  const [limit, setLimit] = useState<{ maxSide: number; maxPixels: number } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [run, setRun] = useState<Run | null>(null)
  const serial = useRef(0)

  // 고른 방은 창을 연 동안 에이전트가 지우지 못하게 한다.
  const usedRoom = view === 'elevation' ? elevationRoom : view === 'plan' ? planRoom : null
  useEffect(() => (usedRoom ? session.use({ kind: 'rooms', id: usedRoom }) : undefined), [session, usedRoom])

  useEffect(() => {
    if (view !== '3d' || limit) return
    let live = true
    void import('@home-renderer/renderer-3d').then(({ captureLimit }) => captureLimit()).then((l) => { if (live) setLimit(l) }, () => {})
    return () => { live = false }
  }, [view, limit])
  useEffect(() => {
    // 처리기와 글꼴은 PDF를 고른 뒤에만 받는다.
    if (format === 'pdf') preloadPdf().catch(() => {})
  }, [format])

  const sizes = useMemo(() => Object.fromEntries((Object.keys(RESOLUTION_LABEL) as Resolution[]).map((r) => {
    const size = resolutionSize(r, screen, window.devicePixelRatio || 1)
    const fits = !limit || (size.width <= limit.maxSide && size.height <= limit.maxSide && size.width * size.height <= limit.maxPixels)
    return [r, { ...size, fits }]
  })) as Record<Resolution, { width: number; height: number; fits: boolean }>, [screen, limit])

  const target: CaptureTarget | null = view === '3d'
    ? (() => {
      const { mode, viewpoint } = three.get()
      const { width, height } = sizes[resolution]
      return { view, levelId, mode, viewpoint, width, height }
    })()
    : view === 'plan'
      ? { view, levelId, roomId: planRoom, gaps: planRoom !== null && gaps, names, dimensions }
      : elevationRoom && wall ? { view, roomId: elevationRoom, wall, wallName: labels[wallIndex]!, names, dimensions } : null
  const captureFormat: CaptureFormat = format === 'pdf' ? { type: 'pdf', page } : { type: 'png' }
  // 장면은 넣지 않는다. 집이 바뀌었다고 저절로 다시 만들지 않고 알린다.
  const key = target && JSON.stringify([target.view === 'elevation' ? { ...target, wall: [target.wall.wallId, target.wall.side, target.wall.at] } : target, captureFormat, attempt])

  useEffect(() => {
    if (!target || !key) return
    const id = ++serial.current
    // 시작한 때의 장면과 이름. 만드는 동안 바뀌어도 이것으로 만든다.
    const { scene: start, title: home } = session.getSnapshot()
    setRun({ status: 'making', scene: start, key })
    const timer = setTimeout(() => {
      createCapture({ scene: start, homeTitle: home, target, format: captureFormat, date: new Date() }).then(
        (result) => {
          if (serial.current !== id) return
          setRun({ status: 'done', scene: start, key, result, url: result.ok && !result.pdf ? URL.createObjectURL(result.file.data) : null })
        },
        (error: unknown) => {
          if (serial.current !== id) return
          setRun({ status: 'failed', scene: start, key, message: failureText(error) })
        },
      )
    }, 0)
    return () => clearTimeout(timer)
  }, [key])
  const url = run?.status === 'done' ? run.url : null
  useEffect(() => (url ? () => URL.revokeObjectURL(url) : undefined), [url])
  // 닫으면 늦게 끝난 결과를 버린다.
  useEffect(() => () => { serial.current++ }, [])

  const result = run?.status === 'done' && run.key === key ? run.result : null
  const file = result?.ok ? result.file : null
  const changed = run !== null && run.scene !== scene
  const shareable = file !== null && saver.canShare(file)

  const save = async (share: boolean) => {
    if (!file) return
    try {
      const done = share ? await saver.share(file) : (saver.download(file), 'downloaded' as const)
      if (done === 'shared') notify('공유했습니다.')
      else if (done === 'downloaded') notify(`${file.name}: 내려받기를 시작했습니다.`)
    } catch (error) {
      notifyError(error)
    }
  }

  const making = target !== null && (!run || run.key !== key || run.status === 'making')
  // 화면 읽기 프로그램이 읽도록 늘 있는 알림 영역 하나에 문구만 바꿔 넣는다. 새로 붙인 영역은 읽지 않는 것이 있다.
  const live = [
    making ? '만드는 중입니다…' : result?.ok ? `미리 보기를 만들었습니다. ${result.file.name}` : '',
    changed && target ? '만들기 시작한 뒤 집이 바뀌었습니다. 이 그림은 시작한 때의 내용입니다.' : '',
  ].filter(Boolean).join(' ')
  const status = !target
    ? <p className="hint">{rooms.length === 0 ? '방이 없습니다. 벽으로 방을 닫으면 입면도를 만들 수 있습니다.' : '이 방에는 입면도로 볼 벽이 없습니다. 방을 이루는 벽이 이어져 있는지 확인해 주세요.'}</p>
    : run?.status === 'failed' && run.key === key
      ? (
        <div className="capture-status" role="alert">
          <p>만들지 못했습니다. {run.message}</p>
          <button type="button" onClick={() => setAttempt(attempt + 1)}>다시 시도</button>
        </div>
      )
      : null

  return (
    <Modal title="이미지·PDF로 저장" className="wide capture" onClose={onClose}
      actions={(
        <>
          <button type="button" onClick={onClose}>닫기</button>
          <button type="button" className={shareable ? '' : 'main'} disabled={!file} onClick={() => void save(false)}>내려받기</button>
          {shareable && <button type="button" className="main" onClick={() => void save(true)}>공유</button>}
        </>
      )}>
      <div className="capture-body">
        <div className="capture-options">
          <div className="segments" role="group" aria-label="만들 것">
            {(['3d', 'plan', 'elevation'] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{{ '3d': '3D', plan: '평면도', elevation: '입면도' }[v]}</button>
            ))}
          </div>

          {view === '3d' && (
            <>
              <div className="field">
                <label htmlFor={`${ids}-res`}>해상도</label>
                <select id={`${ids}-res`} value={resolution} onChange={(e) => setResolution(e.target.value as Resolution)}>
                  {(Object.keys(RESOLUTION_LABEL) as Resolution[]).map((r) => (
                    <option key={r} value={r} disabled={!sizes[r].fits}>
                      {RESOLUTION_LABEL[r]} ({sizes[r].width}×{sizes[r].height}){sizes[r].fits ? '' : ' - 이 기기에서는 만들 수 없음'}
                    </option>
                  ))}
                </select>
              </div>
              <p className="hint">지금 3D 화면의 시점과 보기 방법({three.get().mode === 'first-person' ? '걷기' : '둘러보기'})으로 찍습니다. 메뉴와 선택 표시는 들어가지 않습니다.</p>
            </>
          )}

          {view === 'plan' && (
            <div className="field">
              <label htmlFor={`${ids}-room`}>범위</label>
              <select id={`${ids}-room`} value={planRoom ?? ''} onChange={(e) => setPlanRoom(e.target.value || null)}>
                <option value="">층 전체</option>
                {rooms.map((r) => <option key={r.id} value={r.id}>{r.name || '방'}</option>)}
              </select>
            </div>
          )}

          {view === 'elevation' && (
            <>
              <div className="field">
                <label htmlFor={`${ids}-eroom`}>방</label>
                <select id={`${ids}-eroom`} value={elevationRoom ?? ''} onChange={(e) => { setRoom(e.target.value); setWall(null) }}>
                  {rooms.map((r) => <option key={r.id} value={r.id}>{r.name || '방'}</option>)}
                </select>
              </div>
              {elevationRoom && walls.length > 0 && (
                <WallPicker scene={scene} roomId={elevationRoom} walls={walls} labels={labels} chosen={wallIndex} onChoose={(i) => setWall(walls[i]!)} />
              )}
            </>
          )}

          {view !== '3d' && (
            <>
              <fieldset className="capture-checks">
                <legend>넣을 것</legend>
                <label><input type="checkbox" checked={dimensions} onChange={(e) => setDimensions(e.target.checked)} />치수</label>
                <label><input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} />이름</label>
                {view === 'plan' && planRoom !== null && (
                  <label><input type="checkbox" checked={gaps} disabled={!dimensions} onChange={(e) => setGaps(e.target.checked)} />가구 간격</label>
                )}
              </fieldset>
              <div className="segments" role="group" aria-label="파일 형식">
                <button type="button" aria-pressed={format === 'png'} onClick={() => setFormat('png')}>PNG</button>
                <button type="button" aria-pressed={format === 'pdf'} onClick={() => setFormat('pdf')}>PDF</button>
              </div>
              {format === 'pdf' && <PageFields page={page} onChange={setPage} />}
            </>
          )}
        </div>

        <div className="capture-preview">
          <p className="capture-live" role="status">{live}</p>
          {status}
          {result && !result.ok && (
            <div className="capture-status" role="alert">
              <p>{result.message}</p>
              {result.fits.length > 0 && (
                <div className="capture-fits" role="group" aria-label="들어가는 조합">
                  {result.fits.slice(0, 6).map((p) => <button key={pageLabel(p)} type="button" onClick={() => setPage(p)}>{pageLabel(p)}</button>)}
                </div>
              )}
            </div>
          )}
          {result?.ok && (
            <>
              {result.pdf
                ? <PagePreview drawing={result.pdf.drawing} layout={result.pdf.layout} label={`미리 보기: ${captureKind(run!.scene, target!)} ${pageLabel(result.pdf.layout.page)}`} />
                : url && <img src={url} alt={`미리 보기: ${captureKind(run!.scene, target!)}`} />}
              <p className="hint capture-name">{result.file.name}{result.size ? ` · ${result.size.width}×${result.size.height}px` : ''}</p>
              {result.notices.length > 0 && <ul className="capture-notices">{result.notices.map((n, i) => <li key={i}>{n}</li>)}</ul>}
            </>
          )}
          {changed && target && (
            <div className="capture-status">
              <button type="button" onClick={() => setAttempt(attempt + 1)}>지금 내용으로 다시 만들기</button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

function failureText(error: unknown): string {
  // 3D의 실패 이유(CaptureError)와 그리는 코드를 받지 못한 이유(CaptureLoadError)는 화면에 보여주려고 정한 문장이다.
  if (error instanceof Error && (error.name === 'CaptureError' || error.name === 'CaptureLoadError')) return error.message
  return errorMessage(error)
}

function PageFields({ page, onChange }: { page: PdfPage; onChange(page: PdfPage): void }) {
  const ids = useId()
  return (
    <div className="capture-page">
      <div className="field">
        <label htmlFor={`${ids}-scale`}>축척</label>
        <select id={`${ids}-scale`} value={page.scale} onChange={(e) => onChange({ ...page, scale: Number(e.target.value) as PdfScale })}>
          {PDF_SCALES.map((s) => <option key={s} value={s}>1:{s}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${ids}-paper`}>용지</label>
        <select id={`${ids}-paper`} value={page.paper} onChange={(e) => onChange({ ...page, paper: e.target.value as PaperSize })}>
          {(Object.keys(PAPER_SIZES) as PaperSize[]).map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${ids}-orient`}>방향</label>
        <select id={`${ids}-orient`} value={page.orientation} onChange={(e) => onChange({ ...page, orientation: e.target.value as Orientation })}>
          {(['landscape', 'portrait'] as const).map((o) => <option key={o} value={o}>{PAPER_LABEL[o]}</option>)}
        </select>
      </div>
    </div>
  )
}

/** 용지 위에 놓인 모습. PDF와 같은 배치(pdfLayout)로 그린다. 제목란의 글자는 PDF에만 있다. */
function PagePreview({ drawing, layout, label }: {
  drawing: Parameters<typeof drawDrawing>[1]
  layout: NonNullable<Extract<CaptureResult, { ok: true }>['pdf']>['layout']
  label: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  // 용지 1mm가 2픽셀. 기기 배율만큼 더 촘촘히 그린다.
  const k = 2 * Math.min(2, window.devicePixelRatio || 1)
  useEffect(() => {
    const element = canvas.current!
    element.width = Math.round(layout.width * k)
    element.height = Math.round(layout.height * k)
    const ctx = element.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, element.width, element.height)
    const scale = layout.page.scale
    drawDrawing(ctx, drawing, { pxPerMm: k / scale, origin: { x: -layout.offset.x * scale, y: -layout.offset.y * scale } })
    ctx.strokeStyle = '#1f2937'
    ctx.lineWidth = 0.35 * k
    const margin = 10 * k
    ctx.strokeRect(margin, margin, element.width - 2 * margin, element.height - 2 * margin)
    const title = (layout.area.y + layout.area.height + 4) * k
    ctx.beginPath()
    ctx.moveTo(margin, title)
    ctx.lineTo(element.width - margin, title)
    ctx.stroke()
  }, [drawing, layout, k])
  return <canvas ref={canvas} className="capture-page-preview" role="img" aria-label={label} />
}

/** 선분 둘레의 띠. 선은 넓이가 없어 누르기 어렵고 크기도 잴 수 없다. */
function band(a: { x: number; y: number }, b: { x: number; y: number }, width: number) {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
  const nx = (-(b.y - a.y) / length) * (width / 2)
  const ny = ((b.x - a.x) / length) * (width / 2)
  return [[a.x + nx, a.y + ny], [b.x + nx, b.y + ny], [b.x - nx, b.y - ny], [a.x - nx, a.y - ny]].map(([x, y]) => `${x},${y}`).join(' ')
}

/**
 * 입면도로 볼 벽을 평면도에서 눌러 고른다. 방 평면도 위에 벽면마다 누를 수 있는 선을 얹는다.
 * 같은 벽이 방에 두 군데로 닿으면 벽면도 둘이라 선이 겹칠 수 있다. 그때는 키보드나 목록으로 고른다.
 */
function WallPicker({ scene, roomId, walls, labels, chosen, onChoose }: {
  scene: Scene
  roomId: string
  walls: readonly ElevationWall[]
  labels: readonly string[]
  chosen: number
  onChoose(index: number): void
}) {
  const [image, setImage] = useState<{ url: string; x: number; y: number; width: number; height: number } | null>(null)
  const drawing = useMemo(() => planDrawing(scene, { roomId, names: true, dimensions: false }), [scene, roomId])
  useEffect(() => {
    let live = true
    let url: string | null = null
    if (!drawing.bounds) return
    drawingToPng(drawing, { pxPerMm: 0.08 }).then((png) => {
      if (!live) return
      url = URL.createObjectURL(png.blob)
      setImage({ url, x: png.origin.x, y: png.origin.y, width: png.width / png.pxPerMm, height: png.height / png.pxPerMm })
    }, () => {})
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [drawing])
  if (!image) return <p className="hint">평면도를 그리는 중입니다…</p>
  const hit = Math.max(image.width, image.height) / 25
  return (
    <div className="field">
      <span id={`walls-${roomId}`} className="field-label">벽 (평면도에서 누르세요)</span>
      <svg className="wall-picker" viewBox={`${image.x} ${image.y} ${image.width} ${image.height}`} role="group" aria-labelledby={`walls-${roomId}`}>
        <image href={image.url} x={image.x} y={image.y} width={image.width} height={image.height} />
        {walls.map((w, i) => (
          <g key={i} role="button" tabIndex={0} aria-pressed={i === chosen} aria-label={`${labels[i]} ${w.length.toLocaleString('ko-KR')}mm`}
            className="wall-choice" onClick={() => onChoose(i)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onChoose(i) } }}>
            <title>{labels[i]}</title>
            {w.wallIds.map((id) => {
              const wall = scene.walls[id]
              return wall && <polygon key={id} points={band(wall.start, wall.end, hit)} />
            })}
          </g>
        ))}
      </svg>
      <p className="hint">고른 벽: {labels[chosen]} ({walls[chosen]!.length.toLocaleString('ko-KR')}mm)</p>
    </div>
  )
}
