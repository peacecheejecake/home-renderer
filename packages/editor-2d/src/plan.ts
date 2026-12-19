import {
  bodyOutline, distance, doorSwing, findEntity, levelOutlines, openingOutline, roomRegions, underlayToPlan,
  wallOutline, type Divider, type DoorSwing, type ElementRef, type Face, type Fixture, type Opening,
  type Placement, type Point, type Room, type Scene, type Underlay, type Wall,
} from '@home-renderer/scene-core'
import { boundsOf, type Bounds } from './camera.ts'

/** 한 층을 그리고 누른 곳을 찾는 데 필요한 모양. 장면에서 매번 계산한다. */
export interface Plan {
  rooms: PlanRoom[]
  walls: PlanWall[]
  dividers: Divider[]
  /** 벽 위에 얹는 문·창, 설비, 배치. 뒤에 있을수록 위에 그리고 먼저 선택된다. */
  stack: StackItem[]
}

export interface PlanRoom {
  room: Room
  /** 벽이 끊겨 닫히지 않았으면 null */
  face: Face | null
}

export interface PlanWall {
  wall: Wall
  /** 벽의 사각형과 모서리 조각 */
  pieces: Point[][]
}

export type PlanOpening = {
  kind: 'openings'; entity: Opening; outline: Point[]; area: number; swing: DoorSwing | null
}
export type PlanBody =
  | { kind: 'fixtures'; entity: Fixture; outline: Point[]; area: number }
  | { kind: 'placements'; entity: Placement; outline: Point[]; area: number }
export type StackItem = PlanOpening | PlanBody

export const isRef = (ref: ElementRef | null, kind: ElementRef['kind'], id: string) =>
  ref?.kind === kind && ref.id === id

export function planWalls(scene: Pick<Scene, 'walls' | 'dividers'>, levelId: string): PlanWall[] {
  // 바닥 다각형까지 구하는 levelTopology는 큰 집에서 수십 배 느리다. 벽을 끄는 동안 매번 다시 계산한다.
  const { corners } = levelOutlines(scene as Scene, levelId)
  return Object.values(scene.walls)
    .filter((wall) => wall.levelId === levelId && distance(wall.start, wall.end) > 0)
    .map((wall) => ({
      wall,
      pieces: [wallOutline(wall), ...corners.filter((c) => c.wallId === wall.id).map((c) => c.outline)],
    }))
}

export function planRooms(scene: Pick<Scene, 'walls' | 'dividers' | 'rooms'>, levelId: string): PlanRoom[] {
  const { regions } = roomRegions(scene as Scene, levelId)
  return [...regions].map(([id, face]) => ({ room: scene.rooms[id]!, face }))
}

const top = (item: StackItem) =>
  item.kind === 'openings' ? 0 : item.entity.position.elevation + item.entity.size.height

/** 큰 것 위에 작은 것을 둔다. 크기가 같으면 높이 있는 것, 그다음에는 설비보다 배치가 위다. */
function planStack(scene: Pick<Scene, 'walls' | 'openings' | 'fixtures' | 'placements'>, levelId: string): StackItem[] {
  const items: StackItem[] = []
  for (const entity of Object.values(scene.openings)) {
    const wall = findEntity(scene as Scene, 'walls', entity.position.wallId)
    if (wall?.levelId !== levelId) continue
    const outline = openingOutline(wall, entity)
    if (outline.length === 0) continue
    items.push({
      kind: 'openings', entity, outline, area: entity.width * wall.thickness, swing: doorSwing(wall, entity),
    })
  }
  const body = (entity: Fixture | Placement) => ({
    outline: bodyOutline(entity), area: entity.size.width * entity.size.depth,
  })
  for (const entity of Object.values(scene.fixtures)) {
    if (entity.levelId === levelId) items.push({ kind: 'fixtures', entity, ...body(entity) })
  }
  for (const entity of Object.values(scene.placements)) {
    if (entity.levelId === levelId) items.push({ kind: 'placements', entity, ...body(entity) })
  }
  const rank = { openings: 0, fixtures: 1, placements: 2 }
  return items.sort((a, b) => b.area - a.area || top(a) - top(b) || rank[a.kind] - rank[b.kind])
}

export const planObjects = (
  scene: Pick<Scene, 'walls' | 'openings' | 'fixtures' | 'placements' | 'dividers'>, levelId: string,
): Pick<Plan, 'dividers' | 'stack'> => ({
  dividers: Object.values(scene.dividers).filter((d) => d.levelId === levelId),
  stack: planStack(scene, levelId),
})

export const buildPlan = (scene: Scene, levelId: string): Plan => ({
  rooms: planRooms(scene, levelId),
  walls: planWalls(scene, levelId),
  ...planObjects(scene, levelId),
})

export function planBounds(plan: Plan, underlay: Underlay | null, extra: readonly Point[] = []): Bounds | null {
  const points = [
    ...extra,
    ...plan.walls.flatMap((w) => w.pieces.flat()),
    ...plan.dividers.flatMap((d) => [d.start, d.end]),
    ...plan.stack.flatMap((item) => [
      ...item.outline, ...(item.kind === 'openings' && item.swing ? [item.swing.open] : []),
    ]),
    ...plan.rooms.filter((r) => !r.face).map((r) => r.room.anchor),
    ...(underlay
      ? [underlay.position, underlayToPlan(underlay, { x: underlay.width, y: underlay.height })]
      : []),
  ]
  return boundsOf(points)
}

const openingNames: Record<Opening['kind'], string> = {
  door: '문', 'sliding-door': '미닫이문', window: '창', passage: '개구부',
}

/** 화면 낭독기 등에 알릴 요소의 이름. 없는 요소면 null. */
export function elementName(scene: Scene, { kind, id }: ElementRef): string | null {
  const entity = findEntity(scene, kind, id)
  if (!entity) return null
  if (kind === 'walls') return '벽'
  if (kind === 'dividers') return '경계선'
  if (kind === 'openings') return openingNames[(entity as Opening).kind]
  const { name } = entity as Room | Fixture | Placement
  return name || { rooms: '방', fixtures: '설비', placements: '가구', levels: '층' }[kind]
}
