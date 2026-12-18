import type { FurnitureCategory, Part, PartEdge, SolidPart } from '@home-renderer/scene-core'
import type { FurnitureItem, ShapeKind, SizingMode } from './model.ts'

/**
 * 종류별 기본 모양(계획 2.5). scene-core의 부품 형식으로 적고, 펼치는 계산(partSolids)은 scene-core가 한다.
 * 다리, 판 두께처럼 크기가 바뀌어도 그대로여야 하는 것은 끝에서 mm로, 앉는 높이처럼 함께 늘어야 하는 것은 비율로 적는다.
 * 치수가 아주 작으면 partSolids가 뒤집힌 부품을 빼므로 어떤 치수에서도 오류가 없다.
 *
 * 축: x는 앞에서 보아 왼쪽→오른쪽, y는 뒷면→앞면, z는 바닥→위.
 */

/** 시작 면에서 mm만큼 */
const from = (mm: number): PartEdge => ({ ratio: 0, mm })
/** 끝 면에서 안쪽으로 mm만큼 */
const to = (mm: number): PartEdge => ({ ratio: 1, mm: -mm })
const at = (ratio: number, mm = 0): PartEdge => ({ ratio, mm })
const whole: [PartEdge, PartEdge] = [from(0), to(0)]

const box = (name: string, x: [PartEdge, PartEdge], y: [PartEdge, PartEdge], z: [PartEdge, PartEdge]): SolidPart =>
  ({ type: 'box', name, x, y, z })

/** 네 모서리의 다리. inset은 바깥 면에서 다리까지, size는 다리 굵기다. */
function legs(top: PartEdge, size: number, inset = 0, type: 'box' | 'cylinder' = 'box'): SolidPart[] {
  const near: [PartEdge, PartEdge] = [from(inset), from(inset + size)]
  const far: [PartEdge, PartEdge] = [to(inset + size), to(inset)]
  return [[near, near], [far, near], [near, far], [far, far]].map(([x, y]) =>
    ({ type, name: '다리', x: x!, y: y!, z: [from(0), top] }))
}

/** 앉는 면의 높이. 소파 690mm에서 약 410mm, 의자 800mm에서 약 450mm다. */
const SOFA_SEAT = 0.6
/** 소파의 다리 끝과 바닥틀 끝. 낮은 소파(300mm)에서도 방석이 남도록 높이에 비례한다. */
const SOFA_LEG = 0.12
const SOFA_BASE = 0.3
const CHAIR_SEAT = 0.56

const shapes: Record<Exclude<ShapeKind, 'box'>, () => Part[]> = {
  table: () => [
    box('상판', whole, whole, [to(25), to(0)]),
    ...legs(to(25), 50, 30),
  ],
  chair: () => [
    box('좌판', whole, whole, [at(CHAIR_SEAT, -40), at(CHAIR_SEAT)]),
    box('등받이', whole, [from(0), from(40)], [at(CHAIR_SEAT), to(0)]),
    ...legs(at(CHAIR_SEAT, -40), 35),
  ],
  sofa: () => [
    ...legs(at(SOFA_LEG), 40, 40),
    box('바닥틀', whole, whole, [at(SOFA_LEG), at(SOFA_BASE)]),
    box('방석', [from(150), to(150)], [from(200), to(0)], [at(SOFA_BASE), at(SOFA_SEAT)]),
    box('등받이', whole, [from(0), from(200)], [at(SOFA_LEG), to(0)]),
    box('팔걸이', [from(0), from(150)], [from(200), to(0)], [at(SOFA_LEG), at(0.85)]),
    box('팔걸이', [to(150), to(0)], [from(200), to(0)], [at(SOFA_LEG), at(0.85)]),
  ],
  // 모듈 개수만큼 반복한다. 개수는 사본을 만들 때 모듈 옵션의 값으로 바뀐다(modulesApplied).
  'modular-sofa': () => [
    box('바닥틀', [from(20), to(20)], [from(20), to(20)], [from(0), at(SOFA_BASE)]),
    {
      type: 'repeat', axis: 'x', count: 1,
      parts: [
        box('방석', [from(5), to(5)], [from(200), to(0)], [at(SOFA_BASE), at(SOFA_SEAT)]),
        box('등받이', [from(5), to(5)], [from(0), from(200)], [at(SOFA_BASE), to(0)]),
      ],
    },
  ],
  // 침대 높이는 바닥 매트리스(150)부터 머리판(1800)까지 넓어서 틀과 매트리스를 비율로 적는다.
  bed: () => [
    box('머리판', whole, [from(0), from(80)], [from(0), to(0)]),
    box('틀', whole, [from(80), to(0)], [from(0), at(0.25)]),
    box('매트리스', [from(20), to(20)], [from(100), to(20)], [at(0.25), at(0.45)]),
  ],
  bookshelf: () => [
    box('옆판', [from(0), from(18)], whole, whole),
    box('옆판', [to(18), to(0)], whole, whole),
    box('뒤판', [from(18), to(18)], [from(0), from(6)], whole),
    box('밑판', [from(18), to(18)], [from(6), to(0)], [from(0), from(18)]),
    box('윗판', [from(18), to(18)], [from(6), to(0)], [to(18), to(0)]),
    ...[1, 2, 3].map((k) => box('선반', [from(18), to(18)], [from(6), to(0)], [at(k / 4, -9), at(k / 4, 9)])),
  ],
  drawers: () => [
    box('걸레받이', [from(20), to(20)], [from(0), to(40)], [from(0), from(60)]),
    box('몸통', whole, [from(0), to(20)], [from(60), to(0)]),
    ...[0, 1, 2, 3].map((k) =>
      box('서랍', [from(5), to(5)], [to(20), to(0)], [k === 0 ? from(63) : at(k / 4, 3), at((k + 1) / 4, -3)])),
  ],
  cabinet: () => [
    box('몸통', whole, [from(0), to(20)], whole),
    box('문', [from(3), at(0.5, -2)], [to(20), to(0)], [from(3), to(3)]),
    box('문', [at(0.5, 2), to(3)], [to(20), to(0)], [from(3), to(3)]),
  ],
  appliance: () => [
    box('몸통', whole, [from(0), to(10)], whole),
    box('문', [from(5), to(5)], [to(10), to(0)], [from(5), to(5)]),
  ],
  rug: () => [box('깔개', whole, whole, whole)],
}

/** 종류와 치수 방식의 기본 모양. 기타는 상자다. */
export function defaultShape(category: FurnitureCategory, sizing: SizingMode): ShapeKind {
  switch (category) {
    case 'sofa': return sizing === 'module' ? 'modular-sofa' : 'sofa'
    case 'table': case 'desk': return 'table'
    case 'other': return 'box'
    default: return category
  }
}

/** 기본 모양의 부품. 상자는 부품이 없다(undefined). 부를 때마다 새 배열이다. */
export function shapeParts(shape: ShapeKind): Part[] | undefined {
  return shape === 'box' ? undefined : shapes[shape]()
}

/** x축 반복 묶음의 개수를 모듈 개수로 바꾼 부품. 원래 배열은 바꾸지 않는다. */
export function modulesApplied(parts: readonly Part[], count: number): Part[] {
  return parts.map((p) => (p.type === 'repeat' && p.axis === 'x' ? { ...p, count } : p))
}

/**
 * 사본에 넣을 부품: 직접 정한 부품, 없으면 기본 모양. 모듈 개수를 주면 x축 반복 묶음을 그 개수로 바꾼다.
 * 상자 모양이면 undefined다. 라이브러리의 배열을 그대로 돌려줄 수 있으니 바꾸지 않는다.
 */
export function itemParts(item: FurnitureItem, modules?: number): readonly Part[] | undefined {
  const base = item.parts ?? shapeParts(item.shape ?? defaultShape(item.category, item.sizing))
  return base && modules !== undefined ? modulesApplied(base, modules) : base
}

/** 반복을 펼친 부품 수. scene-core의 partsSchema가 FURNITURE_LIMITS.solids로 막는 값이다. */
export function solidCount(parts: readonly Part[] | undefined): number {
  return (parts ?? []).reduce((n, p) => n + (p.type === 'repeat' ? p.count * p.parts.length : 1), 0)
}
