import { branches, checkProperties, openEndsByChoice } from './properties.ts'
import { makeRng } from './rng.ts'

/**
 * 병합 무작위 시험을 길게 돌린다. `pnpm test`는 짧은 범위만 돌린다(test/merge-fuzz.test.ts).
 *   node test/merge-support/fuzz.ts --from 1 --to 3000 --steps 12
 *   node test/merge-support/fuzz.ts --mode corners --from 1 --to 2000 --steps 6
 *   node test/merge-support/fuzz.ts --seed 17 --verbose
 */
// 이 파일은 Node에서 직접 돌린다. 패키지의 tsconfig는 브라우저 기준이라 Node 형을 싣지 않으므로 쓰는 것만 적는다.
declare const process: { argv: string[]; exitCode?: number }

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? Number(process.argv[i + 1]) : fallback
}

function main() {
  const seed = arg('seed', NaN)
  const [from, to] = Number.isNaN(seed) ? [arg('from', 1), arg('to', 200)] : [seed, seed]
  const steps = arg('steps', 12)
  const i = process.argv.indexOf('--mode')
  const mode = i >= 0 ? process.argv[i + 1] : 'all'
  const verbose = process.argv.includes('--verbose')
  const started = performance.now()
  const sum = (into: Record<string, number>, add: Record<string, number>) => {
    for (const [k, v] of Object.entries(add)) into[k] = (into[k] ?? 0) + v
  }

  if (mode === 'corners') {
    let fresh = 0, unbundled = 0, conflicts = 0, geometry = 0
    for (let s = from; s <= to; s++) {
      const { base, ours, theirs } = branches(s, steps, 'geometry')
      const withBundles = openEndsByChoice(base, ours, theirs, makeRng(s * 7919))
      fresh += withBundles.fresh
      unbundled += openEndsByChoice(base, ours, theirs, makeRng(s * 7919), false).fresh
      conflicts += withBundles.conflicts
      geometry += withBundles.geometry
      if (withBundles.fresh > 0) console.log(`시드 ${s}: 새 OPEN_END ${withBundles.fresh}`)
    }
    console.log(JSON.stringify({ mode, seeds: to - from + 1, steps, conflicts, geometry, newOpenEnd: fresh, newOpenEndWithoutBundles: unbundled,
      seconds: Math.round((performance.now() - started) / 100) / 10 }))
    process.exitCode = fresh > 0 ? 1 : 0
    return
  }

  let failed = 0
  let limit = 0
  const totals = { conflicts: {}, structural: {} } as Record<'conflicts' | 'structural', Record<string, number>>
  for (let s = from; s <= to; s++) {
    const { base, ours, theirs } = branches(s, steps)
    const report = checkProperties(base, ours, theirs, makeRng(s * 31))
    sum(totals.conflicts, report.conflicts)
    sum(totals.structural, report.structural)
    limit += report.limit
    if (report.failures.length) {
      failed++
      console.log(`시드 ${s} 실패:\n  ${[...new Set(report.failures)].slice(0, verbose ? 50 : 5).join('\n  ')}`)
    } else if (verbose) console.log(`시드 ${s}: 통과`, JSON.stringify(report))
  }
  console.log(JSON.stringify({ mode, seeds: to - from + 1, steps, failed, ...totals, limitRejected: limit,
    seconds: Math.round((performance.now() - started) / 100) / 10 }))
  process.exitCode = failed > 0 ? 1 : 0
}

main()
