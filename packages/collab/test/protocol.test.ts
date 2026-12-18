import { applyChanges, updateEntity, type Change } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { COLLAB_LIMITS, PROTOCOL_VERSION, findConflicts, parseClientMessage } from '../src/index.ts'

const submit = {
  type: 'submit', clientId: 'tab-1', opNo: 1, baseSeq: 0, epoch: 0,
  batch: { id: 'b1', label: '방 이름', actor: { type: 'user' }, kind: 'edit', changes: [{ anything: true }] },
}

describe('클라이언트 메시지의 형식', () => {
  it('hello와 submit을 받는다. 변경의 내용은 checkBatch에 맡긴다', () => {
    const hello = { type: 'hello', protocol: PROTOCOL_VERSION, clientId: 'tab-1', lastSeq: 0, epoch: 0 }
    expect(parseClientMessage(hello)).toEqual(hello)
    expect(parseClientMessage(JSON.parse(JSON.stringify(submit)))).toEqual(submit)
  })

  it('겉 형식이 틀리면 null이다', () => {
    const bad: unknown[] = [
      null, 'x', { type: 'other' },
      { ...submit, opNo: 0 }, { ...submit, opNo: 1.5 }, { ...submit, clientId: '' },
      { ...submit, clientId: 'x'.repeat(COLLAB_LIMITS.id + 1) },
      { ...submit, extra: 1 },
      { ...submit, batch: { ...submit.batch, kind: 'merge' } },
      { ...submit, batch: { ...submit.batch, actor: { type: 'agent', name: ' ' } } },
      { ...submit, batch: { ...submit.batch, actor: { type: 'user', userId: 'someone' } } },
      { ...submit, batch: { ...submit.batch, changes: {} } },
      { type: 'hello', clientId: 'a', lastSeq: -1, epoch: 0, protocol: 1 },
    ]
    for (const message of bad) expect(parseClientMessage(message), JSON.stringify(message)).toBeNull()
  })
})

describe('겹침 알림', () => {
  const rename = (name: string): Change[] => updateEntity(homeScene, 'rooms', 'room-living', { name })
  it('보낸 사람이 보기 전에 다른 클라이언트가 확정한 같은 요소를 알린다. 자기 것과 사본은 빼고 가장 최근 것만 남긴다', () => {
    const version: Change = { type: 'put', kind: 'furnitureVersions', entity: { id: 'v' } as never }
    const others = [
      { seq: 3, clientId: 'b', changes: rename('b1') },
      { seq: 4, clientId: 'a', changes: rename('a0') },
      { seq: 5, clientId: 'c', changes: [...rename('c1'), version] },
    ]
    const mine = [...rename('a1'), version, ...updateEntity(homeScene, 'fixtures', 'fixture-tall', { name: 'x' })]
    expect(findConflicts(mine, 'a', others)).toEqual([{ kind: 'rooms', id: 'room-living', otherClientId: 'c', otherSeq: 5 }])
    expect(findConflicts(mine, 'a', [])).toEqual([])
    // 자기 확정만 겹치면 알리지 않는다.
    expect(findConflicts(mine, 'a', [{ seq: 4, clientId: 'a', changes: rename('a0') }])).toEqual([])
    expect(applyChanges(homeScene, mine).rooms['room-living']!.name).toBe('a1')
  })
})
