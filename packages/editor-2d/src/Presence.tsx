import { signedArea, type Point, type Selection } from '@home-renderer/scene-core'
import { use, useEffect, useRef } from 'react'
import { FONT_FAMILY } from './labels.ts'
import type { Plan } from './plan.ts'
import { PlanContext, usePlanViewport } from './PlanView.tsx'

/** 다른 사람(다른 탭) 한 명의 표시. collab의 접속 상태에서 만든다. */
export interface PresenceMark {
  /** 탭마다 다른 열쇠(collab의 clientId) */
  key: string
  /** 이름. 없으면 '이름 없음' */
  name: string | null
  /** 그 사람의 색(CSS) */
  color: string
  /** 평면도 위의 커서(mm). 없으면 그리지 않는다. */
  cursor?: Point | null | undefined
  /** 그 사람이 고른 요소. 지금 층에 없으면 그리지 않는다. */
  selection?: Selection | undefined
}

export interface PresenceLayerProps {
  marks: readonly PresenceMark[]
  /**
   * 이 화면의 커서가 평면도 위에서 움직일 때 그 자리(mm, 정수)를 알린다. 평면도를 벗어나면 null.
   * 다른 사람에게 보낼 내 커서다(collab의 presence.setLocal({ cursor })).
   */
  onCursor?: ((point: Point | null) => void) | undefined
}

const PAPER = '#fff'
const UNKNOWN = '이름 없음'
const TAG_HEIGHT = 18

/** 글자 폭의 어림. 한글 등 넓은 글자는 12px, 나머지는 7px(12px 글꼴) */
const textWidth = (text: string) => [...text].reduce((w, ch) => w + (ch.codePointAt(0)! >= 0x1100 ? 12 : 7), 0)

/**
 * 다른 사람의 커서, 선택, 이름표(M3-9, RT-2). PlanView나 PlanEditor의 children으로 넣는다.
 * 선택은 그 사람의 색 점선으로, 커서는 화살표와 이름표로 그린다. 눌리지 않는다.
 * 끄는 중인 물체는 PlanEditor의 ghosts로 따로 넘긴다.
 */
export function PresenceLayer({ marks, onCursor }: PresenceLayerProps) {
  const view = usePlanViewport()
  const plan = use(PlanContext)
  const group = useRef<SVGGElement>(null)
  const latest = useRef({ view, onCursor })
  latest.current = { view, onCursor }

  const wantsCursor = onCursor !== undefined
  useEffect(() => {
    const svg = group.current?.ownerSVGElement
    if (!svg || !wantsCursor) return
    let last: string | null = null
    const tell = (point: Point | null) => {
      const key = point ? `${point.x},${point.y}` : ''
      if (key === last) return
      last = key
      latest.current.onCursor?.(point)
    }
    const move = (event: PointerEvent) => {
      const box = svg.getBoundingClientRect()
      const p = latest.current.view.toPlan({ x: event.clientX - box.left, y: event.clientY - box.top })
      tell({ x: Math.round(p.x), y: Math.round(p.y) })
    }
    const leave = () => tell(null)
    svg.addEventListener('pointermove', move, { passive: true })
    svg.addEventListener('pointerdown', move, { passive: true })
    svg.addEventListener('pointerleave', leave)
    svg.addEventListener('pointercancel', leave)
    return () => {
      svg.removeEventListener('pointermove', move)
      svg.removeEventListener('pointerdown', move)
      svg.removeEventListener('pointerleave', leave)
      svg.removeEventListener('pointercancel', leave)
      tell(null)
    }
    // 커서를 알릴지만 바뀔 때 다시 붙인다. 화면 변환과 콜백은 latest로 읽는다.
  }, [wantsCursor])

  return (
    <g ref={group} pointerEvents="none" fontFamily={FONT_FAMILY} data-part="presence" aria-hidden>
      {marks.map((mark) => {
        if (!mark.selection || !plan) return null
        const shape = selectionShape(plan, mark.selection)
        if (!shape) return null
        const loops = shape.loops.map((loop) => loop.map(view.toScreen))
        const d = loops.map((l) => `M${l.map((p) => `${p.x} ${p.y}`).join('L')}${shape.closed ? 'Z' : ''}`).join('')
        const top = loops.flat().reduce((a, b) => (b.y < a.y ? b : a))
        return (
          <g key={`sel:${mark.key}`} data-part="presence-selection" data-id={mark.selection.id} data-color={mark.color}>
            <path d={d} fill="none" stroke={PAPER} strokeWidth="6" strokeLinejoin="round" strokeLinecap="round" />
            <path d={d} fill="none" stroke={mark.color} strokeWidth="2.5" strokeDasharray="6 4" strokeLinejoin="round" strokeLinecap="round" />
            <Tag x={top.x} y={top.y - 6} anchor="middle" color={mark.color} text={mark.name ?? UNKNOWN} />
          </g>
        )
      })}
      {marks.map((mark) => {
        if (!mark.cursor) return null
        const at = view.toScreen(mark.cursor)
        return (
          <g key={`cur:${mark.key}`} data-part="presence-cursor" data-color={mark.color} transform={`translate(${at.x} ${at.y})`}>
            <path d="M0 0L0 15L4 11L7 18L10 17L7 10L12 10Z" fill={mark.color} stroke={PAPER} strokeWidth="1.5" strokeLinejoin="round" />
            <Tag x={12} y={30} anchor="start" color={mark.color} text={mark.name ?? UNKNOWN} />
          </g>
        )
      })}
    </g>
  )
}

/** 색 바탕에 흰 글의 이름표. y는 아래쪽 끝이다. */
function Tag({ x, y, anchor, color, text }: { x: number; y: number; anchor: 'start' | 'middle'; color: string; text: string }) {
  const width = textWidth(text) + 10
  const left = anchor === 'middle' ? x - width / 2 : x
  return (
    <g data-part="presence-name">
      <rect x={left} y={y - TAG_HEIGHT} width={width} height={TAG_HEIGHT} rx="4" fill={color} stroke={PAPER} strokeWidth="1" />
      <text x={left + width / 2} y={y - TAG_HEIGHT / 2 + 0.5} textAnchor="middle" dominantBaseline="central" fontSize="12" fontWeight="600" fill={PAPER}>
        {text}
      </text>
    </g>
  )
}

/** 고른 요소의 윤곽(mm). 지금 층에 없거나 그릴 모양이 없으면 null */
function selectionShape(plan: Plan, selection: NonNullable<Selection>): { loops: Point[][]; closed: boolean } | null {
  const { kind, id } = selection
  if (kind === 'walls') {
    const wall = plan.walls.find((w) => w.wall.id === id)
    return wall ? { loops: wall.pieces, closed: true } : null
  }
  if (kind === 'dividers') {
    const divider = plan.dividers.find((d) => d.id === id)
    return divider ? { loops: [[divider.start, divider.end]], closed: false } : null
  }
  if (kind === 'rooms') {
    const face = plan.rooms.find((r) => r.room.id === id)?.face
    if (!face) return null
    const loops = (face.inner.length > 0 ? face.inner.flatMap((p) => [p.outline, ...p.holes]) : [face.outline, ...face.holes])
      .filter((l) => signedArea(l) !== 0)
    return loops.length > 0 ? { loops, closed: true } : null
  }
  const item = plan.stack.find((s) => s.kind === kind && s.entity.id === id)
  return item ? { loops: [item.outline], closed: true } : null
}
