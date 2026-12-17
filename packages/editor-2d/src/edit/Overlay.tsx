import type { Point, SnapGuide, SnapType } from '@home-renderer/scene-core'
import { use, useId } from 'react'
import { FONT_FAMILY } from '../labels.ts'
import { DrawingIdContext, usePlanViewport } from '../PlanView.tsx'
import type { Edit } from './edits.ts'
import type { Handle } from './handles.ts'

const ACCENT = '#2563eb'
const MOVING = '#60a5fa'
const DRAFT = '#0f766e'
const GUIDE = '#db2777'
const ERROR = '#dc2626'
const PAPER = '#fff'

const path = (a: Point, b: Point) => `M${a.x} ${a.y}L${b.x} ${b.y}`

const snapNames: Record<SnapType, string> = {
  endpoint: '끝점', intersection: '교차점', line: '벽 위', axis: '수평·수직', grid: '격자',
}

/** 맞춤 종류마다 모양을 다르게 해서 색을 구분하지 못해도 알 수 있게 한다. */
function SnapMark({ at, type }: { at: Point; type: SnapType | null }) {
  const shapes: Record<SnapType, string> = {
    endpoint: 'M-6-6H6V6H-6Z', intersection: 'M-6-6L6 6M6-6L-6 6', line: 'M0-8L8 0L0 8L-8 0Z', axis: 'M-8 0H8M0-8V8', grid: 'M-5 0H5M0-5V5',
  }
  return (
    <g data-part="snap" data-type={type ?? 'none'} transform={`translate(${at.x} ${at.y})`}>
      {type ? (
        <>
          <path d={shapes[type]} fill="none" stroke={PAPER} strokeWidth="5" />
          <path d={shapes[type]} fill="none" stroke={GUIDE} strokeWidth="2" />
          {type !== 'grid' && (
            <text x="12" y="-12" fontSize="12" fill={GUIDE} stroke={PAPER} strokeWidth="3" paintOrder="stroke"
              fontFamily={FONT_FAMILY}>{snapNames[type]}</text>
          )}
        </>
      ) : <circle r="4" fill={DRAFT} stroke={PAPER} strokeWidth="2" />}
    </g>
  )
}

const icons: Record<Handle['shape'], string> = {
  point: '', side: '', body: '', move: 'M-5 0H5M0-5V5M-5 0l2-2M-5 0l2 2M5 0l-2-2M5 0l-2 2M0-5l-2 2M0-5l2 2M0 5l-2-2M0 5l2-2',
  rotate: 'M4-3A5 5 0 1 0 5 1M4.5-6V-2.5H1',
}

function HandleMark({ handle: { at, from, shape, target } }: { handle: Handle }) {
  const size = shape === 'move' || shape === 'rotate' ? 11 : 8
  return (
    <g data-part="handle" data-handle={'end' in target ? `${target.type}:${target.end}` : 'side' in target ? `${target.type}:${target.side}` : target.type}>
      {from && <path d={path(from, at)} stroke={ACCENT} strokeWidth="1.5" />}
      <g transform={`translate(${at.x} ${at.y})`}>
        {shape === 'side'
          ? <rect x={-size + 1} y={-size + 1} width={2 * size - 2} height={2 * size - 2} rx="3" fill={PAPER} stroke={ACCENT} strokeWidth="2.5" />
          : <circle r={size} fill={PAPER} stroke={ACCENT} strokeWidth="2.5" />}
        <path d={icons[shape]} fill="none" stroke={ACCENT} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </g>
  )
}

function Guides({ guides }: { guides: readonly SnapGuide[] }) {
  const { toScreen } = usePlanViewport()
  return guides.map(({ start, end }, i) => {
    const d = path(toScreen(start), toScreen(end))
    return (
      <g key={i} data-part="guide">
        <path d={d} stroke={PAPER} strokeWidth="4" opacity="0.8" />
        <path d={d} stroke={GUIDE} strokeWidth="1.5" strokeDasharray="6 4" />
      </g>
    )
  })
}

/** 안목 길이를 잰 면. 중심선과 헷갈리지 않도록 양 끝에 눈금을 둔다. */
function FaceLine({ start, end }: SnapGuide) {
  const d = Math.hypot(end.x - start.x, end.y - start.y)
  if (d < 1) return null
  const n = { x: (-(end.y - start.y) / d) * 6, y: ((end.x - start.x) / d) * 6 }
  const tick = (p: Point) => path({ x: p.x - n.x, y: p.y - n.y }, { x: p.x + n.x, y: p.y + n.y })
  const shape = path(start, end) + tick(start) + tick(end)
  return (
    <g data-part="face">
      <path d={shape} stroke={PAPER} strokeWidth="4.5" />
      <path d={shape} stroke={ACCENT} strokeWidth="2" />
    </g>
  )
}

/** 함께 옮겨지는 벽들. 선택하지 않은 벽도 움직이므로, 벽의 몸통 전체를 덧칠해 어디까지인지 보여준다. */
function Moving({ lines }: { lines: readonly MovingLine[] }) {
  const { toScreen, scale } = usePlanViewport()
  return lines.map(({ id, start, end, thickness }) => {
    const d = path(toScreen(start), toScreen(end))
    // 벽 위의 문·창이 비쳐 보이게 한다.
    return (
      <path key={id} data-part="moving" data-id={id} d={d} stroke={MOVING} strokeWidth={Math.max(4, thickness * scale) + 6} opacity="0.65" />
    )
  })
}

export interface MovingLine {
  id: string
  start: Point
  end: Point
  /** 경계선은 0 */
  thickness: number
}

interface Props {
  edit: Edit | null
  /** 지금 옮기고 있는 벽과 경계선의 미리보기 자리(평면 좌표) */
  moving: readonly MovingLine[]
  /** 이어 그릴 점과 닫을 수 있는 시작점(평면 좌표) */
  chain: readonly Point[]
  handles: readonly Handle[]
  /** 축척을 맞추려고 찍은 점(평면 좌표)과 그 사이의 설명 */
  marks: readonly Point[]
  markText: string
  /** 손가락의 화면 좌표. 있으면 가려진 곳을 돋보기로 보여준다. */
  finger: Point | null
  /** 돋보기 가운데에 둘 평면 좌표 */
  focus: Point | null
  drawing: boolean
  /** 안목 길이를 잰 면(평면 좌표) */
  face: SnapGuide | null
}

export function Overlay({ edit, moving, chain, handles, marks, markText, finger, focus, drawing, face }: Props) {
  const view = usePlanViewport()
  const id = useId()
  const to = view.toScreen
  const line = edit?.ghost && (drawing || edit.problem) ? edit.ghost : null
  const color = edit?.problem ? ERROR : DRAFT
  const [first, second] = marks
  return (
    <g pointerEvents="none" fill="none">
      <g id={id}>
        <Moving lines={moving} />
        {edit && <Guides guides={edit.guides} />}
        {line && (
          <>
            <path d={path(to(line.start), to(line.end))} stroke={PAPER} strokeWidth="5" />
            <path data-part="draft" data-problem={edit?.problem ? '' : undefined} d={path(to(line.start), to(line.end))}
              stroke={color} strokeWidth="2.5" strokeDasharray={edit?.problem ? '7 5' : undefined} />
          </>
        )}
        {face && <FaceLine start={to(face.start)} end={to(face.end)} />}
        {chain.map((p, i) => {
          const { x, y } = to(p)
          return <circle key={i} data-part="chain" cx={x} cy={y} r={i === 0 && chain.length > 1 ? 7 : 5} fill={PAPER} stroke={DRAFT} strokeWidth="2.5" />
        })}
        {first && second && (
          <>
            <path d={path(to(first), to(second))} stroke={PAPER} strokeWidth="5" />
            <path data-part="scale-line" d={path(to(first), to(second))} stroke={GUIDE} strokeWidth="2" />
          </>
        )}
        {marks.map((p, i) => {
          const { x, y } = to(p)
          return (
            <g key={i} data-part="scale-mark" transform={`translate(${x} ${y})`}>
              <circle r="11" fill="rgb(255 255 255 / .5)" stroke={GUIDE} strokeWidth="2.5" />
              <path d="M-16 0H-4M4 0H16M0-16V-4M0 4V16" stroke={GUIDE} strokeWidth="2" />
            </g>
          )
        })}
        {edit?.mark && <SnapMark at={to(edit.mark.point)} type={edit.mark.type} />}
      </g>
      {handles.filter((h) => h.shape !== 'body').map((handle, i) => <HandleMark key={i} handle={handle} />)}
      <g fontFamily={FONT_FAMILY} fontSize="13" fontWeight="600" textAnchor="middle" fill={DRAFT} stroke={PAPER} strokeWidth="4"
        strokeLinejoin="round" paintOrder="stroke">
        {edit?.measures.map(({ at, text, note }, i) => {
          const { x, y } = to(at)
          return (
            <g key={i}>
              {note && <text data-part="measure-note" x={x} y={y - 28} fontSize="11">{note}</text>}
              <text data-part="measure" x={x} y={y - 12}>{text}</text>
            </g>
          )
        })}
        {first && second && markText && (
          <text x={(to(first).x + to(second).x) / 2} y={(to(first).y + to(second).y) / 2 - 12}>{markText}</text>
        )}
      </g>
      {finger && focus && <Loupe finger={finger} focus={to(focus)} overlayId={id} />}
    </g>
  )
}

const LOUPE = 62
const ZOOM = 2

/** 손가락에 가려진 곳을 두 배로 키워 보여준다. 손가락 위쪽에 두고, 자리가 없으면 옆에 둔다. */
function Loupe({ finger, focus, overlayId }: { finger: Point; focus: Point; overlayId: string }) {
  const { width, height } = usePlanViewport()
  const drawingId = use(DrawingIdContext)
  const clip = useId()
  const gap = LOUPE + 56
  const margin = LOUPE + 4
  // 위쪽은 도구 안내가 덮고 있어 넉넉히 비운다.
  const above = finger.y - gap >= margin + 90
  const inside = (value: number, size: number) => Math.max(margin, Math.min(size - margin, value))
  const x = above ? inside(finger.x, width) : finger.x > width / 2 ? inside(finger.x - gap, width) : inside(finger.x + gap, width)
  const y = above ? finger.y - gap : inside(Math.max(finger.y, margin + 90), height)
  return (
    <g data-part="loupe">
      <clipPath id={clip}><circle cx={x} cy={y} r={LOUPE} /></clipPath>
      <circle cx={x} cy={y} r={LOUPE} fill={PAPER} />
      <g clipPath={`url(#${clip})`}>
        <g transform={`translate(${x} ${y}) scale(${ZOOM}) translate(${-focus.x} ${-focus.y})`}>
          <use href={`#${drawingId}`} />
          <use href={`#${overlayId}`} />
        </g>
        <path d={`M${x - LOUPE} ${y}H${x - 10}M${x + 10} ${y}H${x + LOUPE}M${x} ${y - LOUPE}V${y - 10}M${x} ${y + 10}V${y + LOUPE}`}
          stroke="#111827" strokeWidth="1" opacity="0.45" />
      </g>
      <circle cx={x} cy={y} r={LOUPE} stroke="#1f2937" strokeWidth="2.5" />
    </g>
  )
}
