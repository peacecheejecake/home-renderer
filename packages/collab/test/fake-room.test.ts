import { updateEntity } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION, type ServerMessage, type Submit } from '../src/index.ts'
import { FakeRoom } from '../src/testing/index.ts'

const submit = (opNo: number, name: string, epoch = 1): Submit => ({
  type: 'submit', clientId: 'c', opNo, baseSeq: 0, epoch,
  batch: { id: `b${opNo}`, label: '이름', actor: { type: 'user' }, kind: 'edit', changes: updateEntity(homeScene, 'rooms', 'room-living', { name }) },
})
const hello = (lastSeq = 0, extra = {}) => ({ type: 'hello' as const, protocol: PROTOCOL_VERSION, clientId: 'c', lastSeq, epoch: 1, ...extra })

function open(room: FakeRoom) {
  const got: ServerMessage[] = []
  const link = room.connect((m) => got.push(m))
  return { link, got }
}

describe('시험용 방이 collab 규약대로 동작한다', () => {
  it('opNo 순서대로 처리하고, 앞질러 온 번호는 기다리며, 처리한 번호는 버린다', () => {
    const room = new FakeRoom(homeScene)
    const { link, got } = open(room)
    link.receive(hello())
    link.receive(submit(2, '둘'))
    expect(room.seq).toBe(0)
    link.receive(submit(1, '하나'))
    expect(room.scene.rooms['room-living']!.name).toBe('둘')
    link.receive(submit(1, '하나 다시'))
    expect(room.seq).toBe(2)
    expect(room.lastOpNo('c')).toBe(2)
    expect(got.filter((m) => m.type === 'confirm').map((m) => m.type === 'confirm' && m.opNo)).toEqual([1, 2])
  })

  it('재연결 응답에 lastOpNo, 뒤의 확정, 최근 거절을 주고, 기록이 없거나 장면을 청하면 장면 전체를 준다', () => {
    const room = new FakeRoom(homeScene, { logLimit: 1, recentRejects: 1 })
    const first = open(room)
    first.link.receive(hello())
    first.link.receive(submit(1, '하나'))
    first.link.receive(submit(2, '둘'))
    first.link.receive(submit(3, '셋', 9))
    first.link.receive(submit(4, '넷', 9))
    // 기록이 seq 2 하나만 남아 seq 0에서 이을 수 없다.
    const again = open(room)
    again.link.receive(hello(0))
    const welcome = again.got[0]!
    expect(welcome).toMatchObject({ type: 'welcome', lastOpNo: 4, confirms: [], snapshot: { seq: 2 } })
    expect(welcome.type === 'welcome' && welcome.rejects.map((r) => r.opNo)).toEqual([4])
    const replay = open(room)
    replay.link.receive(hello(1))
    expect(replay.got[0]).toMatchObject({ type: 'welcome', confirms: [{ seq: 2 }] })
    expect(replay.got[0]).not.toHaveProperty('snapshot')
    const fresh = open(room)
    fresh.link.receive(hello(2, { snapshot: true }))
    expect(fresh.got[0]).toMatchObject({ type: 'welcome', confirms: [], snapshot: { seq: 2 } })
  })

  it('되돌리기는 세대를 올리고 Reset을 보내며, 이전 세대의 묶음을 EPOCH로 거절한다', () => {
    const room = new FakeRoom(homeScene)
    const { link, got } = open(room)
    link.receive(hello())
    room.reset(homeScene, 'auto')
    expect(got.at(-1)).toMatchObject({ type: 'reset', epoch: 2, autoCommitBranch: 'auto' })
    link.receive(submit(1, '옛 세대'))
    expect(got.at(-1)).toMatchObject({ type: 'reject', opNo: 1, rejection: { code: 'EPOCH' } })
  })

  it('회수, 브랜치 삭제, 버전 불일치는 closed로 닫고 다시 들어와도 닫는다', () => {
    for (const [act, reason] of [['revoke', 'FORBIDDEN'], ['removeBranch', 'BRANCH_GONE'], ['protocol', 'PROTOCOL']] as const) {
      const room = new FakeRoom(homeScene)
      const { link, got } = open(room)
      link.receive(hello())
      if (act === 'protocol') room.setProtocol(PROTOCOL_VERSION + 1)
      else room[act]()
      expect(got.at(-1)).toEqual({ type: 'closed', reason })
      const again = open(room)
      again.link.receive(hello())
      expect(again.got).toEqual([{ type: 'closed', reason }])
    }
  })
})
