import { STRUCTURAL_ISSUES, newIssues, sameEntity, validateScene, type Issue, type Scene } from '@home-renderer/scene-core'
import type { MergeConflict, MergePlan, MergeSide } from './merge.ts'

/**
 * 충돌 지정(계획 2.2): 고른 쪽과 그때 본 양쪽 값. 서버는 적용할 때 다시 계산하므로, 그사이 값이 바뀐 충돌을 알아보려고
 * 본 값을 함께 보낸다. 값은 충돌 항목(items) 순서대로다.
 */
export interface MergeChoice {
  key: string
  side: MergeSide
  seen: { items: { kind: string; id: string; fields: string[] | null }[]; ours: unknown[]; theirs: unknown[] }
}

/** 충돌 하나를 side로 고른 지정 */
export function makeChoice(conflict: MergeConflict, side: MergeSide): MergeChoice {
  return {
    key: conflict.key,
    side,
    seen: {
      items: conflict.items.map((i) => ({ kind: i.kind, id: i.id, fields: i.fields })),
      ours: conflict.items.map((i) => i.ours),
      theirs: conflict.items.map((i) => i.theirs),
    },
  }
}

/** 모든 충돌을 한쪽으로 고른 지정("모두 main 쪽", "모두 브랜치 쪽" 단추) */
export function chooseAll(plan: Pick<MergePlan, 'conflicts'>, side: MergeSide): MergeChoice[] {
  return plan.conflicts.map((c) => makeChoice(c, side))
}

/**
 * 지금 지정에서 아직 고르지 않은 충돌만 side로 채운다. 이미 고른 것은 그대로 둔다.
 * 기본 선택이 있는 삭제 충돌은 기본으로 채운다(fillDefaults가 false면 그것도 side로).
 */
export function fillChoices(
  plan: Pick<MergePlan, 'conflicts'>, current: readonly MergeChoice[], side: MergeSide, fillDefaults = true,
): MergeChoice[] {
  const chosen = new Map(current.map((c) => [c.key, c]))
  return plan.conflicts.map((c) => chosen.get(c.key) ?? makeChoice(c, fillDefaults && c.defaultSide ? c.defaultSide : side))
}

/** 기본 선택이 있는 충돌(삭제 충돌의 살리기)만 그 기본으로 고른 지정. 화면이 처음 열릴 때 쓴다. */
export function defaultChoices(plan: Pick<MergePlan, 'conflicts'>): MergeChoice[] {
  return plan.conflicts.flatMap((c) => (c.defaultSide ? [makeChoice(c, c.defaultSide)] : []))
}

/** 지정을 resolve에 넘길 모양으로 */
export const choiceMap = (choices: readonly MergeChoice[]): Record<string, MergeSide> =>
  Object.fromEntries(choices.map((c) => [c.key, c.side]))

export interface ReconciledChoices {
  /** 지금 계획에 그대로 쓸 수 있는 선택(resolve에 넘긴다) */
  choices: Record<string, MergeSide>
  /** 골랐지만 그사이 항목이나 값이 바뀌어 다시 물어야 하는 충돌 */
  stale: MergeConflict[]
  /** 지정이 없는 충돌. 그사이 새로 생긴 것이거나 아직 고르지 않은 것이다(삭제 충돌 포함) */
  missing: MergeConflict[]
  /** stale과 missing이 모두 비었는지 */
  ok: boolean
}

/**
 * 다시 계산한 계획에 이전 지정을 맞춰 본다(M5-3 기준 4). 지정한 뒤 그 충돌의 항목이나 받는 쪽·보내는 쪽 값이 바뀌었으면
 * stale로 다시 묻는다. 지정에 있지만 지금 계획에 없는 키는 버린다(그사이 편집으로 충돌이 아니게 됨).
 */
export function reconcileChoices(plan: Pick<MergePlan, 'conflicts'>, given: readonly MergeChoice[]): ReconciledChoices {
  const byKey = new Map(given.map((c) => [c.key, c]))
  const choices: Record<string, MergeSide> = {}
  const stale: MergeConflict[] = []
  const missing: MergeConflict[] = []
  for (const conflict of plan.conflicts) {
    const choice = byKey.get(conflict.key)
    if (!choice) { missing.push(conflict); continue }
    const now = makeChoice(conflict, choice.side).seen
    if (!sameEntity(now, choice.seen)) { stale.push(conflict); continue }
    choices[conflict.key] = choice.side
  }
  return { choices, stale, missing, ok: stale.length === 0 && missing.length === 0 }
}

export interface MergeCheck {
  /** 새로 생긴 구조 문제(STRUCTURAL_ISSUES). 있으면 화면의 기본 단추가 "병합하지 않기"다(계획 2.5) */
  structural: Issue[]
  /** 새로 생긴 확인할 것(가구 충돌, 문 열림 침범 등) */
  review: Issue[]
}

/**
 * 병합 결과에서 두 부모 어느 쪽에도 없던 문제를 구조 문제와 확인할 것으로 나눈다(VC-7, 기준 6).
 * 부모의 문제는 미리 구해 넘길 수 있다(커밋마다 한 번 구해 두기).
 */
export function checkMerge(ours: Scene | readonly Issue[], theirs: Scene | readonly Issue[], result: Scene): MergeCheck {
  const issues = (s: Scene | readonly Issue[]) => (Array.isArray(s) ? s as readonly Issue[] : validateScene(s as Scene))
  const fresh = newIssues([...issues(ours), ...issues(theirs)], validateScene(result))
  return {
    structural: fresh.filter((i) => STRUCTURAL_ISSUES.has(i.code)),
    review: fresh.filter((i) => !STRUCTURAL_ISSUES.has(i.code)),
  }
}
