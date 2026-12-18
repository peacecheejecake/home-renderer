import { runClientFuzz } from '@home-renderer/collab/testing'
import { describe, expect, it } from 'vitest'
import { RealFuzzRoom } from './fuzz-room.ts'

/**
 * M3-8의 클라이언트 무작위 시험을 실제 방(RoomManager, Room, SQLite 저장소)에 돌린다.
 * 실제 클라이언트(openCollabClient) 여러 개가 가상 네트워크로 붙어 끊김, 재시작, 기록 지우기, 되돌리기, 서버 안 에이전트를 섞는다.
 */
describe('실제 방에서 클라이언트 무작위 시험(M3-8의 runClientFuzz)', () => {
  it('시드 1~40: 모든 탭이 서버와 같은 장면이 되고, 묶음이 두 번 확정되거나 조용히 사라지지 않는다', async () => {
    const failed: string[] = []
    const total: Record<string, number> = {}
    for (let seed = 1; seed <= 40; seed++) {
      const rooms: RealFuzzRoom[] = []
      const result = await runClientFuzz({
        seed, steps: 300,
        makeRoom: (scene, options) => {
          const room = RealFuzzRoom.create(scene, options)
          rooms.push(room)
          return room
        },
      })
      for (const [k, v] of Object.entries(result.stats)) total[k] = (total[k] ?? 0) + v
      const errors = rooms.flatMap((r) => r.errors.map(String))
      if (!result.ok || errors.length > 0) failed.push(`시드 ${seed}: ${[...result.problems, ...errors].slice(0, 3).join(' / ')}`)
      for (const room of rooms) await room.close()
    }
    if (process.env.ROOM_REPORT) console.log(total)
    expect(failed).toEqual([])
    // 시험이 실제로 그 경로를 지났는지. 다시 실행의 확정은 FakeRoom에서도 40시드에 한 번꼴이라 보내기까지만 본다.
    for (const key of ['undo:confirmed', 'redo', 'stranded:epoch', 'adoptions', 'settled', 'snapshots', 'restarts', 'resets', 'agent', 'prunes', 'undo:rejected:ENDPOINT_CHANGED']) {
      expect(total[key] ?? 0, key).toBeGreaterThan(0)
    }
  }, 120_000)
})
