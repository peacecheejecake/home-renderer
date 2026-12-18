import {
  bodyOutline, doorSwing, findEntity, openingOutline, type BodyFace, type Conflict, type ConflictKind, type Point, type Scene,
} from '@home-renderer/scene-core'
import type { KeyboardEvent } from 'react'
import { FONT_FAMILY } from '../labels.ts'
import { usePlanViewport } from '../PlanView.tsx'
import { conflictNames, faceNames, type Clearance } from './clearance.ts'
import { formatLength } from './edits.ts'

const GAP = '#0f766e'
const OVERLAP = '#b91c1c'
const CONFLICT = '#dc2626'
const DOOR = '#c2410c'
const GHOST = '#7c3aed'
const PAPER = '#fff'

const path = (points: readonly Point[], closed = true) => `M${points.map((p) => `${p.x} ${p.y}`).join('L')}${closed ? 'Z' : ''}`

interface Box { x: number; y: number; w: number; h: number }
const hits = (a: Box, b: Box) => Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h

/** 글자 하나의 대략의 폭(px). 숫자와 쉼표, mm만 쓰므로 넉넉히 잡는다. */
const CHAR = 7.6
const LABEL_HEIGHT = 20

/**
 * 간격 숫자의 자리. 재는 선의 가운데에 두되, 선이 글자보다 짧으면 선 너머로 뺀다.
 * 먼저 놓은 숫자, 화면 가장자리와 겹치면 선을 따라 더 밀거나 옆으로 비킨다. 그래도 자리가 없으면 숨긴다(안내 글에는 남는다).
 */
function layout(lines: { a: Point; b: Point; out: Point; w: number }[], width: number, height: number): (Box | null)[] {
  const placed: Box[] = []
  return lines.map(({ a, b, out, w }) => {
    const h = LABEL_HEIGHT
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const dir = length > 0.5 ? { x: (b.x - a.x) / length, y: (b.y - a.y) / length } : out
    // 상자가 선 방향으로 차지하는 길이의 절반
    const extent = (Math.abs(dir.x) * w + Math.abs(dir.y) * h) / 2 + 3
    const side = { x: -dir.y, y: dir.x }
    const sideExtent = (Math.abs(side.x) * w + Math.abs(side.y) * h) / 2 + 3
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const candidates: Point[] = []
    if (length >= extent * 2) candidates.push(middle)
    for (let k = 0; k < 6; k++) candidates.push({ x: b.x + dir.x * (extent + k * h), y: b.y + dir.y * (extent + k * h) })
    for (const sign of [1, -1]) {
      for (let k = 1; k <= 3; k++) candidates.push({ x: middle.x + side.x * sign * sideExtent * k, y: middle.y + side.y * sign * sideExtent * k })
    }
    for (const c of candidates) {
      const box = { x: c.x, y: c.y, w, h }
      const inside = c.x - w / 2 >= 2 && c.x + w / 2 <= width - 2 && c.y - h / 2 >= 2 && c.y + h / 2 <= height - 2
      if (inside && !placed.some((p) => hits(p, box))) {
        placed.push(box)
        return box
      }
    }
    return null
  })
}

interface Props {
  scene: Scene
  /** 간격을 보여줄 배치 */
  clearance: Clearance | null
  /** 이 층의 충돌과 문 문제 */
  conflicts: readonly Conflict[]
  /** 간격 숫자를 눌렀을 때. 없으면 숫자를 누를 수 없다. */
  onGap?: ((face: BodyFace) => void) | undefined
  /** 지금 입력하고 있는 면 */
  editing?: BodyFace | null | undefined
}

/** 간격, 겹침, 충돌과 문 문제. 색과 함께 선 모양과 글자로 구분한다. */
export function ClearanceLayer({ scene, clearance, conflicts, onGap, editing }: Props) {
  const view = usePlanViewport()
  const to = view.toScreen

  // ── 충돌과 문 ──
  const byPlacement = new Map<string, Set<ConflictKind>>()
  /** 충돌의 상대가 된 설비와 배치. 같은 문제가 양쪽에 같은 이름으로 보이게 종류를 함께 둔다. */
  const struck = new Map<string, Set<ConflictKind>>()
  const doors = new Map<string, Set<ConflictKind>>()
  for (const c of conflicts) {
    const set = byPlacement.get(c.placementId) ?? new Set()
    set.add(c.kind)
    byPlacement.set(c.placementId, set)
    if (c.target.kind === 'placements' || c.target.kind === 'fixtures') {
      const key = `${c.target.kind}:${c.target.id}`
      struck.set(key, (struck.get(key) ?? new Set()).add(c.kind))
    }
    if (c.target.kind === 'openings') {
      const d = doors.get(c.target.id) ?? new Set()
      d.add(c.kind)
      doors.set(c.target.id, d)
    }
  }
  const bodyMarks = [...new Set([...[...byPlacement.keys()].map((id) => `placements:${id}`), ...struck.keys()])].flatMap((key) => {
    const [kind, id] = key.split(':') as ['placements' | 'fixtures', string]
    const body = findEntity(scene, kind, id)
    if (!body) return []
    const outline = bodyOutline(body).map(to)
    const kinds = [...(kind === 'placements' ? byPlacement.get(id) ?? [] : []), ...(struck.get(key) ?? [])]
    const labels = kinds.map((k) => conflictNames[k])
    const top = outline.reduce((a, b) => (b.y < a.y ? b : a))
    return [{ key, kind, id, outline, text: [...new Set(labels)].join(', '), top }]
  })
  const doorMarks = [...doors].flatMap(([id, kinds]) => {
    const opening = findEntity(scene, 'openings', id)
    const wall = opening && findEntity(scene, 'walls', opening.position.wallId)
    if (!wall) return []
    const swing = kinds.has('door-swing') ? doorSwing(wall, opening) : null
    const outline = openingOutline(wall, opening).map(to)
    const d = swing
      ? `M${to(swing.hinge).x} ${to(swing.hinge).y}L${to(swing.closed).x} ${to(swing.closed).y}A${swing.radius * view.scale} ${swing.radius * view.scale} 0 0 ${swing.clockwise ? 1 : 0} ${to(swing.open).x} ${to(swing.open).y}Z`
      : path(outline)
    if (!swing && outline.length === 0) return []
    const at = swing ? to({ x: (swing.closed.x + swing.open.x) / 2, y: (swing.closed.y + swing.open.y) / 2 }) : centroid(outline)
    return [{ id, d, at, text: swing ? '문 열림 침범' : '문·창 막음', swing: swing !== null }]
  })

  // ── 간격 ──
  const gaps = clearance?.gaps.filter((g) => g.distance !== null) ?? []
  const lines = gaps.map((g) => {
    const [a, b] = [to(g.from), to(g.to)]
    const text = formatLength(g.distance!)
    const mid = to(findEntity(scene, 'placements', clearance!.id)?.position ?? g.from)
    const d = Math.hypot(a.x - mid.x, a.y - mid.y) || 1
    return { g, a, b, text, out: { x: (a.x - mid.x) / d, y: (a.y - mid.y) / d }, w: text.length * CHAR + 12 }
  })
  const boxes = layout(lines, view.width, view.height)

  const press = (face: BodyFace) => (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    onGap?.(face)
  }

  return (
    <g fontFamily={FONT_FAMILY}>
      <g pointerEvents="none" fill="none">
        {bodyMarks.map(({ key, kind, id, outline }) => (
          <g key={key} data-part="conflict" data-kind={kind} data-id={id}>
            <path d={path(outline)} stroke={PAPER} strokeWidth="6" />
            <path d={path(outline)} stroke={CONFLICT} strokeWidth="3" strokeDasharray="7 4" />
          </g>
        ))}
        {doorMarks.map(({ id, d, swing }) => (
          <g key={id} data-part="conflict" data-kind="openings" data-id={id} data-swing={swing ? '' : undefined}>
            <path d={d} fill="rgb(194 65 12 / .14)" stroke={PAPER} strokeWidth="5" />
            <path d={d} stroke={DOOR} strokeWidth="2.5" strokeDasharray="2 4" strokeLinecap="round" />
          </g>
        ))}
      </g>
      <g pointerEvents="none" fontSize="12" fontWeight="600" textAnchor="middle" stroke={PAPER} strokeWidth="4" strokeLinejoin="round" paintOrder="stroke">
        {bodyMarks.map(({ key, top, text }) => (
          <g key={key} data-part="conflict-label" transform={`translate(${top.x} ${top.y - 10})`}>
            <path d="M0-9L8 5H-8Z" fill={CONFLICT} stroke={PAPER} strokeWidth="1.5" />
            <path d="M0-4V1M0 2.5V3" stroke={PAPER} strokeWidth="1.6" strokeLinecap="round" />
            <text x="12" y="0" dominantBaseline="central" textAnchor="start" fill={CONFLICT}>{text}</text>
          </g>
        ))}
        {doorMarks.map(({ id, at, text }) => (
          <text key={id} data-part="conflict-label" x={at.x} y={at.y} dominantBaseline="central" fill={DOOR}>{text}</text>
        ))}
      </g>
      {clearance && (
        <g data-part="clearance" data-id={clearance.id}>
          {lines.map(({ g, a, b }) => {
            const d = Math.hypot(b.x - a.x, b.y - a.y)
            const n = d > 0.5 ? { x: (-(b.y - a.y) / d) * 5, y: ((b.x - a.x) / d) * 5 } : { x: 0, y: 0 }
            const tick = (p: Point) => `M${p.x - n.x} ${p.y - n.y}L${p.x + n.x} ${p.y + n.y}`
            const shape = `M${a.x} ${a.y}L${b.x} ${b.y}${tick(a)}${tick(b)}`
            return (
              <g key={g.face} data-part="gap-line" data-face={g.face} pointerEvents="none">
                <path d={shape} stroke={PAPER} strokeWidth="4" fill="none" />
                <path d={shape} stroke={GAP} strokeWidth="1.5" fill="none" strokeDasharray={g.beyond ? '5 3' : undefined} />
              </g>
            )
          })}
          {clearance.overlaps.map(({ target, at }) => {
            const p = to(at)
            return (
              <g key={`${target.kind}:${target.id}`} data-part="overlap" data-id={target.id} pointerEvents="none" transform={`translate(${p.x} ${p.y})`}>
                <path d="M-6-6L6 6M6-6L-6 6" stroke={PAPER} strokeWidth="5" />
                <path d="M-6-6L6 6M6-6L-6 6" stroke={OVERLAP} strokeWidth="2.2" />
                <text x="10" y="0" dominantBaseline="central" fontSize="12" fontWeight="600" fill={OVERLAP} stroke={PAPER} strokeWidth="4"
                  paintOrder="stroke" strokeLinejoin="round">겹침</text>
              </g>
            )
          })}
          {lines.map(({ g, text, w }, i) => {
            const box = boxes[i]
            if (!box) return null
            const active = editing === g.face
            const label = `${faceNames[g.face]} 간격 ${text}${g.beyond ? '(겹친 것 너머)' : ''}`
            const common = {
              'data-part': 'gap', 'data-face': g.face, transform: `translate(${box.x} ${box.y})`,
            }
            const shape = (
              <>
                <rect x={-w / 2} y={-LABEL_HEIGHT / 2} width={w} height={LABEL_HEIGHT} rx="4"
                  fill={active ? GAP : PAPER} stroke={GAP} strokeWidth={onGap ? 1.5 : 0} />
                <text y="0.5" dominantBaseline="central" textAnchor="middle" fontSize="12" fontWeight="600" fill={active ? PAPER : GAP}>{text}</text>
              </>
            )
            return onGap ? (
              // 누르면 평면도의 끌기나 선택이 되지 않게 여기서 멈춘다.
              <g key={g.face} {...common} role="button" tabIndex={0} aria-label={`${label}, 눌러서 바꾸기`} style={{ cursor: 'pointer' }}
                onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => { e.stopPropagation(); onGap(g.face) }} onKeyDown={press(g.face)}>
                <title>{label}</title>
                {shape}
              </g>
            ) : <g key={g.face} {...common} pointerEvents="none" aria-label={label}>{shape}</g>
          })}
        </g>
      )}
    </g>
  )
}

function centroid(points: readonly Point[]): Point {
  const n = points.length || 1
  return { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n }
}

/** 밖에서 받은 물체의 임시 위치(다른 사람이 끄는 중, 과거의 자리 등) */
export interface BodyGhost {
  kind: 'fixtures' | 'placements'
  id: string
  position: Point
  rotation: number
  /** 없으면 장면에 있는 그 물체의 크기다. 둘 다 없으면 그리지 않는다. */
  size?: { width: number; depth: number } | undefined
  /** 함께 쓸 글(사람 이름 등) */
  label?: string | undefined
  /** 선과 글의 색(CSS). 없으면 보라. 다른 사람이 끄는 중이면 그 사람의 색이다. */
  color?: string | undefined
}

export function GhostLayer({ scene, ghosts }: { scene: Scene; ghosts: readonly BodyGhost[] }) {
  const { toScreen } = usePlanViewport()
  return (
    <g pointerEvents="none" fontFamily={FONT_FAMILY}>
      {ghosts.map((ghost, i) => {
        const size = ghost.size ?? findEntity(scene, ghost.kind, ghost.id)?.size
        if (!size) return null
        const outline = bodyOutline({ position: { ...ghost.position, elevation: 0 }, rotation: ghost.rotation, size: { ...size, height: 1 } }).map(toScreen)
        const top = outline.reduce((a, b) => (b.y < a.y ? b : a))
        const color = ghost.color ?? GHOST
        return (
          <g key={`${ghost.kind}:${ghost.id}:${i}`} data-part="ghost" data-id={ghost.id}>
            <path d={path(outline)} fill={color} fillOpacity={0.08} stroke={PAPER} strokeWidth="5" />
            <path d={path(outline)} fill="none" stroke={color} strokeWidth="2" strokeDasharray="3 3" />
            {ghost.label && (
              <text x={top.x} y={top.y - 8} textAnchor="middle" fontSize="12" fontWeight="600" fill={color} stroke={PAPER} strokeWidth="4"
                paintOrder="stroke" strokeLinejoin="round">{ghost.label}</text>
            )}
          </g>
        )
      })}
    </g>
  )
}
