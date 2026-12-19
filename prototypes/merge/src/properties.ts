import { changesBetween } from './batch.ts'
import {
  TOP_DOWN, fieldGroups, fieldNames, find, groupValue, same, valueFields, type Entity,
} from './fields.ts'
import { checkMerge } from './issues.ts'
import { chooseAll, planMerge, type MergePlan, type MergeResult, type Side } from './merge.ts'
import type { Rng } from './rng.ts'
import { checkBatch, distance, parseScene, validateScene, type Kind, type Scene } from './sc.ts'

/** 성질 하나가 깨진 이유. 없으면 빈 배열 */
export type Failures = string[]

/** 결과 장면 자체의 성질: parseScene 통과, MISSING_REFERENCE·사본 없는 배치·길이 0 없음, 부모 없어 지운 것 없음 */
export function checkResult(label: string, result: MergeResult): Failures {
  const out: Failures = []
  try { parseScene(structuredClone(result.scene)) } catch (e) { out.push(`${label}: parseScene 실패 ${(e as Error).message}`) }
  const issues = validateScene(result.scene)
  for (const code of ['MISSING_REFERENCE', 'FURNITURE_VERSION_MISSING', 'ZERO_LENGTH'] as const) {
    const found = issues.filter((i) => i.code === code)
    if (found.length) out.push(`${label}: ${code} ${JSON.stringify(found[0]!.targets)}`)
  }
  if (result.dropped.length) out.push(`${label}: 부모가 없어 지운 요소 ${JSON.stringify(result.dropped)}`)
  return out
}

/**
 * 받는 쪽 장면에서 결과로 가는 변경이 checkBatch를 통과하고 같은 장면이 되는지(서버가 묶음 하나로 확정할 수 있는지).
 * 장면 크기 한도(LIMIT)는 따로 센다. 계획 2.4대로 교체 경로로 넘길 일이다.
 */
export function checkAsBatch(label: string, ours: Scene, result: Scene): { failures: Failures; limit: boolean } {
  const outcome = checkBatch(ours, changesBetween(ours, result))
  if (!outcome.ok) {
    if (outcome.rejection.code === 'LIMIT') return { failures: [], limit: true }
    return { failures: [`${label}: checkBatch 거절 ${outcome.rejection.code} ${outcome.rejection.reason}`], limit: false }
  }
  return { failures: same(outcome.scene, result) ? [] : [`${label}: checkBatch 결과가 병합 결과와 다름`], limit: false }
}

/**
 * side 쪽이 조상에서 바꾼 것이 결과에 모두 남았는지. 모든 충돌을 side로 고른 결과에 쓴다.
 * - 지운 요소는 없고, 더한 요소와 고친 묶음은 그 값이다.
 * - 예외: 값이 같고 출처만 다른 묶음(사용자 출처를 남긴다), 가구 사본(합집합),
 *   삭제 충돌 항목으로 함께 지워짐을 알린 요소(removedWithParent).
 */
export function keepsChanges(label: string, base: Scene, mine: Scene, other: Scene, merged: MergeResult): Failures {
  const out: Failures = []
  const result = merged.scene
  // 삭제 충돌의 항목으로 "함께 지워짐"을 미리 알린 요소는 지운 쪽을 고르면 빠진다.
  const announced = new Set(merged.removedWithParent.map((e) => `${e.kind}:${e.id}`))
  for (const kind of TOP_DOWN) {
    for (const id of new Set([...Object.keys(base[kind]), ...Object.keys(mine[kind])])) {
      const [b, m, r] = [find(base, kind, id), find(mine, kind, id), find(result, kind, id)]
      if (same(b, m)) continue
      if (!m) { if (r) out.push(`${label}: 지운 ${kind} ${id}가 남음`); continue }
      if (!r) { if (!announced.has(`${kind}:${id}`)) out.push(`${label}: ${kind} ${id}가 사라짐`); continue }
      const o = find(other, kind, id)
      for (const group of fieldGroups(kind, fieldNames(b, m, r))) {
        if (same(groupValue(b, group), groupValue(m, group))) continue
        if (same(groupValue(m, group), groupValue(r, group))) continue
        const values = valueFields(group)
        const provenanceOnly = o && same(groupValue(m, values), groupValue(o, values))
          && same(groupValue(m, values), groupValue(r, values))
        if (!provenanceOnly) out.push(`${label}: ${kind} ${id} ${values.join('+')} 값이 바뀜`)
      }
    }
  }
  return out
}

const describe = (plan: MergePlan) => plan.conflicts.map((c) => c.key).join(', ')

export interface SeedReport {
  failures: Failures
  conflicts: Record<string, number>
  structural: Record<string, number>
  review: Record<string, number>
  limit: number
  /** 기하 충돌에 든 항목 수와, 그중 한쪽만 바꾼 항목 수(반대쪽을 고르면 그 변경이 빠진다) */
  geometryItems: number
  geometryOneSided: number
}

/** 같은 조상에서 갈라진 두 장면으로 성질을 모두 확인한다. */
export function checkProperties(base: Scene, ours: Scene, theirs: Scene, rng: Rng): SeedReport {
  const report: SeedReport = { failures: [], conflicts: {}, structural: {}, review: {}, limit: 0, geometryItems: 0, geometryOneSided: 0 }
  const f = report.failures
  const exact = (label: string, plan: MergePlan, expected: Scene) => {
    if (plan.conflicts.length) f.push(`${label}: 충돌이 생김 ${describe(plan)}`)
    const r = plan.resolve()
    if (!same(r.scene, expected)) f.push(`${label}: 결과가 다름`)
  }
  exact('merge(B,X,X)=X', planMerge(base, ours, ours), ours)
  exact('merge(B,X,X)=X', planMerge(base, theirs, theirs), theirs)
  exact('merge(B,B,T)=T', planMerge(base, base, theirs), theirs)
  exact('merge(B,O,B)=O', planMerge(base, ours, base), ours)

  const plan = planMerge(base, ours, theirs)
  const swapped = planMerge(base, theirs, ours)
  for (const c of plan.conflicts) {
    report.conflicts[c.type] = (report.conflicts[c.type] ?? 0) + 1
    if (c.type !== 'geometry') continue
    report.geometryItems += c.items.length
    report.geometryOneSided += c.items.filter((i) => same(i.base, i.ours) || same(i.base, i.theirs)).length
  }
  const issuesO = validateScene(ours)
  const issuesT = validateScene(theirs)
  const flip = (s: Side): Side => (s === 'ours' ? 'theirs' : 'ours')

  const runs: [string, Record<string, Side>][] = [
    ['모두 받는 쪽', chooseAll(plan, 'ours')],
    ['모두 보내는 쪽', chooseAll(plan, 'theirs')],
    ['기본 선택', {}],
    ['무작위 선택', Object.fromEntries(plan.conflicts.map((c) => [c.key, rng.chance(0.5) ? 'ours' : 'theirs'] as const))],
  ]
  for (const [label, choices] of runs) {
    const result = plan.resolve(choices)
    f.push(...checkResult(label, result))
    const batch = checkAsBatch(label, ours, result.scene)
    f.push(...batch.failures)
    if (batch.limit) report.limit++
    // 받는 쪽과 보내는 쪽을 바꿔 반대로 고르면 같은 결과여야 한다.
    const mirrored = swapped.resolve(Object.fromEntries(Object.entries(choices).map(([k, s]) => [k, flip(s)])))
    const filled = Object.fromEntries(plan.conflicts.map((c) => [c.key, choices[c.key] ?? c.defaultSide]))
    const mirroredFilled = swapped.resolve(Object.fromEntries(Object.entries(filled).map(([k, s]) => [k, flip(s)])))
    if (Object.keys(choices).length === plan.conflicts.length && !same(mirrored.scene, result.scene)) f.push(`${label}: 양쪽을 바꾸면 결과가 다름`)
    if (!same(mirroredFilled.scene, result.scene)) f.push(`${label}: 양쪽을 바꾸면 결과가 다름(기본값 채움)`)
    const check = checkMerge(issuesO, issuesT, result.scene)
    for (const i of check.structural) report.structural[i.code] = (report.structural[i.code] ?? 0) + 1
    for (const i of check.review) report.review[i.code] = (report.review[i.code] ?? 0) + 1
  }
  f.push(...keepsChanges('모두 받는 쪽', base, ours, theirs, plan.resolve(chooseAll(plan, 'ours'))))
  f.push(...keepsChanges('모두 보내는 쪽', base, theirs, ours, plan.resolve(chooseAll(plan, 'theirs'))))
  if (swapped.conflicts.length !== plan.conflicts.length) f.push('양쪽을 바꾸면 충돌 수가 다름')
  return report
}

/**
 * 완료 기준 2: 기하 묶음마다 어느 쪽을 골라도 OPEN_END가 새로 생기지 않는지.
 * 묶음마다 받는 쪽, 보내는 쪽, 무작위를 고른다. 새 OPEN_END 수를 돌려준다.
 */
export function openEndsByChoice(base: Scene, ours: Scene, theirs: Scene, rng: Rng, geometry = true) {
  const plan = planMerge(base, ours, theirs, { geometry })
  const before = [...validateScene(ours), ...validateScene(theirs)]
  const pick = (side: () => Side) => Object.fromEntries(plan.conflicts.map((c) => [c.key, side()]))
  let fresh = 0
  const choiceSets = [pick(() => 'ours'), pick(() => 'theirs'), pick(() => (rng.chance(0.5) ? 'ours' : 'theirs'))]
  for (const choices of choiceSets) {
    const result = plan.resolve(choices).scene
    fresh += checkMerge(before, [], result).structural.filter((i) => i.code === 'OPEN_END').length
  }
  return { fresh, conflicts: plan.conflicts.length, geometry: plan.conflicts.filter((c) => c.type === 'geometry').length }
}

/** 두 점이 같은지(시험용) */
export const samePoint = (a: { x: number; y: number }, b: { x: number; y: number }) => distance(a, b) === 0
export type { Kind, Entity }
