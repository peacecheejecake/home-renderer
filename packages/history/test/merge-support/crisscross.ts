import { fieldGroups, fieldNames, groupValue, kinds, sameEntity, type Scene } from '@home-renderer/scene-core'
import {
  MAIN_BRANCH, createMemoryHistoryStore, mergeBaseScene, planMerge, type Author, type HistoryStore, type MergeConflict,
  type MergePlan, type MergeSide, type NewCommit,
} from '../../src/core.ts'
import { entityKey, find } from '../../src/merge-fields.ts'
import { editScene } from './edits.ts'
import { makeRng, seedIds, type Rng } from './rng.ts'
import { baseScene } from './scenes.ts'

/**
 * 엇갈린 병합(M5-1a 기준 3)을 실제 저장소의 병합 커밋으로 만든다.
 *   C0 ─ A1 ─ MA(=A1←B1) ─ A2      main
 *     └ B1 ─ MB(=B1←A1) ─ B2      브랜치
 * 마지막에 A2를 B2에 병합한다. 가장 가까운 공통 조상은 A1과 B1 둘이라 가상 조상을 쓴다.
 * MA와 MB는 같은 충돌을 서로 다르게 고를 수 있다(무작위).
 *
 * 묶음마다 바라는 결과를 두 병합 뒤의 편집으로 정해, 충돌 없이 다른 값이 된 것(조용히 잃은 변경)을 센다.
 * 두 병합이 같은 값이면: A2만 바꿨으면 A2 값, B2만 바꿨으면 B2 값. 두 병합이 다르거나 뒤에서 양쪽이 바꾼 것은 세지 않는다.
 *
 * 알려진 한계: 가상 조상은 A1·B1이 다르게 바꾼 묶음을 C0 값으로 둔다. 그 뒤 한쪽이 그 묶음을 정확히 C0 값으로 되돌리면
 * "바꾸지 않음"으로 보여 되돌림을 잃는다(git 재귀 병합과 같은 한계). 시드 1~500 중 시드 40 하나에서 나온다.
 */

const ABSENT = Symbol('없음')
const me: Author = { userId: 'u-1', name: '지원' }

const randomChoices = (plan: MergePlan, rng: Rng) =>
  Object.fromEntries(plan.conflicts.map((c) => [c.key, rng.chance(0.5) ? 'ours' : 'theirs'] as [string, MergeSide]))

function resolveOrThrow(plan: MergePlan, choices: Record<string, MergeSide>): Scene {
  const r = plan.resolve(choices)
  if (r.status !== 'ok') throw new Error('모두 골랐는데 결과가 없다')
  return r.scene
}

/** 충돌에 든 묶음인지. 요소 전체 항목은 그 요소의 모든 묶음이다. */
function conflicted(conflicts: readonly MergeConflict[]) {
  const whole = new Set<string>()
  const groups = new Set<string>()
  for (const c of conflicts) {
    for (const i of c.items) {
      if (i.fields === null) whole.add(entityKey(i.kind, i.id))
      else groups.add(`${entityKey(i.kind, i.id)}|${i.fields[0]}`)
    }
  }
  return (key: string, group: string) => whole.has(key) || groups.has(`${key}|${group}`)
}

export interface CrissCrossOutcome {
  /** 가장 가까운 공통 조상 후보 수 */
  candidates: number
  virtual: boolean
  /** 조용히 잃은 변경의 예. 비어 있어야 한다 */
  lost: string[]
}

export async function crissCross(seed: number, steps = 8, after = 4): Promise<CrissCrossOutcome> {
  const rng = makeRng(seed)
  seedIds(rng)
  const c0 = editScene(baseScene(), rng, 3)
  const a1 = editScene(c0, rng, steps)
  const b1 = editScene(c0, rng, steps)
  const MB = resolveOrThrow(planMerge(c0, b1, a1), randomChoices(planMerge(c0, b1, a1), rng))
  const MA = resolveOrThrow(planMerge(c0, a1, b1), randomChoices(planMerge(c0, a1, b1), rng))
  const A2 = editScene(MA, rng, after)
  const B2 = editScene(MB, rng, after)

  // 실제 저장소에 같은 모양의 이력을 만든다.
  const store: HistoryStore = createMemoryHistoryStore()
  let n = 0
  const put = async (branchId: string, scene: Scene, extra: Partial<NewCommit> = {}) => {
    const head = (await store.getBranch(branchId))!.head
    const result = await store.append({
      branchId, expectedHead: head, requestId: `r-${++n}`,
      commits: [{ author: me, coAuthors: [], message: `커밋 ${n}`, kind: 'commit', scene, ...extra }],
    })
    return result.commits[0]!.id
  }
  const C0 = await put(MAIN_BRANCH, c0)
  const side = await store.createBranch({ name: '안', from: C0, createdBy: me, requestId: 'branch' })
  const A1 = await put(MAIN_BRANCH, a1)
  const B1 = await put(side.id, b1)
  await put(MAIN_BRANCH, MA, { kind: 'merge', mergeParent: B1 })
  await put(side.id, MB, { kind: 'merge', mergeParent: A1 })
  const A2c = await put(MAIN_BRANCH, A2)
  const B2c = await put(side.id, B2)

  const bases = await store.mergeBases(B2c, A2c)
  const base = await mergeBaseScene(store, bases)
  const plan = planMerge(base.scene, B2, A2)
  const isConflicted = conflicted(plan.conflicts)
  const result = resolveOrThrow(plan, Object.fromEntries(plan.conflicts.map((c) => [c.key, c.defaultSide ?? 'ours'])))
  const lost: string[] = []
  for (const kind of kinds) {
    if (kind === 'furnitureVersions') continue
    for (const id of new Set([MA, MB, A2, B2].flatMap((s) => Object.keys(s[kind])))) {
      const key = entityKey(kind, id)
      const es = [MA, MB, A2, B2, result].map((s) => find(s, kind, id))
      for (const group of fieldGroups(kind, fieldNames(...es))) {
        const v = (i: number) => (es[i] ? groupValue(es[i], group) : ABSENT)
        const [vMA, vMB, vA2, vB2, vR] = [v(0), v(1), v(2), v(3), v(4)]
        if (!sameEntity(vMA, vMB)) continue
        const postA = !sameEntity(vA2, vMA)
        const postB = !sameEntity(vB2, vMB)
        if (postA && postB && !sameEntity(vA2, vB2)) continue
        const expected = postA ? vA2 : vB2
        if (!isConflicted(key, group[0]!) && !sameEntity(vR, expected)) lost.push(`${kind} ${id} ${group[0]}`)
      }
    }
  }
  return { candidates: bases.length, virtual: base.virtual, lost }
}
