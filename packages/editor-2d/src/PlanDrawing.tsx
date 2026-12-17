import { signedArea, type Point, type Room, type Selection, type Underlay } from '@home-renderer/scene-core'
import { memo, type ReactNode } from 'react'
import type { PlanViewport } from './camera.ts'
import { FONT_FAMILY, type PlacedLabel } from './labels.ts'
import { isRef, type Plan, type PlanBody, type PlanOpening, type PlanWall, type StackItem } from './plan.ts'

const ACCENT = '#2563eb'
const INK = '#3d4451'
const PAPER = '#fff'
const FLOOR = '#f3f1ec'
const WARNING = '#b91c1c'

/** 선 굵기를 확대 정도와 무관하게 픽셀로 유지한다. */
const fixedStroke = { vectorEffect: 'non-scaling-stroke' } as const

const closed = (loops: readonly (readonly Point[])[]) =>
  loops.map((loop) => `M${loop.map((p) => `${p.x} ${p.y}`).join('L')}Z`).join('')
const line = (a: Point, b: Point) => `M${a.x} ${a.y}L${b.x} ${b.y}`
const between = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/** 평면 좌표(mm)로 그린 그림을 화면에 옮긴다. */
export const PlanSpace = ({ view, id, children }: { view: PlanViewport; id?: string; children: ReactNode }) => (
  <g id={id} transform={view.transform}>{children}</g>
)

function Wall({ pieces, fill = INK }: { pieces: Point[][]; fill?: string }) {
  // 맞닿은 조각 사이에 실금이 보이지 않도록 같은 색의 가는 선을 두른다.
  return <path d={closed(pieces)} fill={fill} stroke={fill} strokeWidth="0.75" {...fixedStroke} />
}

function Opening({ item, color = INK }: { item: PlanOpening; color?: string }) {
  const { entity: { kind }, outline, swing } = item
  // 순서: 왼쪽 면의 시작과 끝, 오른쪽 면의 끝과 시작
  const [a, b, c, d] = outline as [Point, Point, Point, Point]
  const along = (t: number, from = 0, to = 1) => {
    const start = between(a, d, t)
    const end = between(b, c, t)
    return line(between(start, end, from), between(start, end, to))
  }
  const strokes: Record<typeof kind, string> = {
    window: along(0) + along(1 / 3) + along(2 / 3) + along(1),
    'sliding-door': along(0.35, 0, 0.55) + along(0.65, 0.45, 1),
    door: swing ? line(swing.hinge, swing.open) : along(0.5),
    passage: '',
  }
  return (
    <>
      <path d={closed([outline])} fill={kind === 'window' ? '#d9edf9' : PAPER} stroke={PAPER} strokeWidth="1" {...fixedStroke} />
      <path d={line(a, d) + line(b, c)} stroke={color} strokeWidth="1" {...fixedStroke} />
      {kind === 'passage' && (
        <path d={along(0) + along(1)} stroke={color} strokeWidth="1" strokeDasharray="4 3" {...fixedStroke} />
      )}
      <path d={strokes[kind]} fill="none" stroke={color} strokeWidth={kind === 'window' ? 1 : 2} {...fixedStroke} />
      {swing && (
        <path data-part="swing" fill="none" stroke={color} strokeWidth="1" strokeDasharray="3 2" {...fixedStroke}
          d={`M${swing.closed.x} ${swing.closed.y}A${swing.radius} ${swing.radius} 0 0 ${swing.clockwise ? 1 : 0} ${swing.open.x} ${swing.open.y}`} />
      )}
    </>
  )
}

function Body({ item }: { item: PlanBody }) {
  const { entity, outline } = item
  const isVoid = item.kind === 'placements' && item.entity.item.type === 'void'
  const [fill, stroke] = item.kind === 'fixtures'
    ? ['#dfe5ec', '#667385']
    : isVoid ? ['rgb(124 58 237 / .1)', '#7c3aed'] : ['#f0dcb8', '#8f6a2c']
  const [backLeft, backRight, frontRight, frontLeft] = outline as [Point, Point, Point, Point]
  const { width, depth } = entity.size
  const inset = Math.min(width, depth) * 0.14
  const oval = item.kind === 'fixtures' && ['toilet', 'washbasin', 'bathtub'].includes(item.entity.kind)
  return (
    <>
      <path d={closed([outline])} fill={fill} stroke={stroke} strokeWidth="1.25"
        {...(isVoid ? { strokeDasharray: '6 4' } : {})} {...fixedStroke} />
      {isVoid && (
        <path d={line(backLeft, frontRight) + line(backRight, frontLeft)} stroke={stroke} strokeWidth="0.75"
          strokeDasharray="6 4" opacity="0.6" {...fixedStroke} />
      )}
      {oval && (
        <rect x={-width / 2 + inset} y={-depth / 2 + inset} width={width - 2 * inset} height={depth - 2 * inset}
          rx={Math.min(width, depth) / 2 - inset} fill={PAPER} stroke={stroke} strokeWidth="0.75" {...fixedStroke}
          transform={`translate(${entity.position.x} ${entity.position.y}) rotate(${entity.rotation})`} />
      )}
      {/* 앞면 쪽에 안으로 들인 선을 그어 방향을 알린다. */}
      {!isVoid && !oval && (
        <path d={line(between(frontLeft, backLeft, 0.1), between(frontRight, backRight, 0.1))}
          stroke={stroke} strokeWidth="0.75" {...fixedStroke} />
      )}
    </>
  )
}

const StackShape = ({ item }: { item: StackItem }) =>
  item.kind === 'openings' ? <Opening item={item} /> : <Body item={item} />

export interface UnderlayImage {
  underlay: Underlay
  url: string
  opacity: number
}

export const UnderlayLayer = ({ underlay, url, opacity }: UnderlayImage) => (
  <image data-part="underlay" href={url} x={underlay.position.x} y={underlay.position.y}
    width={underlay.width * underlay.mmPerPixel} height={underlay.height * underlay.mmPerPixel}
    preserveAspectRatio="none" opacity={opacity} pointerEvents="none" />
)

/** 배율과 무관한 그림. 확대하거나 옮길 때 다시 그리지 않도록 따로 기억한다. */
export const PlanDrawing = memo(function PlanDrawing({ plan, translucent }: { plan: Plan; translucent: boolean }) {
  const floors = new Map<object, { room: Room; loops: Point[][] }>()
  for (const { room, face } of plan.rooms) {
    if (face && !floors.has(face)) floors.set(face, { room, loops: [face.outline, ...face.holes] })
  }
  return (
    <>
      {/* 배경을 따라 그릴 수 있도록, 배경이 있으면 바닥과 벽이 비친다. */}
      <g opacity={translucent ? 0.45 : 1}>
        {[...floors.values()].map(({ room, loops }) => (
          <path key={room.id} data-kind="rooms" data-id={room.id} d={closed(loops)} fillRule="evenodd"
            fill={room.floorColor ?? FLOOR} />
        ))}
      </g>
      <g opacity={translucent ? 0.75 : 1}>
        {plan.walls.map(({ wall, pieces }) => (
          <g key={wall.id} data-kind="walls" data-id={wall.id}><Wall pieces={pieces} /></g>
        ))}
      </g>
      {plan.dividers.map(({ id, start, end }) => (
        <path key={id} data-kind="dividers" data-id={id} d={line(start, end)} stroke="#6b7280" strokeWidth="1.5"
          strokeDasharray="8 5" {...fixedStroke} />
      ))}
      {plan.stack.map((item) => (
        <g key={item.entity.id} data-kind={item.kind} data-id={item.entity.id}><StackShape item={item} /></g>
      ))}
    </>
  )
})

/** 흰 테두리를 함께 둘러 어두운 벽이나 비슷한 색의 바닥 위에서도 보이게 한다. */
function Outline({ d, fill = 'none', width = 3 }: { d: string; fill?: string; width?: number }) {
  const common = { d, strokeLinejoin: 'round', strokeLinecap: 'round', ...fixedStroke } as const
  return (
    <>
      <path {...common} fill="none" stroke={PAPER} strokeWidth={width + 3} />
      <path {...common} fill={fill} stroke={ACCENT} strokeWidth={width} />
    </>
  )
}

const openingsOf = (plan: Plan, { wall }: PlanWall) =>
  plan.stack.filter((s) => s.kind === 'openings' && s.entity.position.wallId === wall.id) as PlanOpening[]

/** 선택한 요소의 강조. 다른 요소에 가려지지 않도록 맨 위에 다시 그린다. */
export const SelectionDrawing = memo(function SelectionDrawing({ plan, selection }: { plan: Plan; selection: Selection }) {
  const shape = () => {
    const wall = plan.walls.find((w) => isRef(selection, 'walls', w.wall.id))
    if (wall) {
      return (
        <>
          {/* 조각 사이의 선을 감추려고 위에 벽을 다시 그리므로, 안쪽으로 가려지는 만큼 굵게 둔다. */}
          <Outline d={closed(wall.pieces)} width={6} />
          <Wall pieces={wall.pieces} fill="#93b4f5" />
          {openingsOf(plan, wall).map((item) => <Opening key={item.entity.id} item={item} />)}
        </>
      )
    }
    const divider = plan.dividers.find((d) => isRef(selection, 'dividers', d.id))
    if (divider) return <Outline d={line(divider.start, divider.end)} />
    const item = plan.stack.find((s) => isRef(selection, s.kind, s.entity.id))
    if (item) {
      return (
        <>
          {item.kind === 'openings' && <Opening item={item} color={ACCENT} />}
          <Outline d={closed([item.outline])} fill="rgb(37 99 235 / .18)" />
        </>
      )
    }
    const face = plan.rooms.find((r) => isRef(selection, 'rooms', r.room.id))?.face
    if (!face) return null
    // 벽 두께보다 좁아 바닥이 없는 방도 선택은 보여야 한다.
    const loops = face.inner.length > 0 ? face.inner.flatMap((p) => [p.outline, ...p.holes]) : [face.outline, ...face.holes]
    return <Outline d={closed(loops.filter((l) => signedArea(l) !== 0))} />
  }
  const content = shape()
  return content && <g data-part="selection" pointerEvents="none">{content}</g>
})

/** 닫히지 않은 방의 기준점. 화면 좌표로 그린다. */
export const OpenRooms = ({ plan, selection, view }: { plan: Plan; selection: Selection; view: PlanViewport }) =>
  plan.rooms.filter((r) => !r.face).map(({ room }) => {
    const { x, y } = view.toScreen(room.anchor)
    const selected = isRef(selection, 'rooms', room.id)
    return (
      <g key={room.id} data-kind="rooms" data-id={room.id} data-open="" transform={`translate(${x} ${y})`}>
        {selected && <circle data-part="selection" r="13" fill={PAPER} stroke={ACCENT} strokeWidth="3" />}
        <circle r="8" fill={WARNING} stroke={PAPER} strokeWidth="1.5" />
        <path d="M0-4V1M0 4V4.01" stroke={PAPER} strokeWidth="2" strokeLinecap="round" />
        <title>벽이 닫히지 않은 방</title>
      </g>
    )
  })

export const Labels = ({ labels, selection }: { labels: readonly PlacedLabel[]; selection: Selection }) => (
  <g fontFamily={FONT_FAMILY} textAnchor="middle" pointerEvents="none" stroke={PAPER} strokeWidth="3"
    strokeLinejoin="round" paintOrder="stroke">
    {labels.map(({ key, roomId, lines, center, shrink }) => {
      const heights = lines.map((l) => l.size * shrink * 1.3)
      let y = center.y - heights.reduce((a, b) => a + b, 0) / 2
      return (
        <g key={key} data-label={key} fill={roomId && isRef(selection, 'rooms', roomId) ? ACCENT : '#111827'}>
          {lines.map((l, i) => {
            const height = heights[i]!
            y += height
            return (
              <text key={i} x={center.x} y={y - height / 2} dominantBaseline="central"
                fontSize={l.size * shrink} fontWeight={l.bold ? 600 : 400}>{l.text}</text>
            )
          })}
        </g>
      )
    })}
  </g>
)
