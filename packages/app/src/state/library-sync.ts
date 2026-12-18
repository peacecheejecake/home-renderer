import {
  FurnitureError, isRegistered, makeVersion, optionValues, valueName, type FurnitureItem, type Selection,
} from '@home-renderer/furniture'
import {
  applyChanges, findEntity, replaceItem, updateEntity, validateScene, type Change, type FurnitureVersion, type Placement, type Scene,
} from '@home-renderer/scene-core'

/**
 * 놓인 가구와 라이브러리의 비교. 라이브러리를 고쳐도 놓인 가구는 바뀌지 않는다(확정 결정 3). 알리고 사용자가 갱신한다.
 */

/**
 * 사본을 만든 조합. 사본에는 옵션과 값의 이름만 있으므로 이름으로 맞춘다.
 * 옵션이 빠지거나 늘었거나 이름이 바뀌어 맞출 수 없으면 null이다.
 */
export function selectionOf(item: FurnitureItem, version: FurnitureVersion): Selection | null {
  if (item.options.length !== version.options.length) return null
  const selection: Selection = {}
  for (const option of item.options) {
    const chosen = version.options.find((o) => o.name === option.name)
    if (!chosen) return null
    const values = optionValues(option)
    const value = values
      ? values.find((v) => valueName(option, v) === chosen.value)
      : /^\d+$/.test(chosen.value) ? Number(chosen.value) : undefined
    if (value === undefined || !isRegistered(option, value)) return null
    selection[option.id] = value
  }
  return selection
}

export type LibraryStatus =
  /** 내 라이브러리에 없는 가구(지웠거나, 다른 사람의 가구, 이전 버전의 상자). 알리지 않는다. */
  | { type: 'not-mine' }
  /** 라이브러리와 같다. */
  | { type: 'same' }
  /** 라이브러리에서 바뀌었고, 같은 조합의 새 사본이 next다. */
  | { type: 'changed'; next: FurnitureVersion }
  /** 라이브러리에서 옵션이 바뀌어 같은 조합을 찾지 못했다. 변형을 다시 골라야 한다. */
  | { type: 'unmatched' }

/** 사본이 라이브러리의 지금 내용과 같은지. 대표 사진만 다른 것은 같은 것으로 본다(사본 id가 사진을 보지 않는다). */
export function libraryStatus(items: ReadonlyMap<string, FurnitureItem>, version: FurnitureVersion): LibraryStatus {
  const item = items.get(version.furnitureId)
  if (!item) return { type: 'not-mine' }
  const selection = selectionOf(item, version)
  if (!selection) return { type: 'unmatched' }
  let next: FurnitureVersion
  try {
    next = makeVersion(item, selection)
  } catch (error) {
    if (error instanceof FurnitureError) return { type: 'unmatched' }
    throw error
  }
  return next.id === version.id ? { type: 'same' } : { type: 'changed', next }
}

/** 같은 사본을 쓰는 배치들. 같은 가구 전부 갱신에 쓴다. */
export const placementsUsing = (scene: Scene, versionId: string): Placement[] =>
  Object.values(scene.placements).filter((p) => p.item.type === 'furniture' && p.item.variantVersionId === versionId)

/**
 * 배치들의 가구를 version으로 바꾸는 변경 목록 하나. 한 번에 되돌린다. rotate를 주면 그만큼 더 돌린다(빈 공간에 90도 돌려 넣을 때).
 * 바꿀 배치가 없으면 빈 목록이다.
 */
export function replaceAll(scene: Scene, placementIds: readonly string[], version: FurnitureVersion, rotate = 0): Change[] {
  const changes: Change[] = []
  let current = scene
  for (const id of placementIds) {
    const placement = findEntity(current, 'placements', id)
    if (!placement) continue
    const step: Change[] = []
    let base = current
    let name: string | undefined
    if (rotate !== 0) {
      // 먼저 같은 자리를 차지하는 빈 공간으로 돌려 둔다. replaceItem은 지금 모양을 기준으로 벽에 붙은 면을 찾아 옮기므로,
      // 돌리기 전 모양으로 바꾸면 돌린 뒤의 가구가 벽을 뚫는다. 가구의 크기는 바로 바꿀 수 없어 빈 공간을 거친다.
      const old = placement.item.type === 'furniture' ? findEntity(current, 'furnitureVersions', placement.item.variantVersionId) : undefined
      name = placement.name === '' || (old !== undefined && placement.name === old.name) ? version.name : placement.name
      const { width, depth, height } = placement.size
      const quarter = rotate % 180 !== 0
      const then = (more: Change[]) => { step.push(...more); base = applyChanges(base, more) }
      then(replaceItem(base, id, { void: placement.size }))
      then(updateEntity(base, 'placements', id, {
        rotation: (placement.rotation + rotate) % 360,
        ...(quarter && { size: { width: depth, depth: width, height } }),
      }))
    }
    step.push(...replaceItem(base, id, { version }, undefined, name))
    changes.push(...step)
    current = applyChanges(current, step)
  }
  return changes
}

const furnitureIssues = new Set(['FURNITURE_COLLISION', 'FURNITURE_IN_WALL', 'DOOR_SWING_BLOCKED', 'OPENING_OBSTRUCTED'])

/** 바꾼 배치가 새로 부딪히거나 벽·문을 막게 된 곳의 수. 갱신한 뒤 알린다. */
export function newConflicts(before: Scene, after: Scene, placementIds: readonly string[]): number {
  const ids = new Set(placementIds)
  const keyOf = (issue: ReturnType<typeof validateScene>[number]) => `${issue.code} ${issue.targets.map((t) => t.id).sort().join(' ')}`
  const pick = (scene: Scene) => validateScene(scene)
    .filter((issue) => furnitureIssues.has(issue.code) && issue.targets.some((t) => t.kind === 'placements' && ids.has(t.id)))
    .map(keyOf)
  const old = new Set(pick(before))
  return pick(after).filter((key) => !old.has(key)).length
}

/** 벽걸이 가구의 가운데를 둘 높이. 선반, 수납장, TV를 걸 때 흔한 눈높이 언저리다. */
export const WALL_CENTER = 1400

/**
 * 벽걸이 가구를 놓을 바닥에서의 높이. 가운데를 WALL_CENTER에 두고, 천장을 넘으면 천장에 닿게 내린다.
 * 바닥에 두는 가구는 0이다. 사용자가 놓기 전에 바꿀 수 있다.
 */
export function mountElevation(version: Pick<FurnitureVersion, 'mount' | 'size'>, ceiling: number): number {
  if (version.mount !== 'wall') return 0
  const wanted = Math.round(WALL_CENTER - version.size.height / 2)
  return Math.max(0, Math.min(wanted, ceiling - version.size.height))
}
