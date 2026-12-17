import {
  addEntity, applyChanges, findEntity, fitOpening, getEntity, openingPosition, openingSpan, removeEntity, settleRooms,
  updateEntity, validateScene, SceneError, type Change, type ElementRef, type EntityPatch, type Issue, type IssueCode, type Kind,
  type Opening, type Photo, type Scene,
} from '@home-renderer/scene-core'

/** 적용할 변경, 또는 적용하지 않은 이유 */
export type Result = { changes: Change[] } | { problem: string }

const reasons: Partial<Record<IssueCode | 'OPENING_BLOCKED', string>> = {
  OPENING_BLOCKED: '다른 벽이 문이나 창을 가로막게 됩니다.',
  OPENING_OUTSIDE_WALL: '문이나 창이 벽 밖으로 나가게 됩니다.',
  OPENING_TOO_TALL: '문이나 창이 벽보다 높아집니다.',
  OPENINGS_OVERLAP: '다른 문이나 창과 겹치게 됩니다.',
}

const keyOf = ({ code, targets }: Issue) => `${code} ${targets.map((t) => t.id).sort().join(' ')}`

/** 새로 오류를 일으키는 변경은 거절한다. 전부터 있던 오류 때문에 고치지 못하는 일은 없어야 한다. */
function attempt(scene: Scene, make: () => Change[]): Result {
  let changes: Change[]
  try {
    changes = make()
  } catch (error) {
    if (!(error instanceof SceneError)) throw error
    return { problem: error.code === 'NOT_FOUND' ? '이미 지워진 요소입니다.' : '쓸 수 없는 값입니다.' }
  }
  if (changes.length === 0) return { changes }
  const before = new Set(validateScene(scene).map(keyOf))
  const broken = validateScene(applyChanges(scene, changes)).find((i) => i.severity === 'error' && !before.has(keyOf(i)))
  return broken ? { problem: reasons[broken.code] ?? '이 값으로 바꾸면 집의 구조가 어긋납니다.' } : { changes }
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** 바뀐 필드만 고친다. 같은 값을 다시 적은 것은 실행 취소 한 단계가 되지 않는다. */
export function editEntity<K extends Kind>(scene: Scene, kind: K, id: string, patch: EntityPatch<K>): Result {
  const current = findEntity(scene, kind, id) as Record<string, unknown> | undefined
  if (!current) return { problem: '이미 지워진 요소입니다.' }
  const changed = Object.fromEntries(Object.entries(patch).filter(([field, value]) => !same(current[field], value)))
  return attempt(scene, () => updateEntity(scene, kind, id, changed as EntityPatch<K>))
}

export type OpeningShape = Partial<Pick<Opening, 'kind' | 'width' | 'height' | 'sillHeight'>> & {
  /** 벽의 시작점에서 문·창이 시작되는 곳까지의 거리 */
  offset?: number
}

/** 폭을 바꿔 벽 끝이나 옆의 문·창에 걸리면 들어가는 자리로 옮기고, 들어갈 자리가 없으면 거절한다. */
export function editOpening(scene: Scene, id: string, { offset, ...shape }: OpeningShape): Result {
  const opening = findEntity(scene, 'openings', id)
  const wall = opening && findEntity(scene, 'walls', opening.position.wallId)
  if (!opening || !wall) return { problem: '이미 지워진 요소입니다.' }
  const next = { ...opening, ...shape }
  const patch: EntityPatch<'openings'> = { ...shape }
  if (shape.kind && shape.kind !== opening.kind) patch.swing = shape.kind === 'door' ? { hinge: 'start', side: 'left' } : undefined
  const span = openingSpan(wall, opening)
  if (offset !== undefined && Math.round(span.offset) !== offset) patch.position = openingPosition(wall, offset, next.width)
  else if (next.width !== opening.width || next.height !== opening.height || next.sillHeight !== opening.sillHeight) {
    const middle = span.offset + Math.ceil(opening.width / 2)
    const fitted = fitOpening(scene, wall, next, middle, id)
    if (fitted === null) return { problem: next.width > opening.width ? '벽에 이 폭이 들어갈 자리가 없습니다.' : '다른 문이나 창과 겹치게 됩니다.' }
    if (fitted !== Math.round(middle) - Math.ceil(next.width / 2)) patch.position = openingPosition(wall, fitted, next.width)
  }
  return editEntity(scene, 'openings', id, patch)
}

/** 벽이나 경계선을 지우면 방의 기준점도 함께 정리한다. 평면도에서 지울 때와 결과가 같다. */
export function removeElement(scene: Scene, { kind, id }: ElementRef): Change[] {
  const entity = findEntity(scene, kind, id)
  if (!entity || kind === 'levels') return []
  const changes = removeEntity(scene, kind, id)
  return (kind === 'walls' || kind === 'dividers') && 'levelId' in entity ? settleRooms(scene, entity.levelId, changes) : changes
}

export const photosOf = (scene: Scene, roomId: string): Photo[] =>
  Object.values(scene.photos).filter((p) => p.roomId === roomId)

export function addPhotos(scene: Scene, roomId: string, images: readonly Pick<Photo, 'imageId' | 'width' | 'height'>[]): Change[] {
  getEntity(scene, 'rooms', roomId)
  return images.flatMap((image) => addEntity(scene, 'photos', { ...image, roomId }))
}

/** 사용자가 적은 정수(mm 등). 쉼표와 단위는 받아 준다. */
export function parseNumber(text: string, { min, max, unit = 'mm' }: { min: number; max: number; unit?: string }): number | { problem: string } {
  const plain = text.trim().replaceAll(/[,\s]/g, '').replace(/(mm|°|도)$/i, '')
  if (!/^-?\d+(\.\d+)?$/.test(plain)) return { problem: '숫자로 적어 주세요.' }
  const value = Number(plain)
  if (!Number.isInteger(value)) return { problem: '소수점 없이 적어 주세요.' }
  if (value < min || value > max) return { problem: `${min.toLocaleString('ko-KR')}~${max.toLocaleString('ko-KR')}${unit} 사이로 적어 주세요.` }
  return value + 0
}
