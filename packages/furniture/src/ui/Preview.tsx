import type { ReactNode } from 'react'
import { partSolids, type Part, type Size, type Solid } from '@home-renderer/scene-core'
import type { Axis } from '../model.ts'
import { mm } from './style.tsx'

/**
 * 모양 미리보기: 위에서 본 평면과 앞에서 본 정면. 부품 펼치기는 scene-core의 partSolids를 그대로 쓴다.
 * 평면은 앞면이 아래로 오게 그린다(부품의 y는 뒷면에서 앞면으로).
 * 추정 치수는 점선과 '추정' 글자로, 확인이 필요한 치수는 '확인 필요' 글자로 알린다. 색만으로 구분하지 않는다.
 */
export function ShapePreview({ parts, size, color, estimated, needsCheck }: {
  parts: readonly Part[] | undefined
  size: Partial<Size>
  color?: string | undefined
  estimated?: Partial<Record<Axis, boolean>>
  needsCheck?: readonly Axis[]
}) {
  const { width, depth, height } = size
  if (!width || !depth || !height) {
    return <p className="hrf-hint" data-part="preview-empty">너비, 깊이, 높이를 모두 넣으면 모양이 보입니다.</p>
  }
  const solids = partSolids(parts, { width, depth, height })
  const fill = color ?? '#cbd5e1'
  const mark = (axis: Axis) => [
    estimated?.[axis] ? ' (추정)' : '',
    needsCheck?.includes(axis) ? ' (확인 필요)' : '',
  ].join('')
  return (
    <div className="hrf-preview" data-part="preview" data-size={`${width}x${depth}x${height}`}>
      <figure>
        <View label={`평면: 너비 ${mm(width)}${mark('width')}, 깊이 ${mm(depth)}${mark('depth')}`} w={width} h={depth}
          dashed={{ x: !!estimated?.width, y: !!estimated?.depth }}>
          {/* 아래 것부터 그려 위의 부품이 덮게 한다. */}
          {[...solids].sort((a, b) => a.max.z - b.max.z).map((s, i) => (
            <Shape key={i} solid={s} kind="plan" fill={s.color ?? fill} w={width} h={depth} />
          ))}
        </View>
        <figcaption>위에서 · {mm(width)} × {mm(depth)}{mark('width') || mark('depth') ? ` ·${mark('width')}${mark('depth')}` : ''}</figcaption>
      </figure>
      <figure>
        <View label={`정면: 너비 ${mm(width)}${mark('width')}, 높이 ${mm(height)}${mark('height')}`} w={width} h={height}
          dashed={{ x: !!estimated?.width, y: !!estimated?.height }}>
          {/* 뒤의 것부터 그려 앞면이 덮게 한다. */}
          {[...solids].sort((a, b) => a.max.y - b.max.y).map((s, i) => (
            <Shape key={i} solid={s} kind="front" fill={s.color ?? fill} w={width} h={height} />
          ))}
        </View>
        <figcaption>앞에서 · 높이 {mm(height)}{mark('height')}</figcaption>
      </figure>
    </div>
  )
}

function View({ label, w, h, dashed, children }: {
  label: string; w: number; h: number; dashed: { x: boolean; y: boolean }; children: ReactNode
}) {
  const pad = Math.max(w, h) * 0.08
  return (
    <svg role="img" aria-label={label} viewBox={`${-w / 2 - pad} ${-pad} ${w + pad * 2} ${h + pad * 2}`} preserveAspectRatio="xMidYMid meet">
      {children}
      <rect x={-w / 2} y={0} width={w} height={h} fill="none" stroke="#111827" strokeWidth="1.5" vectorEffect="non-scaling-stroke"
        strokeDasharray={dashed.x || dashed.y ? '6 4' : undefined} data-part="outline" data-dashed={dashed.x || dashed.y || undefined} />
    </svg>
  )
}

function Shape({ solid, kind, fill, h }: { solid: Solid; kind: 'plan' | 'front'; fill: string; w: number; h: number }) {
  const x = solid.min.x
  const width = solid.max.x - solid.min.x
  // 평면: 부품의 y(뒤→앞)를 그대로 아래쪽으로. 정면: 위가 높은 쪽이라 뒤집는다. 부품 y는 깊이의 가운데가 0이다.
  const [y, height] = kind === 'plan'
    ? [solid.min.y + h / 2, solid.max.y - solid.min.y]
    : [h - solid.max.z, solid.max.z - solid.min.z]
  const common = { fill, stroke: '#374151', strokeWidth: 1, vectorEffect: 'non-scaling-stroke' as const, 'data-solid': solid.name ?? '' }
  if (solid.type === 'cylinder' && kind === 'plan') {
    return <ellipse cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} {...common} />
  }
  return <rect x={x} y={y} width={width} height={height} {...common} />
}
