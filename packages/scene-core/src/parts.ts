import { unitVector } from './geometry.ts'
import type { Fixture, Part, PartEdge, Placement, Point, Scene, Size, SolidPart } from './schema.ts'
import { findEntity } from './schema.ts'

/**
 * 부품을 실제 치수로 펼친 직육면체나 세운 원기둥 하나. 장면에서 매번 계산하며 저장하지 않는다.
 * 좌표는 배치의 바닥면 중심이 원점인 mm이고 정수가 아닐 수 있다.
 * x는 -width/2(앞면을 보고 왼쪽)부터 width/2, y는 -depth/2(뒷면)부터 depth/2(앞면), z는 0(바닥)부터 height다.
 * 평면으로는 bodyPoint로, 높이는 배치의 elevation을 더해 옮긴다.
 * 원기둥은 min과 max가 이루는 상자에 내접한다.
 */
export interface Solid {
  type: 'box' | 'cylinder'
  min: { x: number; y: number; z: number }
  max: { x: number; y: number; z: number }
  /** 부품에 정한 색. 없으면 사본의 색으로 그린다. */
  color?: string
  name?: string
}

/** 이보다 얇게 줄어든 부품은 뺀다. 치수가 너무 작아 부품끼리 밀려 뒤집힌 경우다. */
const MIN_THICKNESS = 1

interface Range { from: number; length: number }

/** 한 축의 구간을 [from, from + length] 안으로 자른다. 뒤집히거나 너무 얇으면 null. */
function place([a, b]: readonly [PartEdge, PartEdge], range: Range): [number, number] | null {
  const at = ({ ratio, mm }: PartEdge) =>
    range.from + Math.min(range.length, Math.max(0, ratio * range.length + mm))
  const [low, high] = [at(a), at(b)]
  return high - low >= MIN_THICKNESS ? [low, high] : null
}

function solidOf(part: SolidPart, ranges: Record<'x' | 'y' | 'z', Range>): Solid | null {
  const [x, y, z] = [place(part.x, ranges.x), place(part.y, ranges.y), place(part.z, ranges.z)]
  if (!x || !y || !z) return null
  return {
    type: part.type,
    min: { x: x[0], y: y[0], z: z[0] },
    max: { x: x[1], y: y[1], z: z[1] },
    ...(part.color !== undefined && { color: part.color }),
    ...(part.name !== undefined && { name: part.name }),
  }
}

/**
 * 부품 목록을 치수에 맞춰 펼친다. 각 면은 전체 범위 안으로 잘리고, 치수가 작아 뒤집히거나 1mm보다 얇아진 부품은 빠진다.
 * 그래서 어떤 치수에서도 오류 없이 크기 안에 든 부품만 나온다. 부품이 없거나 모두 빠지면 크기만 한 상자 하나다.
 */
export function partSolids(parts: readonly Part[] | undefined, size: Size): Solid[] {
  const full = {
    x: { from: -size.width / 2, length: size.width },
    y: { from: -size.depth / 2, length: size.depth },
    z: { from: 0, length: size.height },
  }
  const solids = (parts ?? []).flatMap((part): Solid[] => {
    if (part.type !== 'repeat') return [solidOf(part, full)].filter((s) => s !== null)
    const cell = full[part.axis].length / part.count
    return Array.from({ length: part.count }, (_, i) => {
      const ranges = { ...full, [part.axis]: { from: full[part.axis].from + i * cell, length: cell } }
      return part.parts.map((inner) => solidOf(inner, ranges)).filter((s) => s !== null)
    }).flat()
  })
  if (solids.length > 0) return solids
  return [{ type: 'box', min: { x: -size.width / 2, y: -size.depth / 2, z: 0 }, max: { x: size.width / 2, y: size.depth / 2, z: size.height } }]
}

/**
 * 배치를 그릴 부품. 사본이 있으면 그 부품을 배치의 크기에 맞춰 펼친다.
 * 가구인데 사본이 없으면 found가 false이며, 상자 하나로 그리고 구분되게 보여준다.
 */
export function placementSolids(scene: Scene, placement: Placement): { solids: Solid[]; found: boolean } {
  if (placement.item.type === 'void') return { solids: partSolids(undefined, placement.size), found: true }
  const version = findEntity(scene, 'furnitureVersions', placement.item.variantVersionId)
  return { solids: partSolids(version?.parts, placement.size), found: version !== undefined }
}

/** 배치나 설비 기준의 평면 좌표(Solid의 x, y)를 장면의 평면 좌표로 옮긴다. bodyOutline과 같은 방향으로 돈다. */
export function bodyPoint({ position, rotation }: Pick<Fixture | Placement, 'position' | 'rotation'>, local: Point): Point {
  const { x: cos, y: sin } = unitVector(rotation)
  return { x: position.x + local.x * cos - local.y * sin, y: position.y + local.x * sin + local.y * cos }
}
