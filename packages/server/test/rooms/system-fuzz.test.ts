import { runClientFuzz } from '@home-renderer/collab/testing'
import { describe, expect, it } from 'vitest'
import { SystemFuzzRoom } from './system-fuzz-room.ts'

/**
 * M3-18 기준 2: 5명이 무작위로 편집하는 중에 끊김, 서버 재시작, 커밋, 되돌리기, 회수(내보내기와 다시 들이기)를 섞는다.
 * M5-6 기준 8: 곁 브랜치를 main에 병합하는 일도 섞는다(SystemFuzzRoom의 #merge). 병합 커밋의 장면이 그 번호의 확정 장면과 같아야 한다.
 * 남은 사람의 장면이 서버와 같고, 확정된 변경이 서버 장면·커밋·되돌리기 전 자동 커밋 어디에선가 남아 있어야 한다.
 *
 * 평소에는 300단계 300시드(약 20초)로 돈다. 40시드로는 회수한 연결을 닫지 않는 결함 같은 드문 경우를 놓쳐(M3-18 리뷰) 늘렸다.
 * 길게 돌리거나 실패한 시드를 다시 돌리려면:
 *   SYSTEM_FUZZ_SEEDS=1000 SYSTEM_FUZZ_STEPS=300 pnpm --filter @home-renderer/server test test/rooms/system-fuzz.test.ts
 *   SYSTEM_FUZZ_SEEDS=1000 SYSTEM_FUZZ_STEPS=600 pnpm --filter @home-renderer/server test test/rooms/system-fuzz.test.ts
 *   SYSTEM_FUZZ_SEED=17 pnpm --filter @home-renderer/server test test/rooms/system-fuzz.test.ts
 */
const single = process.env.SYSTEM_FUZZ_SEED === undefined ? null : Number(process.env.SYSTEM_FUZZ_SEED)
const from = single ?? Number(process.env.SYSTEM_FUZZ_FROM ?? 1)
const to = single ?? from + Number(process.env.SYSTEM_FUZZ_SEEDS ?? 300) - 1
const steps = Number(process.env.SYSTEM_FUZZ_STEPS ?? 300)
const long = single !== null || process.env.SYSTEM_FUZZ_SEEDS !== undefined || process.env.SYSTEM_FUZZ_STEPS !== undefined
const again = (seed: number) => `SYSTEM_FUZZ_SEED=${seed} SYSTEM_FUZZ_STEPS=${steps} pnpm --filter @home-renderer/server test test/rooms/system-fuzz.test.ts`

describe('5명 무작위 편집에 끊김, 재시작, 커밋, 되돌리기, 병합, 회수를 섞는다(M3-18 기준 2, M5-6 기준 8)', () => {
  it(`시드 ${from}~${to}, 단계 ${steps}: 남은 사람의 장면이 같고 확정된 변경을 잃지 않는다`, async () => {
    const failed: string[] = []
    const total: Record<string, number> = {}
    for (let seed = from; seed <= to; seed++) {
      const rooms: SystemFuzzRoom[] = []
      const result = await runClientFuzz({
        seed, steps,
        // 5명. 소유자는 탭 두 개로 같은 브라우저의 탭 넘기기도 함께 본다.
        browsers: [2, 1, 1, 1, 1],
        makeRoom: (scene, options) => {
          const room = SystemFuzzRoom.create(scene, options)
          rooms.push(room)
          return room
        },
      })
      for (const [k, v] of Object.entries(result.stats)) total[k] = (total[k] ?? 0) + v
      const errors = rooms.flatMap((r) => r.errors.map((e) => (e instanceof Error ? e.stack ?? e.message : String(e))))
      if (!result.ok || errors.length > 0) {
        const line = `시드 ${seed}(다시 돌리기: ${again(seed)}): ${[...result.problems, ...errors].slice(0, 5).join(' / ')}`
        // 실패한 시드는 바로 찍는다. 시험이 시간 초과로 끝나도 남는다.
        console.error(line)
        failed.push(line)
      }
      for (const room of rooms) await room.close()
    }
    if (process.env.ROOM_REPORT) console.log(total)
    expect(failed).toEqual([])
    if (single !== null) return
    // 시험이 실제로 그 경로를 지났는지
    for (const key of [
      'edits', 'offline', 'restarts', 'revokes', 'restores', 'commit:created', 'commit:recalled', 'revert:revert', 'revert:autoCommit',
      'history:CONFLICT', 'stranded:forbidden', 'stranded:epoch', 'verify:commit', 'verify:revert', 'settled',
      'merge:done', 'merge:withConflicts', 'merge:recalled', 'verify:merge',
    ]) {
      expect(total[key] ?? 0, key).toBeGreaterThan(0)
    }
  }, long ? 3_600_000 : 120_000)

  it('같은 시드는 같은 결과를 낸다(실패한 시드를 그대로 다시 돌릴 수 있다)', async () => {
    const once = async (seed: number) => {
      const rooms: SystemFuzzRoom[] = []
      const result = await runClientFuzz({
        seed, steps: 300, browsers: [2, 1, 1, 1, 1],
        makeRoom: (scene, options) => { const room = SystemFuzzRoom.create(scene, options); rooms.push(room); return room },
      })
      for (const room of rooms) await room.close()
      return result
    }
    for (const seed of [3, 17]) expect(await once(seed)).toEqual(await once(seed))
  }, 60_000)
})
