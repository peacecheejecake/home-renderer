import {
  DEFAULT_SNAP, addEntity, attachToWall, carryStacked, dragAxis, findEntity, lockDrag, moveWithStacked, placeBeside,
  placeFurniture, removeEntity, snapBody, stackedOn, unitVector, visibleWallFaces,
  type AxisLock, type BodySide, type Change, type FurnitureVersion, type Placement, type Point, type Scene, type Size,
  type SnapGuide, type SnapSettings, type WallFacePiece,
} from '@home-renderer/scene-core'

/**
 * 3D 화면의 가구 놓기, 옮기기, 돌리기, 복제, 삭제 계산(M2-9). 화면과 Three.js를 몰라 그대로 시험할 수 있다.
 * 맞춤과 방향 고정은 scene-core의 계산을 쓰고, 평면도(editor-2d)의 같은 동작과 같은 값을 넘겨 결과가 같게 한다.
 */

/** 놓을 것. 가구는 장면에 넣을 확정 사본으로 받는다(가구 목록에서 고른 변형). editor-2d의 PlaceItem과 모양이 같다. */
export type PlaceItem =
  | { type: 'furniture'; version: FurnitureVersion }
  | { type: 'void'; size: Size; name?: string | undefined }

/** 지금 하는 일. 놓기에서 elevation은 바닥에서의 높이(mm)이고 기본은 0이다. 벽걸이 가구의 높이는 고르는 쪽이 정한다. */
export type SceneTool =
  | { type: 'select' }
  | { type: 'place'; item: PlaceItem; elevation?: number | undefined }

export interface EditInfo {
  /** 실행 취소 목록 등에 보여줄 이름. 예: '식탁 옮기기' */
  label: string
}

export interface EditorSnapSettings extends SnapSettings {
  /** 맞춤 거리(화면의 px). 손가락은 이보다 넓게 잡는다. */
  distance: number
}

/** 끌고 있는 가구의 지금 자리. 위에 얹혀 함께 움직이는 것도 들어 있다. editor-2d의 MovingBody와 모양이 같다. */
export interface MovingBody {
  kind: 'fixtures' | 'placements'
  id: string
  position: { x: number; y: number; elevation: number }
  rotation: number
  size: Size
}

/** 밖에서 받은 물체의 임시 위치(다른 사람이 끄는 중, 과거의 자리 등). editor-2d의 BodyGhost와 모양이 같다. */
export interface BodyGhost {
  kind: 'fixtures' | 'placements'
  id: string
  position: Point
  rotation: number
  /** 없으면 장면에 있는 그 물체의 크기다. 둘 다 없으면 그리지 않는다. */
  size?: { width: number; depth: number } | undefined
  /** 함께 쓸 글(사람 이름 등) */
  label?: string | undefined
  /** 덧그림과 글의 색(CSS). 없으면 파랑. 다른 사람이 끄는 중이면 그 사람의 색이다. */
  color?: string | undefined
}

export const SNAP_DISTANCE = 10
/** 손가락은 정확히 누르기 어려워 맞춤 거리를 넓힌다. 평면도와 같은 값이다. */
export const TOUCH_REACH = 1.6
export const ROTATION_STEP = 90

export const snapSettings = (snap: Partial<EditorSnapSettings> | undefined): EditorSnapSettings =>
  ({ ...DEFAULT_SNAP, distance: SNAP_DISTANCE, ...snap })

/** 계산에 필요한 화면 쪽 값. reach는 맞춤 거리(mm)로, 화면 거리를 그 자리의 배율로 나눈 값이다. */
export interface ArrangeContext {
  scene: Scene
  levelId: string
  snap: SnapSettings
  reach: number
}

export const reachOf = (settings: EditorSnapSettings, touch: boolean, pixelsPerMm: number) =>
  (settings.distance * (touch ? TOUCH_REACH : 1)) / pixelsPerMm

const faceCache = new WeakMap<Scene, Map<string, WallFacePiece[]>>()
/** 장면이 같으면 다시 계산하지 않는다. 끄는 동안에는 장면이 그대로이므로 한 번만 계산된다. */
function wallFaces(scene: Scene, levelId: string): WallFacePiece[] {
  let byLevel = faceCache.get(scene)
  if (!byLevel) faceCache.set(scene, (byLevel = new Map()))
  let faces = byLevel.get(levelId)
  if (!faces) byLevel.set(levelId, (faces = visibleWallFaces(scene, levelId)))
  return faces
}

const normalizeAngle = (degrees: number) => ((Math.round(degrees * 1000) / 1000) % 360 + 360) % 360 + 0

/** 화면에 쓸 이름 */
export function placementName(placement: Placement): string {
  return placement.name || (placement.item.type === 'void' ? '빈 공간' : '가구')
}
export const placeItemName = (item: PlaceItem) => (item.type === 'furniture' ? item.version.name || '가구' : item.name || '빈 공간')
const placeItemSize = (item: PlaceItem) => (item.type === 'furniture' ? item.version.size : item.size)

/** 가구 배치의 맞춤. 가구는 벽면 가운데에도 맞춘다(평면도와 같다). */
function snapPlacement(
  ctx: ArrangeContext, body: { position: Placement['position']; rotation: number; size: Size }, ignore: readonly string[],
  fixed: Point | null, lock: AxisLock,
) {
  const { scene, levelId, snap, reach } = ctx
  return snapBody(scene, levelId, body, {
    snap, reach, ignore, fixed, lock, wallCenters: true, ...(snap.enabled && { faces: wallFaces(scene, levelId) }),
  })
}

/** 끄는 동안의 방향 고정. 버튼으로 고른 축이 먼저이고, Shift를 누르면 많이 움직인 쪽이다. */
export function dragLock(chosen: AxisLock, shift: boolean, from: Point, to: Point): AxisLock {
  return chosen ?? (shift ? dragAxis(from, to) : null)
}

/** 끈 결과. 장면은 바꾸지 않는다. */
export interface MovePreview {
  id: string
  /** 옮긴 뒤의 바닥면 중심. 바닥에서의 높이는 그대로다. */
  position: Placement['position']
  guides: SnapGuide[]
  /** 함께 움직인 것을 포함한 모든 물체의 자리 */
  bodies: MovingBody[]
  /** 실제로 자리가 바뀌는지 */
  moved: boolean
}

/**
 * 배치 id를 바닥 위의 점 from에서 to까지 끈 자리. 평면도의 가구 옮기기와 같은 계산이다:
 * 방향을 고정하면 끈 끝점을 그 축 위로 옮기고, 위에 얹힌 것을 맞춤 대상에서 빼고 함께 옮긴다.
 * 배치가 장면에 없으면 null이다.
 */
export function moveBody(ctx: ArrangeContext, id: string, from: Point, to: Point, lock: AxisLock = null): MovePreview | null {
  const { scene } = ctx
  const body = findEntity(scene, 'placements', id)
  if (!body || body.levelId !== ctx.levelId) return null
  const carried = stackedOn(scene, id)
  const end = lockDrag(from, to, lock)
  // 포인터 좌표는 정수가 아니어서 body + end - from이 고정한 축에서도 1e-13쯤 어긋날 수 있다.
  // snapBody는 고정하지 않은 축을 반올림하지 않으므로 그 축은 원래 값을 그대로 넘긴다.
  const wanted = {
    ...body.position,
    x: lock === 'y' ? body.position.x : body.position.x + end.x - from.x,
    y: lock === 'x' ? body.position.y : body.position.y + end.y - from.y,
  }
  const { position, guides } = snapPlacement(ctx, { ...body, position: wanted }, [id, ...carried], null, lock)
  // 명령에 넘기는 길이는 mm 정수여야 한다.
  const next = { ...body.position, x: Math.round(position.x) + 0, y: Math.round(position.y) + 0 }
  const moved = (end.x !== from.x || end.y !== from.y) && (next.x !== body.position.x || next.y !== body.position.y)
  return { id, position: next, guides, bodies: movingBodies(scene, id, { position: next }), moved }
}

/** 배치 id를 next로 옮기거나 돌릴 때 움직이는 물체들. 위에 얹힌 것을 함께 담는다. */
export function movingBodies(scene: Scene, id: string, next: { position?: Placement['position']; rotation?: number }): MovingBody[] {
  const body = findEntity(scene, 'placements', id)
  if (!body) return []
  const sizeOf = (other: string) => scene.placements[other]!.size
  return [
    { kind: 'placements', id, position: { ...(next.position ?? body.position) }, rotation: next.rotation ?? body.rotation, size: body.size },
    ...carryStacked(scene, id, next).map((c) => ({ kind: 'placements' as const, id: c.id, position: c.position, rotation: c.rotation, size: sizeOf(c.id) })),
  ]
}

/** 옮기기의 변경. 위에 얹힌 것도 함께 옮긴다. 자리가 같거나 배치가 없으면 빈 목록이다. */
export function moveChanges(scene: Scene, id: string, position: Placement['position']): Change[] {
  const body = findEntity(scene, 'placements', id)
  if (!body || (body.position.x === position.x && body.position.y === position.y && body.position.elevation === position.elevation)) return []
  return moveWithStacked(scene, id, { position })
}

/** 새로 놓을 자리 */
export interface PlacePreview {
  position: Placement['position']
  rotation: number
  size: Size
  guides: SnapGuide[]
}

/**
 * 바닥의 점 raw에 놓을 자리. 평면도의 놓기와 같은 계산이다:
 * 점이 벽 가까이(맞춤 거리의 두 배)면 뒷면을 벽에 붙여 앞면이 방을 보게 하고, 아니면 점을 중심으로 놓는다.
 */
export function placeAt(ctx: ArrangeContext, item: PlaceItem, raw: Point, elevation = 0): PlacePreview {
  const { scene, levelId, snap, reach } = ctx
  const size = placeItemSize(item)
  const wall = snap.enabled && snap.line ? attachToWall(scene, levelId, raw, size, reach * 2) : null
  const rotation = wall ? normalizeAngle(wall.rotation) : 0
  const start = { position: { ...(wall?.position ?? raw), elevation: 0 }, rotation, size }
  const back = wall && unitVector(rotation + 270)
  const { position, guides } = snapPlacement(ctx, start, [], back, null)
  return {
    position: { x: Math.round(position.x) + 0, y: Math.round(position.y) + 0, elevation: Math.max(0, Math.round(elevation)) + 0 },
    rotation, size, guides,
  }
}

/** 놓기의 변경. 가구는 사본과 배치가 한 변경 목록이다. */
export function placeChanges(
  scene: Scene, levelId: string, item: PlaceItem, id: string, at: Pick<PlacePreview, 'position' | 'rotation'>,
): Change[] {
  const { position, rotation } = at
  return item.type === 'furniture'
    ? placeFurniture(scene, item.version, { id, levelId, position, rotation })
    : addEntity(scene, 'placements', { id, levelId, name: placeItemName(item), position, rotation, size: item.size, item: { type: 'void' } })
}

/** 제자리에서 돌린 변경. 위에 얹힌 것도 함께 돈다. */
export function turnChanges(scene: Scene, id: string, rotation: number): Change[] {
  const body = findEntity(scene, 'placements', id)
  const next = normalizeAngle(rotation)
  if (!body || next === body.rotation) return []
  return moveWithStacked(scene, id, { rotation: next })
}

/** 같은 가구를 옆에 하나 더 놓는다. 벽에 걸리지 않는 쪽을 오른쪽, 왼쪽, 앞, 뒤 순서로 찾는다. 평면도와 같다. */
export function duplicateChanges(scene: Scene, id: string, newId: string): Change[] {
  const body = findEntity(scene, 'placements', id)
  if (!body) return []
  const sides: BodySide[] = ['right', 'left', 'front', 'back']
  const spots = sides.map((side) => placeBeside(scene, { targetId: id, side, size: body.size, gap: 0 }))
  const spot = spots.find((s) => s.notes.length === 0) ?? spots[0]!
  const copy = {
    id: newId, levelId: body.levelId, name: body.name,
    position: { ...spot.position, elevation: body.position.elevation }, rotation: spot.rotation,
  }
  return body.item.type === 'furniture'
    ? placeFurniture(scene, body.item.variantVersionId, copy)
    : addEntity(scene, 'placements', { ...copy, size: body.size, item: { type: 'void' } })
}

export function removeChanges(scene: Scene, id: string): Change[] {
  return findEntity(scene, 'placements', id) ? removeEntity(scene, 'placements', id) : []
}
