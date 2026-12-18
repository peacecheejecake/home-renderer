// 실시간 클라이언트 무작위 시험. 실패한 시드는 --seed N으로 다시 돌린다.
//   node scripts/fuzz.ts --from 1 --to 200 --steps 300
//   node scripts/fuzz.ts --seed 17
import { runClientFuzz } from '../src/testing/fuzz.ts'

const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? Number(process.argv[i + 1]) : fallback
}
const single = arg('seed', NaN)
const [from, to] = Number.isNaN(single) ? [arg('from', 1), arg('to', 100)] : [single, single]
const steps = arg('steps', 300)
const total: Record<string, number> = {}
let failed = 0
const started = performance.now()
for (let seed = from; seed <= to; seed++) {
  const result = await runClientFuzz({ seed, steps })
  for (const [k, v] of Object.entries(result.stats)) total[k] = (total[k] ?? 0) + v
  if (!result.ok) {
    failed += 1
    console.log(`실패 시드 ${seed}:\n  ${result.problems.slice(0, 10).join('\n  ')}`)
  }
}
console.log(`시드 ${from}~${to}, 단계 ${steps}: 실패 ${failed}개, ${Math.round(performance.now() - started)}ms`)
console.log('합계', total)
process.exitCode = failed > 0 ? 1 : 0
