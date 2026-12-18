import {
  bodyPoint, findEntity, kinds, placementSolids, type Fixture, type Placement, type Point, type Scene, type Solid,
} from '@home-renderer/scene-core'
import type { Drawing, Notice } from './shapes.ts'
import { estimateTextWidth, type MeasureText } from './text.ts'

/** 평면도와 입면도가 함께 받는 선택 */
export interface CommonOptions {
  /** 이름(방, 가구, 설비)을 넣는지. 기본은 넣는다. */
  names?: boolean
  /** 치수를 넣는지. 기본은 넣는다. */
  dimensions?: boolean
  /** 글자 크기와 선 굵기를 맞출 축척의 분모. 기본 50 */
  scale?: number
  /** 글자 폭을 재는 함수. 기본은 estimateTextWidth */
  measure?: MeasureText
}

export const DEFAULT_SCALE = 50

export function commonOptions(options: CommonOptions) {
  const scale = options.scale ?? DEFAULT_SCALE
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('축척은 0보다 커야 합니다')
  return {
    names: options.names ?? true,
    dimensions: options.dimensions ?? true,
    scale,
    measure: options.measure ?? estimateTextWidth,
  }
}

/**
 * 표의 키를 id 순으로 늘어놓은 장면. 같은 장면이면 요소를 넣은 순서와 관계없이 같은 도면이 나오게 한다.
 * 영역 계산도 벽의 순서에 따라 다각형의 시작점이 달라질 수 있어 계산 전에 맞춘다.
 */
export function sortedScene(scene: Scene): Scene {
  const sorted = { ...scene }
  for (const kind of kinds) {
    const table = scene[kind] as Record<string, unknown>
    ;(sorted as Record<string, unknown>)[kind] = Object.fromEntries(
      Object.entries(table).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    )
  }
  return sorted
}

export function emptyDrawing(kind: Drawing['kind'], title: string, scale: number, notices: Notice[]): Drawing {
  return { kind, title, scale, shapes: [], bounds: null, notices }
}

/** '#rrggbb'를 흰색 쪽으로 섞는다. 가구를 채우는 색이 선과 글자를 가리지 않게 옅게 쓴다. */
export function lighten(color: string, amount: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color)
  if (!match) return color
  const n = Number.parseInt(match[1]!, 16)
  const channel = (shift: number) => {
    const c = (n >> shift) & 255
    return Math.round(c + (255 - c) * amount).toString(16).padStart(2, '0')
  }
  return `#${channel(16)}${channel(8)}${channel(0)}`
}

const ELLIPSE_STEPS = 32

/** 부품 하나가 평면에서 차지하는 모양. 원기둥은 다각형으로 근사한다. */
export function solidFootprint(body: Pick<Placement, 'position' | 'rotation'>, solid: Solid): Point[] {
  const { min, max } = solid
  if (solid.type === 'box') {
    return [
      { x: min.x, y: min.y }, { x: max.x, y: min.y }, { x: max.x, y: max.y }, { x: min.x, y: max.y },
    ].map((p) => bodyPoint(body, p))
  }
  const center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }
  const [rx, ry] = [(max.x - min.x) / 2, (max.y - min.y) / 2]
  return Array.from({ length: ELLIPSE_STEPS }, (_, i) => {
    const angle = (2 * Math.PI * i) / ELLIPSE_STEPS
    return bodyPoint(body, { x: center.x + rx * Math.cos(angle), y: center.y + ry * Math.sin(angle) })
  })
}

/** 그릴 물체 하나: 배치나 설비 */
export interface Body {
  kind: 'placements' | 'fixtures'
  entity: Placement | Fixture
  solids: Solid[]
  /** 사본을 찾지 못해 상자로 그리는 가구 */
  missing: boolean
  void: boolean
  rug: boolean
  color: string | undefined
}

export function bodyOf(scene: Scene, kind: Body['kind'], entity: Placement | Fixture): Body {
  if (kind === 'fixtures') {
    const { size } = entity
    return {
      kind, entity, missing: false, void: false, rug: false, color: undefined,
      solids: [{ type: 'box', min: { x: -size.width / 2, y: -size.depth / 2, z: 0 }, max: { x: size.width / 2, y: size.depth / 2, z: size.height } }],
    }
  }
  const placement = entity as Placement
  const { solids, found } = placementSolids(scene, placement)
  const version = placement.item.type === 'furniture'
    ? findEntity(scene, 'furnitureVersions', placement.item.variantVersionId)
    : undefined
  return {
    kind, entity, solids, missing: !found, void: placement.item.type === 'void',
    rug: version?.rug ?? false, color: version?.color,
  }
}

export const missingNotice = (body: Body): Notice => ({
  code: 'MISSING_VERSION', id: body.entity.id,
  message: `${body.entity.name || '가구'}의 사본이 없어 크기만 한 상자로 그렸습니다`,
})
