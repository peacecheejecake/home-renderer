import {
  checkMerge, makeChoice, planMerge, reconcileChoices,
  type MergeCheck, type MergeChoice, type MergeConflict, type MergeNote, type MergeSide,
} from '@home-renderer/history/core'
import { changesBetween, diffScenes, sameEntity, type Change, type Kind, type Scene, type SceneDiffEntry } from '@home-renderer/scene-core'

/**
 * 서버 병합의 계산(M5-6). history의 previewMerge가 하는 계산(planMerge, reconcileChoices, resolve)과 같고,
 * 결과를 받는 쪽 작업본에 적용할 변경(changesBetween)까지 낸다. 작업자 스레드(merge-worker.ts)와 시험용 같은 스레드 실행이 함께 쓴다.
 * 모든 입력과 출력은 구조화 복제(postMessage)로 오갈 수 있는 값이다. 계획의 resolve 같은 함수는 내보내지 않는다.
 */

export interface MergeComputeInput {
  /** 공통 조상 장면(가상 조상이면 합친 장면) */
  base: Scene
  /** 받는 쪽 작업본(방의 그 번호 장면) */
  ours: Scene
  /** 보내는 커밋의 장면 */
  theirs: Scene
  choices: readonly MergeChoice[]
  /** 보내는 브랜치의 지금 작업본. 주면 보내는 커밋과 다른 요소 수(커밋하지 않은 편집)를 센다 */
  sourceWorking?: Scene
}

export interface MergeComputed {
  conflicts: MergeConflict[]
  notes: MergeNote[]
  /** 그사이 항목이나 값이 바뀐 충돌의 키 */
  stale: string[]
  /** 지정이 없는 충돌의 키(삭제 충돌 포함) */
  missing: string[]
  /** 고르지 않은 필드·기하 충돌이 남았으면 null(사용자 결정 D). 삭제 충돌의 빈 지정은 기본(살리기)으로 계산한다 */
  outcome: null | {
    scene: Scene
    removedWithParent: { kind: Kind; id: string }[]
    dropped: { kind: Kind; id: string }[]
    /** ours를 scene으로 바꾸는 변경(changesBetween). 방에 서버 묶음 하나로 확정한다 */
    changes: Change[]
  }
  /** 보내는 브랜치의 커밋하지 않은 편집이 닿은 요소 수(가구 사본 제외). sourceWorking이 없으면 null */
  sourceUncommitted: number | null
}

export function computeMerge(input: MergeComputeInput): MergeComputed {
  const plan = planMerge(input.base, input.ours, input.theirs)
  const reconciled = reconcileChoices(plan, fromJson(plan.conflicts, input.choices))
  const resolution = plan.resolve(reconciled.choices)
  return {
    conflicts: plan.conflicts,
    notes: plan.notes,
    stale: reconciled.stale.map((c) => c.key),
    missing: reconciled.missing.map((c) => c.key),
    outcome: resolution.status === 'ok'
      ? {
        scene: resolution.scene, removedWithParent: resolution.removedWithParent, dropped: resolution.dropped,
        changes: changesBetween(input.ours, resolution.scene),
      }
      : null,
    sourceUncommitted: input.sourceWorking ? countChanged(input.theirs, input.sourceWorking) : null,
  }
}

const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

/**
 * 지정의 "그때 본 값"은 JSON으로 오가며 undefined가 바뀐다(출처 없는 필드는 배열 안에서 null, 삭제 충돌의 없는 쪽은 null).
 * 지금 계획으로 만든 같은 지정과 JSON으로 같으면 계획 쪽 값으로 바꿔 reconcileChoices가 같은 것으로 보게 한다.
 * 다르면 그대로 두어 stale이 된다.
 */
function fromJson(conflicts: readonly MergeConflict[], given: readonly MergeChoice[]): MergeChoice[] {
  const byKey = new Map(conflicts.map((c) => [c.key, c]))
  return given.map((choice) => {
    const conflict = byKey.get(choice.key)
    if (!conflict) return choice
    const now = makeChoice(conflict, choice.side)
    return sameEntity(asJson(now.seen), asJson(choice.seen)) ? now : choice
  })
}

/** 두 장면에서 다른 요소 수. 가구 사본은 배치를 따라오므로 세지 않는다. */
function countChanged(a: Scene, b: Scene): number {
  return diffScenes(a, b).filter((d) => d.kind !== 'furnitureVersions').length
}

export interface MergeCheckInput {
  ours: Scene
  theirs: Scene
  result: Scene
}

export interface MergeChecked {
  check: MergeCheck
  /** 받는 쪽 작업본에서 결과로 바뀌는 요소(diffScenes). 화면은 충돌 항목을 빼 "자동으로 정한 것"으로 보인다 */
  diff: SceneDiffEntry[]
}

/** 병합 검사(VC-7)와 비교 목록. validateScene을 세 번 하므로 큰 장면에서 수 초가 걸릴 수 있다(bench/merge-worst.ts). */
export function checkMergeResult(input: MergeCheckInput): MergeChecked {
  return { check: checkMerge(input.ours, input.theirs, input.result), diff: diffScenes(input.ours, input.result) }
}

export type { MergeSide }
