import type { EmphasisTone, Point } from '@home-renderer/scene-core'
import { memo } from 'react'
import type { PlanViewport } from './camera.ts'
import { emphasisTones, type EmphasisMarks, type EmphasisShape } from './emphasis.ts'
import { FONT_FAMILY } from './labels.ts'

const PAPER = '#fff'
const fixedStroke = { vectorEffect: 'non-scaling-stroke' } as const

type Pattern = 'rising' | 'upright' | 'cross' | 'dots'

/**
 * 색을 구별하기 어려워도 알아볼 수 있게 무늬와 선 모양을 함께 다르게 한다.
 * 이동한 것은 지금 자리에 무늬를 두지 않고, 옛 자리의 점선 유령과 잇는 선으로 구별한다.
 */
const looks: Record<EmphasisTone, { pattern: Pattern | null; dash: string | undefined; tint: number }> = {
  added: { pattern: 'rising', dash: undefined, tint: 0.14 },
  changed: { pattern: 'upright', dash: '9 3 2 3', tint: 0.14 },
  moved: { pattern: null, dash: undefined, tint: 0.14 },
  removed: { pattern: 'cross', dash: undefined, tint: 0.25 },
  uncertain: { pattern: 'dots', dash: '1 4', tint: 0.12 },
}
/** 옮기기 전 자리는 무늬 없이 점선만 둔다. */
const MOVED_GHOST = { pattern: null, dash: '6 4', tint: 0.05 }
/** 벽은 어두운 색으로 칠해져 있어 무늬가 보이지 않으므로 색을 진하게 덮는다. */
const WALL_TINT = 0.55
/** 방은 넓어 무늬가 가구와 글을 가리므로 옅게 둔다. */
const ROOM_TINT = 0.08
const ROOM_PATTERN = 0.4

const patternPaths: Record<Pattern, string> = {
  rising: 'M-2 2L2-2M0 8L8 0M6 10L10 6',
  upright: 'M4 0V8',
  cross: 'M-2 2L2-2M0 8L8 0M6 10L10 6M-2 6L2 10M0 0L8 8M6-2L10 2',
  dots: '',
}

const lookOf = (shape: EmphasisShape) => (shape.ghost && shape.tone === 'moved' ? MOVED_GHOST : looks[shape.tone])
const patternId = (prefix: string, tone: EmphasisTone, pattern: Pattern) => `${prefix}-${tone}-${pattern}`

const closed = (loops: readonly (readonly Point[])[]) =>
  loops.map((loop) => `M${loop.map((p) => `${p.x} ${p.y}`).join('L')}Z`).join('')
const line = (a: Point, b: Point) => `M${a.x} ${a.y}L${b.x} ${b.y}`

/**
 * 무늬. 평면 좌표에 그린 모양을 채우지만 확대 정도와 관계없이 8px 간격이 되도록 배율만큼 줄인다.
 * 배율이 바뀔 때마다 이것만 다시 그리고 모양은 다시 그리지 않는다.
 */
export function EmphasisPatterns({ prefix, marks, scale }: { prefix: string; marks: EmphasisMarks; scale: number }) {
  const used = new Map<string, { tone: EmphasisTone; pattern: Pattern }>()
  for (const shape of marks.shapes) {
    const { pattern } = lookOf(shape)
    if (pattern && shape.form.type === 'area') used.set(patternId(prefix, shape.tone, pattern), { tone: shape.tone, pattern })
  }
  if (used.size === 0) return null
  return (
    <defs>
      {[...used].map(([id, { tone, pattern }]) => {
        const color = emphasisTones[tone].color
        return (
          <pattern key={id} id={id} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform={`scale(${1 / scale})`}>
            {pattern === 'dots'
              ? <circle cx="4" cy="4" r="1.4" fill={color} />
              : <path d={patternPaths[pattern]} stroke={color} strokeWidth="1.2" />}
          </pattern>
        )
      })}
    </defs>
  )
}

function Shape({ shape, prefix }: { shape: EmphasisShape; prefix: string }) {
  const { form, tone, kind } = shape
  if (form.type === 'point') return null
  const color = emphasisTones[tone].color
  const look = lookOf(shape)
  const width = shape.ghost && tone === 'removed' ? 1.5 : 2.5
  const outline = { strokeLinejoin: 'round', strokeLinecap: 'round', fill: 'none', ...fixedStroke } as const
  if (form.type === 'line') {
    const d = line(form.start, form.end)
    return (
      <>
        <path d={d} {...outline} stroke={PAPER} strokeWidth={width + 3} strokeOpacity={tone === 'removed' ? 0.6 : 1} />
        <path d={d} {...outline} stroke={color} strokeWidth={width + 0.5} strokeDasharray={look.dash}
          strokeOpacity={tone === 'removed' && shape.ghost ? 0.6 : 1} />
      </>
    )
  }
  const d = closed(form.loops)
  const fillRule = form.evenOdd ? 'evenodd' : 'nonzero'
  const tint = kind === 'rooms' ? ROOM_TINT : kind === 'walls' && !(shape.ghost && tone === 'moved') ? WALL_TINT : look.tint
  return (
    <>
      <path d={d} fillRule={fillRule} fill={color} fillOpacity={tint} />
      {look.pattern && <path d={d} fillRule={fillRule} fill={`url(#${patternId(prefix, tone, look.pattern)})`}
        opacity={kind === 'rooms' ? ROOM_PATTERN : 1} />}
      <path d={d} {...outline} stroke={PAPER} strokeWidth={width + 3} strokeOpacity={0.8} />
      <path d={d} {...outline} stroke={color} strokeWidth={width} strokeDasharray={look.dash} />
    </>
  )
}

/**
 * 강조와 유령 중 넓이와 선이 있는 것. 평면 좌표로 그리므로 확대하거나 옮길 때 다시 그리지 않는다.
 * 누르기를 받지 않아 아래 요소가 그대로 골라지고, 유령은 장면에 없으므로 편집 도구가 잡을 수 없다.
 */
export const EmphasisDrawing = memo(function EmphasisDrawing({ marks, prefix }: { marks: EmphasisMarks; prefix: string }) {
  if (marks.shapes.length === 0) return null
  return (
    <g data-part="emphasis-layer" pointerEvents="none">
      {marks.links.map(({ kind, id, from, to }) => (
        <path key={`link:${kind}:${id}`} data-part="emphasis-link" data-kind={kind} data-id={id} d={line(from, to)}
          stroke={emphasisTones.moved.color} strokeWidth="1.5" strokeDasharray="2 3" strokeLinecap="round" {...fixedStroke} />
      ))}
      {/* 옛 자리에 새 요소가 들어왔을 때(지운 침대 자리의 새 책상) 지금 것이 가려지지 않게 유령을 먼저 그린다. */}
      {[...marks.shapes.filter((s) => s.ghost), ...marks.shapes.filter((s) => !s.ghost)].map((shape, i) => shape.form.type !== 'point' && (
        <g key={`${shape.ghost ? 'ghost' : 'now'}:${shape.kind}:${shape.id}:${i}`} data-part={shape.ghost ? 'emphasis-ghost' : 'emphasis'}
          data-kind={shape.kind} data-id={shape.id} data-tone={shape.tone} opacity={shape.ghost && shape.tone === 'removed' ? 0.85 : 1}>
          <title>{shape.title}</title>
          <Shape shape={shape} prefix={prefix} />
        </g>
      ))}
    </g>
  )
})

/** 열린 방과 방 유령의 기준점. 크기가 확대 정도와 무관해야 하므로 화면 좌표로 그린다. */
export function EmphasisPoints({ marks, view }: { marks: EmphasisMarks; view: PlanViewport }) {
  const points = marks.shapes.filter((s) => s.form.type === 'point')
  if (points.length === 0) return null
  return (
    <g pointerEvents="none" fontFamily={FONT_FAMILY}>
      {points.map((shape, i) => {
        if (shape.form.type !== 'point') return null
        const { x, y } = view.toScreen(shape.form.at)
        const color = emphasisTones[shape.tone].color
        const look = lookOf(shape)
        const removed = shape.tone === 'removed'
        return (
          <g key={`${shape.ghost ? 'ghost' : 'now'}:${shape.id}:${i}`} data-part={shape.ghost ? 'emphasis-ghost' : 'emphasis'}
            data-kind={shape.kind} data-id={shape.id} data-tone={shape.tone} transform={`translate(${x} ${y})`}>
            <title>{shape.title}</title>
            <circle r={shape.ghost ? 8 : 13} fill={color} fillOpacity={removed ? 0.3 : 0.1} stroke={PAPER} strokeWidth="5" />
            <circle r={shape.ghost ? 8 : 13} fill="none" stroke={color} strokeWidth="2.5" strokeDasharray={look.dash} />
            {removed && <path d="M-3.5-3.5L3.5 3.5M3.5-3.5L-3.5 3.5" stroke={color} strokeWidth="2" strokeLinecap="round" />}
            {shape.ghost && (
              <text y="22" textAnchor="middle" fontSize="12" fontWeight="600" fill={color} stroke={PAPER} strokeWidth="3"
                paintOrder="stroke" strokeLinejoin="round">{shape.title}</text>
            )}
          </g>
        )
      })}
    </g>
  )
}
