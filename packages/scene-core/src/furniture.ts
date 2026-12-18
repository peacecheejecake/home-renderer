import { applyChanges, isUserOwned, type Change } from './changes.ts'
import {
  SceneError, addEntity, getEntity, putFurnitureVersion, updateEntity, versionIdentity,
  type EditOrigin, type EntityPatch, type NewEntity,
} from './commands.ts'
import { bodyOutline, wallOutline } from './geometry.ts'
import { bodyPoint } from './parts.ts'
import { findEntity, kinds, sizeSchema, type FurnitureVersion, type Kind, type Placement, type Point, type Scene, type Size } from './schema.ts'
import { roundPoint } from './topology.ts'
import { sameValue } from './values.ts'

/**
 * 가구 사본과 배치를 다루는 명령. commands.ts의 명령처럼 장면을 바꾸지 않고 변경 목록만 돌려준다.
 */

const USER: EditOrigin = { source: 'user' }

/** 키 순서와 관계없는 JSON. 값이 undefined인 필드는 없는 것으로 본다. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  })
}

/** 53비트 해시(cyrb53). 암호용이 아니다. */
function hash53(text: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')
}

/**
 * 사본의 내용으로 만든 id. 같은 내용이면 어느 기기에서 만들어도 같은 id라, 두 사람이 같은 가구를 놓으면 사본이 하나로 모인다.
 * 쓰는 것을 권하지만 검사하지는 않는다. 대표 사진은 사본의 정체에 들지 않아(versionIdentity) 사진 id가 바뀌거나
 * 사진이 빠져도 id가 그대로다.
 */
export function furnitureVersionId(content: Omit<FurnitureVersion, 'id' | 'provenance'>): string {
  const { id: _, ...rest } = versionIdentity(content as FurnitureVersion)
  const text = canonical(rest)
  return `fv-${hash53(text, 1)}${hash53(text, 2)}`
}

/** 부품 없이 크기만 정한 사본. 라이브러리 없이 가구 자리를 놓을 때(예시 장면, 시험) 쓴다. 같은 크기면 같은 사본이다. */
export function boxVersion(size: Size, name = '가구'): FurnitureVersion {
  const content = {
    furnitureId: 'box', name, category: 'other' as const, options: [], size,
    estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false,
  }
  return { id: furnitureVersionId(content), ...content }
}

/** 놓을 자리. 크기와 가구는 사본이 정한다. 이름이 없으면 사본의 이름이다. */
export type NewPlacement = Omit<NewEntity<'placements'>, 'item' | 'size' | 'name'> & { name?: string }

/**
 * 가구를 놓는다. 사본의 put과 배치의 put을 한 변경 목록으로 돌려준다.
 * version이 문자열이면 이미 장면에 있는 사본의 id다. 되돌리면 배치만 사라지고 사본은 남는다.
 * 남은 사본은 쓰는 배치가 없으면 pruneFurnitureVersions가 지운다(invertChanges 참고).
 */
export function placeFurniture(
  scene: Scene, version: FurnitureVersion | string, placement: NewPlacement, origin: EditOrigin = USER,
): Change[] {
  const { changes, version: used } = useVersion(scene, version)
  const after = applyChanges(scene, changes)
  return [...changes, ...withoutVersionPut(addEntity(after, 'placements', {
    ...placement,
    name: placement.name ?? used.name,
    size: used.size,
    item: { type: 'furniture', variantVersionId: used.id },
  }, origin))]
}

/** addEntity와 updateEntity가 함께 싣는 사본의 put. 놓기와 교체는 이미 앞에 실었으므로 뺀다. */
const withoutVersionPut = (changes: Change[]) => changes.filter((c) => c.kind !== 'furnitureVersions')

/**
 * 쓸 사본과, 그 사본을 넣는 변경. 장면에 이미 있어도 put을 넣는다(같은 내용의 put은 아무것도 바꾸지 않는다).
 * 그래야 되돌린 뒤 정리 함수가 사본을 지웠어도 다시 하기로 사본 없는 배치가 생기지 않는다.
 */
function useVersion(scene: Scene, version: FurnitureVersion | string) {
  const id = typeof version === 'string' ? version : version.id
  const changes = typeof version === 'string'
    ? [{ type: 'put', kind: 'furnitureVersions', entity: getEntity(scene, 'furnitureVersions', version) } as const]
    : putFurnitureVersion(scene, version, { always: true })
  return { changes, version: getEntity(applyChanges(scene, changes), 'furnitureVersions', id) }
}

/** 바꿔 넣을 것: 가구 사본(장면에 있는 사본의 id도 된다) 또는 크기를 정한 빈 공간 */
export type Replacement = { version: FurnitureVersion | string } | { void: Size }

/** 두 점이 이루는 변이 벽면에 닿아 있다고 보는 거리. 좌표를 정수로 반올림한 오차를 넘는다. */
const CONTACT = 2

/** 배치의 네 면(뒤, 오른쪽, 앞, 왼쪽) 중 벽면에 붙어 있는 면. 앞면을 보고 섰을 때의 오른쪽과 왼쪽이다. */
export function facesAgainstWall(scene: Scene, body: Pick<Placement, 'levelId' | 'position' | 'rotation' | 'size'>) {
  const [a, b, c, d] = bodyOutline(body) as [Point, Point, Point, Point]
  const edges = { back: [a, b], right: [b, c], front: [c, d], left: [d, a] } as const
  const touching = { back: false, right: false, front: false, left: false }
  for (const wall of Object.values(scene.walls)) {
    if (wall.levelId !== body.levelId) continue
    const outline = wallOutline(wall)
    if (outline.length === 0) continue
    const [p, q, r, s] = outline as [Point, Point, Point, Point]
    for (const [start, end] of [[p, q], [s, r]] as const) {
      const length = Math.hypot(end.x - start.x, end.y - start.y)
      const along = { x: (end.x - start.x) / length, y: (end.y - start.y) / length }
      const offset = (o: Point) => (o.x - start.x) * along.y - (o.y - start.y) * along.x
      const at = (o: Point) => (o.x - start.x) * along.x + (o.y - start.y) * along.y
      // 벽 쪽이 아니라 방 쪽에 있어야 한다. 벽 중심선은 이 면에서 두께의 절반만큼 떨어져 있다.
      const wallSide = Math.sign(offset(wall.start) + offset(wall.end))
      const outside = Math.sign(offset(body.position)) === -wallSide
      for (const [face, [u, v]] of Object.entries(edges) as [keyof typeof edges, readonly [Point, Point]][]) {
        if (touching[face] || !outside) continue
        if (Math.abs(offset(u)) > CONTACT || Math.abs(offset(v)) > CONTACT) continue
        const [from, to] = [Math.min(at(u), at(v)), Math.max(at(u), at(v))]
        if (Math.min(to, length) - Math.max(from, 0) > CONTACT) touching[face] = true
      }
    }
  }
  return touching
}

/**
 * 배치의 가구를 다른 변형이나 가구, 빈 공간으로 바꾼다. id, 회전, 바닥에서의 높이는 그대로다.
 * 위치는 가운데를 유지하되, 벽에 붙은 면이 있으면 그 면이 제자리에 있도록 크기가 달라진 만큼 옮긴다.
 * 이름이 사본의 이름 그대로였으면 새 사본의 이름으로, 사용자가 바꾼 이름이면 그대로 둔다.
 * origin이 사용자가 아니면 가구, 크기, 위치, 이름 중 하나라도 사용자 값이라 고칠 수 없을 때 아무것도 바꾸지 않는다.
 * 가구와 크기가 어긋나지 않게 하기 위해서다.
 */
export function replaceItem(
  scene: Scene, placementId: string, replacement: Replacement, origin: EditOrigin = USER, name?: string,
): Change[] {
  const current = getEntity(scene, 'placements', placementId)
  const { changes, version } = 'version' in replacement
    ? useVersion(scene, replacement.version)
    : { changes: [], version: null }
  const size = version ? version.size : (replacement as { void: Size }).void
  if (!version && !sizeSchema.safeParse(size).success) throw new SceneError('INVALID', '빈 공간의 크기가 잘못됐습니다')
  const item: Placement['item'] = version ? { type: 'furniture', variantVersionId: version.id } : { type: 'void' }

  const against = facesAgainstWall(scene, current)
  const shift = (low: boolean, high: boolean, change: number) => (low === high ? 0 : low ? change / 2 : -change / 2)
  const local = {
    x: shift(against.left, against.right, size.width - current.size.width),
    y: shift(against.back, against.front, size.depth - current.size.depth),
  }
  const position = { ...roundPoint(bodyPoint(current, local)), elevation: current.position.elevation }

  const old = current.item.type === 'furniture' ? findEntity(scene, 'furnitureVersions', current.item.variantVersionId) : undefined
  const followsItem = current.name === '' || (old !== undefined && current.name === old.name)
  const nextName = name ?? (followsItem && version ? version.name : current.name)

  const wanted: EntityPatch<'placements'> = { item, size, position, name: nextName }
  const patch = Object.fromEntries(Object.entries(wanted)
    .filter(([field, value]) => !sameValue((current as Record<string, unknown>)[field], value))) as EntityPatch<'placements'>

  if (origin.source !== 'user') {
    const blocked = Object.keys(patch).filter((field) => isUserOwned(current, field)
      && !origin.allow?.overwrite?.some((p) => p.kind === 'placements' && p.id === placementId && p.field === field))
    if (blocked.length > 0) {
      origin.onSkip?.({
        action: 'update', kind: 'placements', id: placementId, reason: 'PROTECTED',
        needs: { overwrite: blocked.map((field) => ({ kind: 'placements', id: placementId, field })), remove: [] },
      })
      return []
    }
  }
  return [...changes, ...withoutVersionPut(updateEntity(applyChanges(scene, changes), 'placements', placementId, patch, origin))]
}

/** 어느 배치도 쓰지 않는 사본의 id */
export function unusedFurnitureVersions(scene: Scene): string[] {
  const used = new Set(Object.values(scene.placements)
    .flatMap((p) => (p.item.type === 'furniture' ? [p.item.variantVersionId] : [])))
  return Object.keys(scene.furnitureVersions).filter((id) => !used.has(id))
}

/**
 * 쓰지 않는 사본을 지우는 변경. 편집 중에 지우면 배치 삭제를 되돌릴 때 사본이 없으므로,
 * 이 기기에만 있는 집을 열 때나 백업할 때처럼 아무도 되돌리지 않을 때만 쓴다.
 */
export function pruneFurnitureVersions(scene: Scene): Change[] {
  return unusedFurnitureVersions(scene).map((id) => ({ type: 'remove', kind: 'furnitureVersions', id }))
}

/** 이미지를 가리키는 자리 하나 */
export interface ImageRef {
  /** 이미지를 가리키는 요소 */
  kind: Kind
  id: string
  imageId: string
  /** 적혀 있는 이미지의 픽셀 크기. 변경(patch)에서 크기를 함께 고치지 않았으면 없다. */
  width?: number
  height?: number
}

/** 장면 안의 이미지 자리. 장면의 요소는 언제나 픽셀 크기를 함께 적는다. */
export type SceneImage = Required<ImageRef>

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null
const sizeOf = (fields: Fields) =>
  typeof fields.width === 'number' && typeof fields.height === 'number' ? { width: fields.width, height: fields.height } : {}

/**
 * 요소나 patch의 필드에서 이미지 자리를 찾는다. 규칙은 하나다: 필드 imageId(사진), 또는 underlay(평면도 배경)나
 * image(가구 사본의 대표 사진) 안의 imageId. 장면에 이미지를 가리키는 자리를 더하면 이 규칙을 따르거나 여기에 더한다.
 */
function imagesIn(kind: Kind, id: string, fields: Fields): ImageRef[] {
  const found: ImageRef[] = []
  if (typeof fields.imageId === 'string') found.push({ kind, id, imageId: fields.imageId, ...sizeOf(fields) })
  for (const name of ['underlay', 'image']) {
    const inner = fields[name]
    if (isFields(inner) && typeof inner.imageId === 'string') found.push({ kind, id, imageId: inner.imageId, ...sizeOf(inner) })
  }
  return found
}

/**
 * 장면이나 변경 목록이 가리키는 모든 이미지. 같은 이미지를 여러 요소가 가리키면 여러 번 나온다.
 * 백업, 이미지 정리, 서버 업로드, 파일 권한이 함께 쓴다. 여기에 빠진 이미지는 쓰지 않는 것으로 보고 지울 수 있다.
 * 변경 목록은 실행 취소 기록처럼 장면에 아직 없거나 다시 들어올 이미지를 찾을 때 쓴다. put의 요소와 patch의 set을 본다.
 */
export function sceneImages(scene: Scene): SceneImage[]
export function sceneImages(changes: readonly Change[]): ImageRef[]
export function sceneImages(source: Scene | readonly Change[]): ImageRef[] {
  if (Array.isArray(source)) {
    return (source as readonly Change[]).flatMap((change) => {
      if (change.type === 'put') return imagesIn(change.kind, change.entity.id, change.entity as Fields)
      if (change.type === 'patch') return imagesIn(change.kind, change.id, change.set)
      return []
    })
  }
  const scene = source as Scene
  return kinds.flatMap((kind) => Object.values(scene[kind]).flatMap((entity) => imagesIn(kind, entity.id, entity as Fields)))
}
