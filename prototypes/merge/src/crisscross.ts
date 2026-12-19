import { editScene } from './edits.ts'
import { entityKey, fieldGroups, fieldNames, find, groupValue, same } from './fields.ts'
import { createGraph, mergeBase } from './graph.ts'
import { planMerge, type Conflict, type MergePlan, type Side } from './merge.ts'
import { makeRng, seedIds, type Rng } from './rng.ts'
import { kinds, type Scene } from './sc.ts'
import { baseScene } from './scenes.ts'

/**
 * 엇갈린 병합 실험(완료 기준 3).
 *   C0 ─ A1 ─ MA(=A1←B1) ─ A2
 *     └ B1 ─ MB(=B1←A1) ─ B2      마지막으로 A2를 B2에 병합한다. 가장 가까운 공통 조상은 A1과 B1 둘이다.
 * MA와 MB는 같은 충돌을 서로 다르게 고를 수 있다(무작위). 마지막 병합을 세 가지 조상으로 해 본다.
 * - A1 또는 B1 하나(계획 2.3: 가장 최근 하나)
 * - 가상 조상: A1과 B1을 C0 기준으로 합치고 충돌은 C0 값으로 둔 장면(git의 재귀 병합과 같은 생각)
 *
 * 묶음마다 "바라는 결과"를 두 병합 뒤의 편집으로 정한다.
 * - MA와 MB가 같은 값이면: A2만 바꿨으면 A2 값, B2만 바꿨으면 B2 값, 둘 다 다르게 바꿨으면 충돌, 아무도 안 바꿨으면 그 값.
 * - MA와 MB가 다르면(두 병합이 다르게 골랐으면) 뒤에서 아무도 안 바꿨을 때 충돌을 바란다. 나머지는 판정하지 않는다.
 * 세는 것: 잘못된 충돌(충돌 하나가 담은 묶음이 모두 값을 바람), 조용히 잃은 변경(값을 바란 묶음이 충돌 없이 다른 값),
 * 놓친 충돌(충돌을 바란 묶음이 충돌 없이 정해짐).
 *   node src/crisscross.ts --from 1 --to 500 --steps 8 --after 4
 */

type Strategy = 'A1' | 'B1' | 'virtual'
interface Tally {
  /** 담은 묶음이 모두 값을 바랐는데 생긴 충돌의 수 */
  spurious: number
  /** 값을 바랐는데 충돌 없이 다른 값이 된 묶음의 수(조용히 잃은 변경) */
  lost: number
  /** 두 병합이 다르게 고른 것을 다시 묻지 않은 묶음의 수 */
  missedDisagreement: number
  /** 뒤에서 양쪽이 다르게 고쳤는데 묻지 않은 묶음의 수 */
  missedBoth: number
  conflicts: number
}
const ABSENT = Symbol('없음')

const randomChoices = (plan: MergePlan, rng: Rng) =>
  Object.fromEntries(plan.conflicts.map((c) => [c.key, rng.chance(0.5) ? 'ours' : 'theirs'] as [string, Side]))

/** 충돌에 든 묶음의 키 집합. 요소 전체 항목은 그 요소의 모든 묶음이다. */
function conflicted(conflicts: readonly Conflict[]) {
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
  candidates: number
  chosen: string
  tallies: Record<Strategy, Tally>
  /** 단일 조상에서 잘못되거나 잃은 사례(보고서에 옮길 예) */
  examples: string[]
}

export async function crissCross(seed: number, steps: number, after: number): Promise<CrissCrossOutcome> {
  const rng = makeRng(seed)
  seedIds(rng)
  const c0 = editScene(baseScene(), rng, 3)
  const a1 = editScene(c0, rng, steps)
  const b1 = editScene(c0, rng, steps)
  const mb = planMerge(c0, b1, a1)
  const ma = planMerge(c0, a1, b1)
  const MB = mb.resolve(randomChoices(mb, rng)).scene
  const MA = ma.resolve(randomChoices(ma, rng)).scene
  const A2 = editScene(MA, rng, after)
  const B2 = editScene(MB, rng, after)

  const g = createGraph()
  const C0 = g.commit([], c0)
  const A1 = g.commit([C0], a1)
  const B1 = g.commit([C0], b1)
  const MBc = g.commit([B1, A1], MB)
  const MAc = g.commit([A1, B1], MA)
  const A2c = g.commit([MAc], A2)
  const B2c = g.commit([MBc], B2)
  const base = await mergeBase(g, B2c, A2c)

  const virtualPlan = planMerge(c0, a1, b1)
  const virtual = virtualPlan.resolve(Object.fromEntries(virtualPlan.conflicts.map((c) => [c.key, 'base' as const]))).scene
  const bases: Record<Strategy, Scene> = { A1: a1, B1: b1, virtual }

  const tallies = {} as Record<Strategy, Tally>
  const examples: string[] = []
  for (const [strategy, b] of Object.entries(bases) as [Strategy, Scene][]) {
    const plan = planMerge(b, B2, A2)
    const isConflicted = conflicted(plan.conflicts)
    const result = plan.resolve().scene
    const tally: Tally = { spurious: 0, lost: 0, missedDisagreement: 0, missedBoth: 0, conflicts: plan.conflicts.length }
    /** 묶음마다 바라는 결과: value(그 값), conflict, null(판정하지 않음) */
    const wanted = new Map<string, 'value' | 'conflict' | null>()
    const groupsOf = new Map<string, string[]>()
    for (const kind of kinds) {
      if (kind === 'furnitureVersions') continue
      const ids = new Set([MA, MB, A2, B2].flatMap((s) => Object.keys(s[kind])))
      for (const id of ids) {
        const key = entityKey(kind, id)
        const es = [MA, MB, A2, B2, result].map((s) => find(s, kind, id))
        for (const group of fieldGroups(kind, fieldNames(...es))) {
          const v = (i: number) => (es[i] ? groupValue(es[i], group) : ABSENT)
          const [vMA, vMB, vA2, vB2, vR] = [v(0), v(1), v(2), v(3), v(4)]
          const postA = !same(vA2, vMA)
          const postB = !same(vB2, vMB)
          const gk = `${key}|${group[0]}`
          groupsOf.set(key, [...(groupsOf.get(key) ?? []), gk])
          const isC = isConflicted(key, group[0]!)
          if (!same(vMA, vMB)) {
            // 두 병합이 다르게 고른 것. 뒤에서 아무도 고치지 않았으면 다시 물어야 한다.
            wanted.set(gk, !postA && !postB ? 'conflict' : null)
            if (!postA && !postB && !isC) tally.missedDisagreement++
            continue
          }
          if (postA && postB && !same(vA2, vB2)) {
            wanted.set(gk, 'conflict')
            if (!isC) tally.missedBoth++
            continue
          }
          wanted.set(gk, 'value')
          const expected = postA ? vA2 : vB2
          if (!isC && !same(vR, expected)) {
            tally.lost++
            if (strategy !== 'virtual' && examples.length < 3) {
              const show = (x: unknown) => (x === ABSENT ? '(없음)' : JSON.stringify(x))
              examples.push(`${strategy} ${kind} ${id} ${group[0]}: 바란 값 ${show(expected)}, 결과 ${show(vR)}`)
            }
          }
        }
      }
    }
    // 충돌 하나가 담은 묶음이 모두 "값"을 바랐으면 잘못된 충돌이다.
    for (const c of plan.conflicts) {
      const keys = c.items.flatMap((i) => (i.fields === null ? groupsOf.get(entityKey(i.kind, i.id)) ?? [] : [`${entityKey(i.kind, i.id)}|${i.fields[0]}`]))
      if (keys.every((k) => wanted.get(k) === 'value')) tally.spurious++
    }
    tallies[strategy] = tally
  }
  return { candidates: base.candidates.length, chosen: base.chosen === A1 ? 'A1' : 'B1', tallies, examples }
}

async function main() {
  const arg = (name: string, fallback: number) => {
    const i = process.argv.indexOf(`--${name}`)
    return i >= 0 ? Number(process.argv[i + 1]) : fallback
  }
  const [from, to, steps, after] = [arg('from', 1), arg('to', 200), arg('steps', 8), arg('after', 4)]
  const empty = () => ({ spurious: 0, lost: 0, missedDisagreement: 0, missedBoth: 0, conflicts: 0, seedsWithLost: 0, seedsWithMissed: 0, seedsWithSpurious: 0 })
  const sum = { A1: empty(), B1: empty(), virtual: empty(), chosen: empty() }
  let twoCandidates = 0
  const examples: string[] = []
  for (let s = from; s <= to; s++) {
    const out = await crissCross(s, steps, after)
    if (out.candidates === 2) twoCandidates++
    const add = (into: ReturnType<typeof empty>, t: Tally) => {
      into.spurious += t.spurious; into.lost += t.lost; into.conflicts += t.conflicts
      into.missedDisagreement += t.missedDisagreement; into.missedBoth += t.missedBoth
      if (t.lost) into.seedsWithLost++
      if (t.missedDisagreement + t.missedBoth) into.seedsWithMissed++
      if (t.spurious) into.seedsWithSpurious++
    }
    for (const k of ['A1', 'B1', 'virtual'] as const) add(sum[k], out.tallies[k])
    add(sum.chosen, out.tallies[out.chosen as Strategy])
    for (const e of out.examples) if (examples.length < 6) examples.push(`시드 ${s} ${e}`)
  }
  console.log(JSON.stringify({ seeds: to - from + 1, steps, after, twoCandidates, ...sum }, null, 1))
  console.log(examples.join('\n'))
}

if (import.meta.main) await main()
