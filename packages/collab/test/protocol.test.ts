import { applyChanges, updateEntity, type Change } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import {
  COLLAB_LIMITS, PRESENCE_COLORS, PRESENCE_LIMITS, PROTOCOL_VERSION, PresenceTracker, REPLACE_CAUSES, findConflicts, parseClientMessage, pickPresenceColor, replaceCause,
} from '../src/index.ts'
import { VirtualClock } from '../src/testing/index.ts'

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

describe('접속 상태 메시지의 형식 (M3-9)', () => {
  const state = {
    levelId: 'level-1', cursor: { x: 10, y: -20.5 }, selection: { kind: 'walls', id: 'w1' },
    moving: [{ kind: 'placements', id: 'p1', position: { x: 1, y: 2, elevation: 0 }, rotation: 90, size: { width: 1, depth: 2, height: 3 } }],
    dropOpNo: 3,
    viewpoint: { levelId: 'level-1', position: { x: 100, y: -200 }, eyeHeight: 1500, heading: 359.9, pitch: -12.5, mode: 'first-person' },
  }
  const presence = { type: 'presence', clientId: 'tab-1', state }

  it('접속 상태와 이어받기 hello(passive)를 받는다', () => {
    expect(parseClientMessage(presence)).toEqual(presence)
    expect(parseClientMessage({ ...presence, state: null })).toEqual({ ...presence, state: null })
    // viewpoint(M5-11)는 선택 필드다. 없는 상태(예전 탭)도 그대로 받는다.
    const { viewpoint: _, ...older } = state
    expect(parseClientMessage({ ...presence, state: older })).toEqual({ ...presence, state: older })
    const hello = { type: 'hello', protocol: PROTOCOL_VERSION, clientId: 'tab-1', lastSeq: 0, epoch: 0, passive: true }
    expect(parseClientMessage(hello)).toEqual(hello)
  })

  it('이름, 색, 사용자 id를 보낼 자리가 없고, 크기와 값을 제한한다', () => {
    const bad: unknown[] = [
      { ...presence, name: '가짜 이름' }, { ...presence, color: '#000' }, { ...presence, userId: 'someone' },
      { ...presence, state: { ...state, name: '가짜' } },
      { ...presence, state: { ...state, cursor: { x: Number.NaN, y: 0 } } },
      { ...presence, state: { ...state, cursor: { x: PRESENCE_LIMITS.coordinate + 1, y: 0 } } },
      { ...presence, state: { ...state, selection: { kind: 'photos', id: 'x' } } },
      { ...presence, state: { ...state, moving: Array.from({ length: PRESENCE_LIMITS.moving + 1 }, () => state.moving[0]) } },
      { ...presence, state: { ...state, moving: [{ ...state.moving[0], size: { width: -1, depth: 1, height: 1 } }] } },
      { ...presence, state: { ...state, levelId: 'x'.repeat(101) } },
      { ...presence, state: { ...state, dropOpNo: 0 } },
      { ...presence, state: { ...state, viewpoint: { ...state.viewpoint, mode: 'top' } } },
      { ...presence, state: { ...state, viewpoint: { ...state.viewpoint, pitch: 91 } } },
      { ...presence, state: { ...state, viewpoint: { ...state.viewpoint, heading: -1 } } },
      { ...presence, state: { ...state, viewpoint: { ...state.viewpoint, heading: 361 } } },
      { ...presence, state: { ...state, viewpoint: { ...state.viewpoint, position: { x: PRESENCE_LIMITS.coordinate + 1, y: 0 } } } },
      { ...presence, state: { ...state, viewpoint: { ...state.viewpoint, levelId: 'x'.repeat(101) } } },
      { ...presence, state: { ...state, viewpoint: { ...state.viewpoint, eyeHeight: PRESENCE_LIMITS.coordinate + 1 } } },
      { ...presence, state: { ...state, viewpoint: { ...state.viewpoint, name: '가짜' } } },
      { ...presence, state: { ...state, viewpoint: null } },
      { ...presence, clientId: '' },
      { type: 'hello', protocol: PROTOCOL_VERSION, clientId: 'tab-1', lastSeq: 0, epoch: 0, passive: false },
    ]
    for (const message of bad) expect(parseClientMessage(JSON.parse(JSON.stringify(message))), JSON.stringify(message)).toBeNull()
    // NaN은 JSON으로 null이 된다. 직접 넘겨도 막는다.
    expect(parseClientMessage({ ...presence, state: { ...state, cursor: { x: Number.NaN, y: 0 } } })).toBeNull()
  })

  it('끄는 물체를 상한까지 채우고 시점까지 든 가장 큰 메시지도 크기 한도 안에 든다', () => {
    const tracker = new PresenceTracker({ clock: new VirtualClock(), clientId: 'x'.repeat(COLLAB_LIMITS.id), send: () => {}, view: () => null, nextOpNo: () => 1 })
    const uuid = () => crypto.randomUUID()
    tracker.setLocal({
      levelId: uuid(), cursor: { x: -1234567.89, y: 7654321.12 }, selection: { kind: 'placements', id: uuid() },
      moving: Array.from({ length: PRESENCE_LIMITS.moving + 20 }, () => ({
        kind: 'placements' as const, id: uuid(), rotation: -123.456789,
        position: { x: -1234567.891, y: 7654321.123, elevation: 12345.678 }, size: { width: 12345.678, depth: 12345.678, height: 12345.678 },
      })),
      viewpoint: {
        levelId: uuid(), position: { x: -1234567.891, y: 7654321.123 }, eyeHeight: -1234567.891, heading: 123.456789, pitch: -12.345678,
        mode: 'first-person',
      },
    })
    const message = { type: 'presence', clientId: 'x'.repeat(COLLAB_LIMITS.id), state: { ...tracker.local(), dropOpNo: 2 ** 31 } }
    expect(tracker.local().moving).toHaveLength(PRESENCE_LIMITS.moving)
    expect(tracker.local().viewpoint).toMatchObject({ position: { x: -1234568, y: 7654321 }, eyeHeight: -1234568, heading: 123.5, pitch: -12.3 })
    expect(parseClientMessage(message)).not.toBeNull()
    expect(new TextEncoder().encode(JSON.stringify(message)).length).toBeLessThan(PRESENCE_LIMITS.messageBytes)
  })

  it('색은 사용자 id로 정하고, 방에서 쓰는 색을 피한다', () => {
    const first = pickPresenceColor('user-a', new Set())
    expect(pickPresenceColor('user-a', new Set())).toBe(first)
    expect(PRESENCE_COLORS).toContain(first)
    expect(pickPresenceColor('user-a', new Set([first]))).not.toBe(first)
    expect(pickPresenceColor('user-a', new Set(PRESENCE_COLORS))).toBe(first)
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

describe('교체 원인 값 거르기 (M5-8 후속)', () => {
  it('알려진 원인만 남기고 모르는 값과 문자열이 아닌 값은 원인 모름이다', () => {
    for (const cause of REPLACE_CAUSES) expect(replaceCause(cause)).toBe(cause)
    for (const value of [undefined, null, '', 'future-cause', 'MERGE', 1, {}, ['merge']]) expect(replaceCause(value)).toBeUndefined()
  })
})
