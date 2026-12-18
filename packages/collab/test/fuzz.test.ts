import { describe, expect, it } from 'vitest'
import { runClientFuzz } from '../src/testing/index.ts'

// 더 많이 돌리려면: node scripts/fuzz.ts --from 1 --to 1000 --steps 400. 실패한 시드는 --seed N으로 재현한다.
describe('실시간 클라이언트 무작위 시험 (기준 2~5)', () => {
  it('시드 1~40: 끊김, 재시작, 새로고침, 탭 닫기, 되돌리기를 섞어도 모두 같은 장면이 되고 묶음이 조용히 사라지지 않는다', async () => {
    const failed: string[] = []
    const total: Record<string, number> = {}
    for (let seed = 1; seed <= 40; seed++) {
      const result = await runClientFuzz({ seed, steps: 300 })
      for (const [k, v] of Object.entries(result.stats)) total[k] = (total[k] ?? 0) + v
      if (!result.ok) failed.push(`시드 ${seed}(node scripts/fuzz.ts --seed ${seed} --steps 300): ${result.problems.slice(0, 3).join(' / ')}`)
    }
    expect(failed).toEqual([])
    // 시험이 실제로 그 경로를 지났는지
    for (const key of ['undo:confirmed', 'redo:confirmed', 'undoCancelled', 'adoptions', 'settled', 'snapshots', 'restarts', 'resets', 'exported', 'undo:rejected:ENDPOINT_CHANGED']) {
      expect(total[key] ?? 0, key).toBeGreaterThan(0)
    }
  }, 60_000)

  it('같은 시드는 같은 결과를 낸다', async () => {
    const [a, b] = [await runClientFuzz({ seed: 7, steps: 200 }), await runClientFuzz({ seed: 7, steps: 200 })]
    expect(a).toEqual(b)
  })
})
