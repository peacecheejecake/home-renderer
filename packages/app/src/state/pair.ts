import { hiddenReason } from '@home-renderer/history'
import {
  diffScenes, findEntity, type Emphasis, type EmphasisGhost, type Kind, type Level, type Scene, type SceneDiffEntry,
} from '@home-renderer/scene-core'
import type { CompareView } from './compare.ts'
import { focusMarks, mergeScene } from './server/merge.ts'
import type { MergePreviewReady } from './server/api.ts'

/**
 * 나란히 비교(VC-8, M5-9)의 계산. 화면을 모르며 시험에서 바로 부른다.
 * 비교(M5-7)와 병합(M5-8)이 쥔 두 장면을 왼쪽(이전, 받는 쪽)과 오른쪽(이후, 결과)에 따로 그린다.
 * 겹쳐 보기와 달리 옛 장면이 옆에 있으므로 유령을 그리지 않고, 각 장면에 있는 요소만 그 쪽에서 칠한다.
 */

export type PairSideName = 'before' | 'after'

export interface PairSide {
  scene: Scene
  /** 사람이 읽을 이름. 예: "main · 마지막 커밋" */
  label: string
  emphasis: Emphasis[]
  /** 그 장면에 없는 것. 병합의 '자리 보기'에서 한쪽에만 있는 대상을 다른 쪽에 보일 때만 쓴다. */
  ghosts: EmphasisGhost[]
}

export interface Pair {
  before: PairSide
  after: PairSide
}

/** 겹쳐 보기(compareMarks)처럼 층, 사진, 가구 사본은 칠하지 않는다. */
const NOT_DRAWN = new Set<Kind>(['levels', 'photos', 'furnitureVersions'])

/**
 * 두 장면 각각에 칠할 것. 이전 장면에는 지운 것·옮긴 것·바꾼 것을, 이후 장면에는 더한 것·옮긴 것·바꾼 것을 칠한다.
 * 출처만 바뀐 것은 목록처럼 기본으로 숨기므로 칠하지 않는다.
 */
export function sideMarks(entries: readonly SceneDiffEntry[]): { before: Emphasis[]; after: Emphasis[] } {
  const before: Emphasis[] = []
  const after: Emphasis[] = []
  for (const entry of entries) {
    const { kind, id, type } = entry
    if (NOT_DRAWN.has(kind) || hiddenReason(entry)) continue
    if (type !== 'added') before.push({ kind, id, tone: type })
    if (type !== 'removed') after.push({ kind, id, tone: type })
  }
  return { before, after }
}

export function comparePair(view: CompareView): Pair {
  const marks = sideMarks(view.entries)
  return {
    before: { scene: view.before, label: view.beforeLabel, emphasis: marks.before, ghosts: [] },
    after: { scene: view.after, label: view.afterLabel, emphasis: marks.after, ghosts: [] },
  }
}

/**
 * 병합 화면의 나란히 보기: 왼쪽은 받는 쪽 작업본, 오른쪽은 결과(고를 것이 남았으면 받는 쪽 작업본 그대로)다.
 * '자리 보기'로 고른 대상이 있으면 그것만 양쪽에 칠한다(그 장면에 없으면 다른 장면에서 찾아 유령).
 */
export function mergePair(preview: MergePreviewReady, targetName: string, focus: readonly { kind: Kind; id: string }[] | null): Pair {
  const { ours, theirs, result } = preview.scenes
  const shown = mergeScene(preview)
  const label = { before: `${targetName} · 지금 작업본`, after: result ? '병합 결과' : `${targetName} · 지금 작업본 (충돌을 모두 고르면 결과)` }
  if (focus) {
    const before = focusMarks(ours, [shown, theirs], focus)
    const after = focusMarks(shown, [ours, theirs], focus)
    return { before: { scene: ours, label: label.before, ...before }, after: { scene: shown, label: label.after, ...after } }
  }
  const marks = result ? sideMarks(diffScenes(ours, result)) : { before: [], after: [] }
  return {
    before: { scene: ours, label: label.before, emphasis: marks.before, ghosts: [] },
    after: { scene: shown, label: label.after, emphasis: marks.after, ghosts: [] },
  }
}

/** 두 장면의 층을 합친 목록. 높이 순이고, 이후 장면의 것을 앞세운다(같은 id면 이후 장면의 이름). */
export function pairLevels(pair: Pair): Level[] {
  const levels = new Map<string, Level>()
  for (const level of Object.values(pair.after.scene.levels)) levels.set(level.id, level)
  for (const level of Object.values(pair.before.scene.levels)) if (!levels.has(level.id)) levels.set(level.id, level)
  return [...levels.values()].sort((a, b) => a.elevation - b.elevation)
}

/** 나란히 볼 층. 고른 층이 어느 한쪽에라도 있으면 그 층, 아니면 fallback(보통 이후 장면에서 고른 층)이다. */
export const pairLevel = (pair: Pair, chosen: string | null, fallback: string) =>
  chosen && (findEntity(pair.after.scene, 'levels', chosen) || findEntity(pair.before.scene, 'levels', chosen)) ? chosen : fallback

/** 한쪽 장면에 그 층이 없을 때 그쪽에 띄울 알림. 있으면 null */
export function missingLevel(pair: Pair, side: PairSideName, levelId: string): string | null {
  if (findEntity(pair[side].scene, 'levels', levelId)) return null
  const other = pair[side === 'before' ? 'after' : 'before'].scene.levels[levelId]
  const name = other?.name ? `‘${other.name}’` : '이 층'
  return side === 'before' ? `이전 시점에는 ${name}이(가) 없습니다.` : `이후 시점에는 ${name}이(가) 없습니다.`
}
