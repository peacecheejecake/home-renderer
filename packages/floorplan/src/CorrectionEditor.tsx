import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Point } from '@home-renderer/scene-core'
import { encodeCanvas, releaseCanvas, renderEdit, shrinkCanvas, type ImageResult } from './canvas.ts'
import {
  dragRect, flattenedSize, frameSize, imageCorners, INITIAL_EDIT, MAX_ANGLE, planRender, resolveCrop, rotateQuarter,
  withAngle, withCorners, withCrop, type Direction, type ImageEdit, type Size,
} from './edit.ts'
import { FloorplanImageError } from './errors.ts'
import type { ImageFormat } from './format.ts'
import { clampMaxSide, fitWithin } from './limits.ts'
import { compose, invert, rotation, scaling, transform, translation, type Quad } from './matrix.ts'

interface CorrectionEditorProps {
  source: HTMLCanvasElement
  format: ImageFormat
  maxSide: number | undefined
  onComplete: (result: ImageResult) => void
  onCancel: () => void
  onError: ((error: FloorplanImageError) => void) | undefined
  onChangePage: (() => void) | undefined
}

type Mode = 'crop' | 'corners'

/** 미리보기는 화면보다 조금 크게만 만들어 휴대폰에서도 끄는 동안 바로 따라오게 한다. */
const PREVIEW_SIDE = 1400
/** 이미지 모서리의 손잡이가 화면 밖으로 나가지 않을 여백 (CSS 픽셀) */
const STAGE_PADDING = 28

const CORNER_NAMES = ['왼쪽 위', '오른쪽 위', '오른쪽 아래', '왼쪽 아래'] as const

/** 화면에 보이는 방향 기준의 자르기 손잡이 */
const CROP_HANDLES: readonly (Direction & { name: string })[] = [
  { x: -1, y: -1, name: '왼쪽 위' }, { x: 0, y: -1, name: '위쪽' }, { x: 1, y: -1, name: '오른쪽 위' },
  { x: 1, y: 0, name: '오른쪽' }, { x: 1, y: 1, name: '오른쪽 아래' }, { x: 0, y: 1, name: '아래쪽' },
  { x: -1, y: 1, name: '왼쪽 아래' }, { x: -1, y: 0, name: '왼쪽' },
]

const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
}

const toPath = (points: readonly Point[]) => `M${points.map((p) => `${p.x} ${p.y}`).join('L')}Z`

/** 화면에서 끈 만큼(화면 픽셀)을 시작 시점의 보정에 적용한다. 적용할 수 없으면 null */
type DragEdit = (start: ImageEdit, delta: Point) => ImageEdit | null

export function CorrectionEditor(props: CorrectionEditorProps) {
  const { source, format, maxSide, onComplete, onCancel, onError, onChangePage } = props
  const size = useMemo<Size>(() => ({ width: source.width, height: source.height }), [source])
  const [edit, setEdit] = useState<ImageEdit>(INITIAL_EDIT)
  const [mode, setMode] = useState<Mode>('crop')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<FloorplanImageError | null>(null)
  const { ref: stage, size: available } = useElementSize()

  const corners = mode === 'crop' ? edit.corners : null
  const { preview, failure } = usePreview(source, size, corners)

  // 원근 보정 화면은 원본을, 자르기 화면은 원근과 미세 회전을 마친 이미지를 자르지 않고 보여준다
  const view: ImageEdit = mode === 'crop'
    ? { ...edit, crop: null }
    : { ...INITIAL_EDIT, quarterTurns: edit.quarterTurns }
  const flat = flattenedSize(size, view.corners)
  const frame = frameSize(size, view)
  const plan = planRender(size, view, Number.MAX_SAFE_INTEGER)
  const zoom = available && Math.max(0.001, Math.min(
    (available.width - STAGE_PADDING * 2) / plan.width, (available.height - STAGE_PADDING * 2) / plan.height,
  ))
  const toScreen = compose(scaling(zoom || 1), invert(plan.toFrame))
  const toFrame = invert(toScreen)

  // 끄기는 시작 시점의 값에 전체 이동량을 더한다. 매번 더하면 한도에 닿았을 때 손가락과 어긋난다.
  const drag = useRef<{ id: number; from: Point; start: ImageEdit } | null>(null)

  // 저장하는 동안 화면이 사라지면 멈춘다
  const saveAbort = useRef<AbortController | null>(null)
  useEffect(() => () => saveAbort.current?.abort(), [])

  const save = async () => {
    const abort = new AbortController()
    saveAbort.current = abort
    drag.current = null
    setSaving(true)
    setError(null)
    try {
      // 처리하는 동안 화면이 멈추므로 안내를 먼저 그리게 한다
      await new Promise((resolve) => setTimeout(resolve, 30))
      abort.signal.throwIfAborted()
      const canvas = await renderEdit(source, size, edit, { maxSide: clampMaxSide(maxSide), signal: abort.signal })
      const result = await encodeCanvas(canvas, format).finally(() => releaseCanvas(canvas))
      if (!abort.signal.aborted) onComplete(result)
    } catch (cause) {
      if (abort.signal.aborted) return
      const known = cause instanceof FloorplanImageError ? cause : new FloorplanImageError('MEMORY', cause)
      setError(known)
      onError?.(known)
    } finally {
      if (!abort.signal.aborted) setSaving(false)
    }
  }

  const cancelDrag = () => {
    if (drag.current) setEdit(drag.current.start)
    drag.current = null
  }
  /** 끄는 중에 단추나 슬라이더로 바꾸면 끌기를 끝낸다. 손잡이가 사라져 뗀 것을 모르거나, 바꾼 값을 끌기가 덮어쓰지 않게 한다. */
  const change = (next: ImageEdit) => {
    drag.current = null
    setEdit(next)
  }
  const changeMode = (next: Mode) => {
    drag.current = null
    setMode(next)
  }
  const handleProps = (label: string, apply: DragEdit) => ({
    role: 'button',
    tabIndex: saving ? -1 : 0,
    'aria-label': label,
    onPointerDown: (event: PointerEvent<SVGElement>) => {
      if (saving || drag.current || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, from: { x: event.clientX, y: event.clientY }, start: edit }
    },
    onPointerMove: (event: PointerEvent<SVGElement>) => {
      const current = drag.current
      if (current?.id !== event.pointerId) return
      const next = apply(current.start, { x: event.clientX - current.from.x, y: event.clientY - current.from.y })
      if (next) setEdit(next)
    },
    onPointerUp: (event: PointerEvent<SVGElement>) => {
      if (drag.current?.id === event.pointerId) drag.current = null
    },
    onPointerCancel: (event: PointerEvent<SVGElement>) => {
      if (drag.current?.id === event.pointerId) cancelDrag()
    },
    onKeyDown: (event: KeyboardEvent<SVGElement>) => {
      if (event.key === 'Escape' && drag.current) {
        event.stopPropagation()
        cancelDrag()
        return
      }
      const arrow = ARROWS[event.key]
      if (!arrow || saving || drag.current) return
      event.preventDefault()
      const step = event.shiftKey ? 10 : 1
      const next = apply(edit, { x: arrow.x * step, y: arrow.y * step })
      if (next) setEdit(next)
    },
  })

  /** 화면에서의 이동량을 frame 좌표의 이동량으로 바꾼다. */
  const toFrameDelta = (delta: Point): Point => {
    const origin = transform(toFrame, { x: 0, y: 0 })
    const moved = transform(toFrame, delta)
    return { x: moved.x - origin.x, y: moved.y - origin.y }
  }
  const dragCorner = (index: number): DragEdit => (start, delta) => {
    const by = toFrameDelta(delta)
    const moved = (start.corners ?? imageCorners(size)).map((p, i) =>
      i === index ? { x: p.x + by.x, y: p.y + by.y } : p) as unknown as Quad
    return withCorners(start, size, moved)
  }
  const dragCrop = (onScreen: Direction): DragEdit => (start, delta) => {
    const turned = transform(rotation(-90 * start.quarterTurns), onScreen)
    const direction = { x: Math.round(turned.x), y: Math.round(turned.y) } as Direction
    const minimum = Math.max(1, Math.min(frame.width, frame.height) / 50)
    return withCrop(start, size, dragRect(resolveCrop(frame, start.crop), direction, toFrameDelta(delta), frame, minimum))
  }

  const crop = resolveCrop(frame, edit.crop)
  const cropOnScreen = [
    { x: crop.x, y: crop.y }, { x: crop.x + crop.width, y: crop.y + crop.height },
  ].map((p) => transform(toScreen, p)) as [Point, Point]
  const left = Math.min(cropOnScreen[0].x, cropOnScreen[1].x)
  const top = Math.min(cropOnScreen[0].y, cropOnScreen[1].y)
  const right = Math.max(cropOnScreen[0].x, cropOnScreen[1].x)
  const bottom = Math.max(cropOnScreen[0].y, cropOnScreen[1].y)

  const outline: readonly Point[] = mode === 'crop'
    ? [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
    : (edit.corners ?? imageCorners(size)).map((p) => transform(toScreen, p))
  const screen = { width: plan.width * (zoom || 1), height: plan.height * (zoom || 1) }
  const screenCorners = imageCorners(screen)

  const result = planRender(size, edit, clampMaxSide(maxSide))
  const imageMatrix = preview && compose(
    toScreen,
    translation(frame.width / 2, frame.height / 2), rotation(view.angle), translation(-flat.width / 2, -flat.height / 2),
    scaling(flat.width / preview.width, flat.height / preview.height),
  )
  const shown = error ?? failure

  return (
    <>
      <div className="fpi-tabs" role="group" aria-label="보정 방법">
        <button type="button" aria-pressed={mode === 'crop'} disabled={saving} onClick={() => changeMode('crop')}>자르기·회전</button>
        <button type="button" aria-pressed={mode === 'corners'} disabled={saving} onClick={() => changeMode('corners')}>원근 보정</button>
      </div>

      <div className="fpi-stage" ref={stage}>
        {zoom !== null && (
          <div className="fpi-paper" style={screen}>
            <div className="fpi-clip">
              {preview && imageMatrix && (
                <PreviewCanvas
                  canvas={preview}
                  transform={`matrix(${[0, 3, 1, 4, 2, 5].map((i) => imageMatrix[i]).join(',')})`}
                />
              )}
            </div>
            <svg className="fpi-overlay" width={screen.width} height={screen.height}>
              <path className="fpi-shade" fillRule="evenodd" d={toPath(screenCorners) + toPath(outline)} />
              {mode === 'crop' && (
                <path
                  className="fpi-grid"
                  d={[1, 2].map((i) => {
                    const x = left + ((right - left) * i) / 3
                    const y = top + ((bottom - top) * i) / 3
                    return `M${x} ${top}V${bottom}M${left} ${y}H${right}`
                  }).join('')}
                />
              )}
              {mode === 'crop'
                ? (
                  <path
                    className="fpi-outline fpi-movable"
                    d={toPath(outline)}
                    {...handleProps('자르기 영역 옮기기', dragCrop({ x: 0, y: 0 }))}
                  />
                )
                : <path className="fpi-outline" d={toPath(outline)} />}
              {mode === 'crop'
                ? CROP_HANDLES.map((handle) => (
                  <Handle
                    key={handle.name}
                    x={handle.x < 0 ? left : handle.x > 0 ? right : (left + right) / 2}
                    y={handle.y < 0 ? top : handle.y > 0 ? bottom : (top + bottom) / 2}
                    {...handleProps(`자르기 ${handle.name}`, dragCrop(handle))}
                  />
                ))
                : outline.map((p, i) => (
                  <Handle
                    key={i}
                    x={p.x}
                    y={p.y}
                    // 돌려서 보고 있으면 화면에 보이는 위치로 부른다
                    {...handleProps(`${CORNER_NAMES[(i + edit.quarterTurns) % 4]} 모서리`, dragCorner(i))}
                  />
                ))}
            </svg>
          </div>
        )}
        {!preview && !shown && <p className="fpi-status" role="status">미리보기를 만드는 중입니다…</p>}
      </div>

      <div className="fpi-tools">
        {mode === 'crop'
          ? (
            <div className="fpi-row fpi-angle">
              <label>
                <span>기울기</span>
                <input
                  type="range" min={-MAX_ANGLE} max={MAX_ANGLE} step={0.1} value={edit.angle} disabled={saving}
                  onChange={(event) => change(withAngle(edit, event.currentTarget.valueAsNumber))}
                />
              </label>
              <button
                type="button" aria-label="왼쪽으로 0.1도" disabled={saving}
                onClick={() => change(withAngle(edit, Math.round(edit.angle * 10 - 1) / 10))}
              >−</button>
              <output>{edit.angle.toFixed(1)}°</output>
              <button
                type="button" aria-label="오른쪽으로 0.1도" disabled={saving}
                onClick={() => change(withAngle(edit, Math.round(edit.angle * 10 + 1) / 10))}
              >+</button>
            </div>
          )
          : <p className="fpi-hint">네 점을 도면의 모서리에 맞추면 반듯하게 펴집니다. 점을 옮기면 자르기 영역은 지워집니다.</p>}
        <div className="fpi-row">
          <button type="button" disabled={saving} onClick={() => change(rotateQuarter(edit, -1))}>왼쪽으로 90도</button>
          <button type="button" disabled={saving} onClick={() => change(rotateQuarter(edit, 1))}>오른쪽으로 90도</button>
          <button type="button" disabled={saving || edit === INITIAL_EDIT} onClick={() => change(INITIAL_EDIT)}>처음 상태로</button>
          {onChangePage && <button type="button" disabled={saving} onClick={onChangePage}>다른 쪽</button>}
        </div>
      </div>

      {shown && <p className="fpi-error" role="alert">{shown.message}</p>}
      <footer className="fpi-footer">
        <span role="status">{saving ? '적용하는 중입니다…' : `결과 ${result.width} × ${result.height}픽셀`}</span>
        <button type="button" onClick={onCancel}>취소</button>
        <button type="button" className="fpi-primary" disabled={saving} onClick={() => void save()}>적용</button>
      </footer>
    </>
  )
}

function Handle({ x, y, ...props }: { x: number; y: number } & React.SVGProps<SVGGElement>) {
  return (
    <g className="fpi-handle" transform={`translate(${x} ${y})`} {...props}>
      <circle className="fpi-handle-area" r={22} />
      <circle className="fpi-handle-ring" r={13} />
      <circle className="fpi-handle-dot" r={8} />
    </g>
  )
}

function PreviewCanvas({ canvas, transform: matrix }: { canvas: HTMLCanvasElement; transform: string }) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { host.current!.replaceChildren(canvas) }, [canvas])
  return <div ref={host} className="fpi-preview" style={{ transform: matrix }} />
}

function useElementSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<Size | null>(null)
  useLayoutEffect(() => {
    const element = ref.current!
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, size }
}

/** 원근까지만 적용한 미리보기. 회전은 CSS로 보여주므로 각도를 바꿀 때 다시 그리지 않는다. */
function usePreview(source: HTMLCanvasElement, size: Size, corners: Quad | null) {
  const [small, setSmall] = useState<HTMLCanvasElement | null>(null)
  const [preview, setPreview] = useState<HTMLCanvasElement | null>(null)
  const [failure, setFailure] = useState<FloorplanImageError | null>(null)

  useEffect(() => {
    let canvas: HTMLCanvasElement | undefined
    try {
      canvas = shrinkCanvas(source, fitWithin(size.width, size.height, PREVIEW_SIDE))
      setSmall(canvas)
    } catch (cause) {
      setFailure(cause instanceof FloorplanImageError ? cause : new FloorplanImageError('MEMORY', cause))
    }
    return () => {
      setSmall(null)
      if (canvas) releaseCanvas(canvas)
    }
  }, [source, size])

  useEffect(() => {
    if (!small || !corners) return
    const abort = new AbortController()
    let canvas: HTMLCanvasElement | undefined
    renderEdit(small, size, { ...INITIAL_EDIT, corners }, { maxSide: PREVIEW_SIDE, signal: abort.signal }).then((result) => {
      if (abort.signal.aborted) return releaseCanvas(result)
      canvas = result
      setPreview(result)
    }).catch((cause: unknown) => {
      if (abort.signal.aborted) return
      setFailure(cause instanceof FloorplanImageError ? cause : new FloorplanImageError('MEMORY', cause))
    })
    return () => {
      abort.abort()
      setPreview(null)
      if (canvas) releaseCanvas(canvas)
    }
  }, [small, size, corners])

  return { preview: corners ? preview : small, failure }
}
