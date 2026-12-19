import { editScene, type EditMix } from './edits.ts'
import { checkProperties, openEndsByChoice } from './properties.ts'
import { makeRng, seedIds } from './rng.ts'
import type { Scene } from './sc.ts'
import { baseScene } from './scenes.ts'

/**
 * 무작위 성질 시험. 시드마다 조상을 조금 고친 뒤 두 갈래로 steps번씩 편집하고 성질을 확인한다.
 * 실패한 시드는 --seed N으로 같은 결과를 다시 낸다.
 *   node src/fuzz.ts --from 1 --to 500 --steps 12
 *   node src/fuzz.ts --mode corners --from 1 --to 500 --steps 6   # 완료 기준 2
 *   node src/fuzz.ts --seed 17 --verbose
 */
export interface Branches { base: Scene; ours: Scene; theirs: Scene }

export function branches(seed: number, steps: number, mix: EditMix = 'all'): Branches {
  const rng = makeRng(seed)
  seedIds(rng)
  const base = editScene(baseScene(), rng, 3)
  return { base, ours: editScene(base, rng, steps, mix), theirs: editScene(base, rng, steps, mix) }
}

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? Number(process.argv[i + 1]) : fallback
}
const textArg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1]! : fallback
}

function main() {
  const seed = arg('seed', NaN)
  const [from, to] = Number.isNaN(seed) ? [arg('from', 1), arg('to', 200)] : [seed, seed]
  const steps = arg('steps', 12)
  const mode = textArg('mode', 'all')
  const verbose = process.argv.includes('--verbose')
  const started = performance.now()
  const sum = (into: Record<string, number>, add: Record<string, number>) => {
    for (const [k, v] of Object.entries(add)) into[k] = (into[k] ?? 0) + v
  }

  if (mode === 'corners') {
    let fresh = 0, freshUnbundled = 0, conflicts = 0, geometry = 0, seedsWithGeometry = 0
    for (let s = from; s <= to; s++) {
      const { base, ours, theirs } = branches(s, steps, 'geometry')
      const rng = makeRng(s * 7919)
      const withBundles = openEndsByChoice(base, ours, theirs, rng)
      const without = openEndsByChoice(base, ours, theirs, makeRng(s * 7919), false)
      fresh += withBundles.fresh
      freshUnbundled += without.fresh
      conflicts += withBundles.conflicts
      geometry += withBundles.geometry
      if (withBundles.geometry) seedsWithGeometry++
      if (withBundles.fresh > 0) console.log(`시드 ${s}: 새 OPEN_END ${withBundles.fresh}`)
    }
    console.log(JSON.stringify({
      mode, seeds: to - from + 1, steps, conflicts, geometry, seedsWithGeometry,
      newOpenEndWithBundles: fresh, newOpenEndWithoutBundles: freshUnbundled,
      seconds: Math.round((performance.now() - started) / 100) / 10,
    }))
    process.exitCode = fresh > 0 ? 1 : 0
    return
  }

  let failed = 0
  const totals = { conflicts: {}, structural: {}, review: {} } as Record<'conflicts' | 'structural' | 'review', Record<string, number>>
  let limit = 0
  let geometryItems = 0
  let geometryOneSided = 0
  for (let s = from; s <= to; s++) {
    const { base, ours, theirs } = branches(s, steps)
    const report = checkProperties(base, ours, theirs, makeRng(s * 31))
    sum(totals.conflicts, report.conflicts)
    sum(totals.structural, report.structural)
    sum(totals.review, report.review)
    limit += report.limit
    geometryItems += report.geometryItems
    geometryOneSided += report.geometryOneSided
    if (report.failures.length) {
      failed++
      console.log(`시드 ${s} 실패:\n  ${[...new Set(report.failures)].slice(0, verbose ? 50 : 5).join('\n  ')}`)
    } else if (verbose) console.log(`시드 ${s}: 통과`, JSON.stringify(report))
  }
  console.log(JSON.stringify({
    mode, seeds: to - from + 1, steps, failed, ...totals, limitRejected: limit, geometryItems, geometryOneSided,
    seconds: Math.round((performance.now() - started) / 100) / 10,
  }))
  process.exitCode = failed > 0 ? 1 : 0
}

if (import.meta.main) main()
