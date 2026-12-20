import { hiddenReason } from '@home-renderer/history'
import {
  KINDS_TOP_DOWN, diffScenes, findEntity, type Emphasis, type EmphasisGhost, type EntityOf, type Kind, type Scene, type SceneDiffEntry,
} from '@home-renderer/scene-core'

/**
 * 비교 화면(VC-5, M5-7)의 계산. 화면을 모르며 시험에서 바로 부른다.
 * 두 장면의 차이를 목록 항목, 2D·3D 강조, 유령으로 바꾼다.
 */

/** 비교 중인 두 장면. 열 때의 것을 쥐고 있으므로 그 뒤의 편집은 이 화면을 바꾸지 않는다. */
export interface CompareView {
  before: Scene
  after: Scene
  /** 사람이 읽을 이름. 예: "main · 마지막 커밋", "지금 작업본" */
  beforeLabel: string
  afterLabel: string
  /** 이 기기의 집끼리의 비교. 이력이 없어 누가 바꿨는지 알 수 없다(계획 2.8). */
  twoWay?: boolean
  /** 같은 집에서 나온 사본이 아닌 두 집 */
  unrelated?: boolean
  entries: SceneDiffEntry[]
  emphasis: Emphasis[]
  ghosts: EmphasisGhost[]
}

/**
 * 그리지 않는 종류.
 * - 층은 그 자체의 모양이 없다. 층 이름·높이 변경은 목록에만 보인다.
 * - 사진은 방 안의 이미지라 2D·3D에 모양이 없다.
 * - 가구 사본은 바뀌지 않는 정보다. 그 사본을 쓰는 배치가 다른 사본으로 바뀌면 배치 자체가 `item` 변경으로 강조되므로
 *   사본의 추가·삭제를 배치에 다시 옮겨 그리지 않는다(같은 배치를 두 번 칠하지 않게).
 */
const NOT_DRAWN = new Set<Kind>(['levels', 'photos', 'furnitureVersions'])

/** 두 장면의 차이를 강조와 유령으로 바꾼다. 출처만 바뀐 것은 목록과 같이 기본으로 숨기므로 칠하지 않는다. */
export function compareMarks(before: Scene, after: Scene, entries: readonly SceneDiffEntry[] = diffScenes(before, after)) {
  const emphasis: Emphasis[] = []
  const ghosts: EmphasisGhost[] = []
  for (const entry of entries) {
    const { kind, id, type } = entry
    if (NOT_DRAWN.has(kind) || hiddenReason(entry)) continue
    if (type !== 'removed') emphasis.push({ kind, id, tone: type })
    if (type === 'removed' || type === 'moved') {
      const old = findEntity(before, kind, id)
      if (old) ghosts.push({ kind, entity: old, tone: type } as EmphasisGhost)
    }
  }
  return { emphasis, ghosts }
}

export function makeCompareView(input: Omit<CompareView, 'entries' | 'emphasis' | 'ghosts'>): CompareView {
  const entries = diffScenes(input.before, input.after)
  return { ...input, entries, ...compareMarks(input.before, input.after, entries) }
}

/** 사본인지 볼 때 세는 종류. 가구 사본 id는 내용에서 나오므로 서로 다른 집도 같은 가구면 겹친다. */
const OWN_KINDS = KINDS_TOP_DOWN.filter((kind) => kind !== 'furnitureVersions')

/**
 * 두 장면의 요소 id가 겹치는 비율(작은 쪽 기준, 0~1).
 * '다른 이름으로 저장'이나 백업으로 만든 사본은 요소 id를 그대로 가지고, 따로 만든 집은 id가 무작위라 거의 겹치지 않는다.
 */
export function sharedIdRatio(a: Scene, b: Scene): number {
  let sizeA = 0
  let sizeB = 0
  let shared = 0
  for (const kind of OWN_KINDS) {
    const idsB = b[kind] as Record<string, unknown>
    sizeB += Object.keys(idsB).length
    for (const id of Object.keys(a[kind])) {
      sizeA += 1
      if (Object.hasOwn(idsB, id)) shared += 1
    }
  }
  const smaller = Math.min(sizeA, sizeB)
  return smaller === 0 ? 0 : shared / smaller
}

/**
 * 같은 집에서 나온 사본으로 볼 겹침 비율. 사본을 많이 고쳐도 층과 벽 일부는 남는 것이 보통이고,
 * 따로 만든 집은 0이다. 그 사이는 드물어 넉넉히 낮게 둔다.
 */
export const SAME_ORIGIN_RATIO = 0.2

export const sameOrigin = (a: Scene, b: Scene) => sharedIdRatio(a, b) >= SAME_ORIGIN_RATIO

/** 목록에서 고른 항목의 위치를 찾을 장면. 지운 것은 옛 장면에만 있다. */
export const sceneOfEntry = (view: Pick<CompareView, 'before' | 'after'>, entry: Pick<SceneDiffEntry, 'type'>) =>
  entry.type === 'removed' ? view.before : view.after

/** 요소가 놓인 층. 문·창은 그 벽의 층, 사진은 그 방의 층이다. 층이 없는 것(가구 사본)이나 없는 요소는 null */
export function levelOfEntity(scene: Scene, target: { kind: Kind; id: string }): string | null {
  if (target.kind === 'levels') return findEntity(scene, 'levels', target.id) ? target.id : null
  const entity = findEntity(scene, target.kind, target.id) as EntityOf<Kind> | undefined
  if (!entity) return null
  if ('levelId' in entity) return entity.levelId
  if ('position' in entity && 'wallId' in entity.position) return findEntity(scene, 'walls', entity.position.wallId)?.levelId ?? null
  if ('roomId' in entity && typeof entity.roomId === 'string') return findEntity(scene, 'rooms', entity.roomId)?.levelId ?? null
  return null
}
