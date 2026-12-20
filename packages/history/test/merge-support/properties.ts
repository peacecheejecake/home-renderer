import {
  changesBetween, checkBatch, fieldGroups, fieldNames, groupValue, parseScene, sameEntity, validateScene, type Scene,
} from '@home-renderer/scene-core'
import { checkMerge, choiceMap, chooseAll, planMerge, type MergePlan, type MergeResolution, type MergeSide } from '../../src/core.ts'
import { TOP_DOWN, find, valueFields } from '../../src/merge-fields.ts'
import { editScene, type EditMix } from './edits.ts'
import { makeRng, seedIds, type Rng } from './rng.ts'
import { baseScene } from './scenes.ts'

/**
 * 병합의 성질 시험(M5-1a 시제품에서 옮김, 계획 4장 M5-3 기준 2). 시드 하나에서 조상과 두 갈래가 모두 나오므로
 * 실패한 시드는 같은 결과를 다시 낸다.
 */

export interface Branches { base: Scene; ours: Scene; theirs: Scene }

/** 시드마다 예시 집을 조금 고친 조상에서 두 갈래로 steps번씩 편집한다. createId도 시드에서 나온다. */
export function branches(seed: number, steps: number, mix: EditMix = 'all'): Branches {
  const rng = makeRng(seed)
  seedIds(rng)
  const base = editScene(baseScene(), rng, 3)
  return { base, ours: editScene(base, rng, steps, mix), theirs: editScene(base, rng, steps, mix) }
}

type Resolved = Extract<MergeResolution, { status: 'ok' }>
export type Failures = string[]

/** 지정으로 결과를 만든다. 고르지 않은 충돌이 남으면 실패로 적고 null */
function resolved(label: string, plan: MergePlan, choices: Record<string, MergeSide>, out: Failures): Resolved | null {
  const r = plan.resolve(choices)
  if (r.status === 'ok') return r
  out.push(`${label}: 고르지 않은 충돌 ${r.unresolved.join(', ')}`)
  return null
}

/** 결과 장면 자체의 성질: parseScene 통과, MISSING_REFERENCE·사본 없는 배치·길이 0 없음, 알리지 않고 지운 것 없음 */
export function checkResult(label: string, result: Resolved): Failures {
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

/** 받는 쪽 장면에서 결과로 가는 변경이 checkBatch를 통과하고 같은 장면이 되는지(서버가 묶음 하나로 확정할 수 있는지) */
export function checkAsBatch(label: string, ours: Scene, result: Scene): { failures: Failures; limit: boolean } {
  const outcome = checkBatch(ours, changesBetween(ours, result))
  if (!outcome.ok) {
    if (outcome.rejection.code === 'LIMIT') return { failures: [], limit: true }
    return { failures: [`${label}: checkBatch 거절 ${outcome.rejection.code} ${outcome.rejection.reason}`], limit: false }
  }
  return { failures: sameEntity(outcome.scene, result) ? [] : [`${label}: checkBatch 결과가 병합 결과와 다름`], limit: false }
}

/**
 * mine 쪽이 조상에서 바꾼 것이 결과에 모두 남았는지. 모든 충돌을 mine 쪽으로 고른 결과에 쓴다.
 * 예외: 값이 같고 출처만 다른 묶음(사용자 출처를 남긴다), 가구 사본(합집합), 함께 지워짐을 미리 알린 요소.
 */
export function keepsChanges(label: string, base: Scene, mine: Scene, other: Scene, merged: Resolved): Failures {
  const out: Failures = []
  const result = merged.scene
  const announced = new Set(merged.removedWithParent.map((e) => `${e.kind}:${e.id}`))
  for (const kind of TOP_DOWN) {
    for (const id of new Set([...Object.keys(base[kind]), ...Object.keys(mine[kind])])) {
      const [b, m, r] = [find(base, kind, id), find(mine, kind, id), find(result, kind, id)]
      if (sameEntity(b, m)) continue
      if (!m) { if (r) out.push(`${label}: 지운 ${kind} ${id}가 남음`); continue }
      if (!r) { if (!announced.has(`${kind}:${id}`)) out.push(`${label}: ${kind} ${id}가 사라짐`); continue }
      const o = find(other, kind, id)
      for (const group of fieldGroups(kind, fieldNames(b, m, r))) {
        if (sameEntity(groupValue(b, group), groupValue(m, group))) continue
        if (sameEntity(groupValue(m, group), groupValue(r, group))) continue
        const values = valueFields(group)
        const provenanceOnly = o && sameEntity(groupValue(m, values), groupValue(o, values))
          && sameEntity(groupValue(m, values), groupValue(r, values))
        if (!provenanceOnly) out.push(`${label}: ${kind} ${id} ${values.join('+')} 값이 바뀜`)
      }
    }
  }
  return out
}

export interface SeedReport {
  failures: Failures
  conflicts: Record<string, number>
  structural: Record<string, number>
  limit: number
}

const flip = (s: MergeSide): MergeSide => (s === 'ours' ? 'theirs' : 'ours')
const flipAll = (choices: Record<string, MergeSide>) => Object.fromEntries(Object.entries(choices).map(([k, s]) => [k, flip(s)]))

/** 같은 조상에서 갈라진 두 장면으로 성질을 모두 확인한다. */
export function checkProperties(base: Scene, ours: Scene, theirs: Scene, rng: Rng): SeedReport {
  const report: SeedReport = { failures: [], conflicts: {}, structural: {}, limit: 0 }
  const f = report.failures
  const exact = (label: string, plan: MergePlan, expected: Scene) => {
    if (plan.conflicts.length) f.push(`${label}: 충돌이 생김 ${plan.conflicts.map((c) => c.key).join(', ')}`)
    const r = resolved(label, plan, {}, f)
    if (r && !sameEntity(r.scene, expected)) f.push(`${label}: 결과가 다름`)
  }
  exact('merge(B,X,X)=X', planMerge(base, ours, ours), ours)
  exact('merge(B,X,X)=X', planMerge(base, theirs, theirs), theirs)
  exact('merge(B,B,T)=T', planMerge(base, base, theirs), theirs)
  exact('merge(B,O,B)=O', planMerge(base, ours, base), ours)

  const plan = planMerge(base, ours, theirs)
  const swapped = planMerge(base, theirs, ours)
  if (swapped.conflicts.map((c) => c.key).join() !== plan.conflicts.map((c) => c.key).join()) f.push('양쪽을 바꾸면 충돌 키가 다름')
  report.conflicts['자동 기하 합침'] = plan.notes.filter((n) => n.code === 'GEOMETRY_MERGED').length
  for (const c of plan.conflicts) {
    const label = c.type === 'geometry' ? `geometry(${c.reason})` : c.type
    report.conflicts[label] = (report.conflicts[label] ?? 0) + 1
    // 사용자 결정 D: 기본 선택은 삭제 충돌에만 있다.
    if ((c.type === 'delete') !== (c.defaultSide !== undefined)) f.push(`${c.key}: 기본 선택이 결정 D와 다름`)
  }

  // 기본 선택만으로는 필드·기하 충돌이 남으면 결과를 만들지 않는다.
  const bare = plan.resolve({})
  const needed = plan.conflicts.filter((c) => !c.defaultSide).map((c) => c.key)
  if (needed.length > 0 && (bare.status !== 'unresolved' || bare.unresolved.join() !== needed.join())) f.push('고르지 않은 충돌이 있는데 결과를 만듦')
  if (needed.length === 0 && bare.status !== 'ok') f.push('고를 것이 없는데 결과를 만들지 않음')

  const issuesO = validateScene(ours)
  const issuesT = validateScene(theirs)
  const runs: [string, Record<string, MergeSide>][] = [
    ['모두 받는 쪽', choiceMap(chooseAll(plan, 'ours'))],
    ['모두 보내는 쪽', choiceMap(chooseAll(plan, 'theirs'))],
    ['무작위 선택', Object.fromEntries(plan.conflicts.map((c) => [c.key, rng.chance(0.5) ? 'ours' : 'theirs'] as const))],
    // 삭제 충돌은 기본(살리기)에 맡기고 나머지만 무작위로 고른다.
    ['삭제는 기본', Object.fromEntries(plan.conflicts.filter((c) => !c.defaultSide).map((c) => [c.key, rng.chance(0.5) ? 'ours' : 'theirs'] as const))],
  ]
  for (const [label, choices] of runs) {
    const result = resolved(label, plan, choices, f)
    if (!result) continue
    f.push(...checkResult(label, result))
    const batch = checkAsBatch(label, ours, result.scene)
    f.push(...batch.failures)
    if (batch.limit) report.limit++
    // 받는 쪽과 보내는 쪽을 바꿔 반대로 고르면 같은 결과여야 한다. 기본 선택은 채워서 비교한다.
    const filled = Object.fromEntries(plan.conflicts.map((c) => [c.key, choices[c.key] ?? c.defaultSide!]))
    const mirrored = resolved(`${label}(양쪽 바꿈)`, swapped, flipAll(filled), f)
    if (mirrored && !sameEntity(mirrored.scene, result.scene)) f.push(`${label}: 양쪽을 바꾸면 결과가 다름`)
    for (const i of checkMerge(issuesO, issuesT, result.scene).structural) report.structural[i.code] = (report.structural[i.code] ?? 0) + 1
  }
  const allOurs = resolved('모두 받는 쪽', plan, choiceMap(chooseAll(plan, 'ours')), [])
  const allTheirs = resolved('모두 보내는 쪽', plan, choiceMap(chooseAll(plan, 'theirs')), [])
  if (allOurs) f.push(...keepsChanges('모두 받는 쪽', base, ours, theirs, allOurs))
  if (allTheirs) f.push(...keepsChanges('모두 보내는 쪽', base, theirs, ours, allTheirs))
  return report
}

/**
 * 기하 묶음마다 받는 쪽, 보내는 쪽, 무작위를 골라 새 OPEN_END 수를 센다(M5-1a 기준 2).
 * geometry를 끄면 묶음 없이 끝마다 따로 고른다(묶음이 왜 필요한지 보이는 비교).
 */
export function openEndsByChoice(base: Scene, ours: Scene, theirs: Scene, rng: Rng, geometry = true) {
  const plan = planMerge(base, ours, theirs, { geometry })
  const before = [...validateScene(ours), ...validateScene(theirs)]
  const pick = (side: () => MergeSide) => Object.fromEntries(plan.conflicts.map((c) => [c.key, side()]))
  let fresh = 0
  for (const choices of [pick(() => 'ours'), pick(() => 'theirs'), pick(() => (rng.chance(0.5) ? 'ours' : 'theirs'))]) {
    const r = plan.resolve(choices)
    if (r.status !== 'ok') throw new Error('모두 골랐는데 결과가 없다')
    fresh += checkMerge(before, [], r.scene).structural.filter((i) => i.code === 'OPEN_END').length
  }
  return { fresh, conflicts: plan.conflicts.length, geometry: plan.conflicts.filter((c) => c.type === 'geometry').length }
}
