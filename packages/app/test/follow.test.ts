import type { PresenceEvent, PresenceSight, PresenceViewpoint } from '@home-renderer/collab'
import { describe, expect, it } from 'vitest'
import { FollowController, type FollowTarget, type FollowView } from '../src/state/follow.ts'
import { Store } from '../src/state/store.ts'

/** 접속 상태 대신 시험이 직접 바꾸는 시점 목록 */
function world(level = 'level-1') {
  let sights: PresenceSight[] = []
  let synced = true
  const listeners = new Set<(event: PresenceEvent) => void>()
  const three = new Store<FollowView>({ mode: 'orbit', viewpoint: null })
  const state = { level, chosen: [] as string[], lost: [] as FollowTarget[] }
  const follow = new FollowController({
    presence: {
      viewpoints: () => sights,
      synced: () => synced,
      on: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    },
    three,
    level: () => state.level,
    chooseLevel: (id) => { state.chosen.push(id) },
    onLost: (who) => { state.lost.push(who) },
  })
  const emit = () => { for (const l of [...listeners]) l({ type: 'change' }) }
  return {
    follow, three, state, listeners,
    /** 다른 사람(tab-b)의 시점을 바꾸고 알린다. null이면 3D를 닫았다. */
    move(viewpoint: PresenceViewpoint | null, clientId = 'tab-b') {
      sights = sights.filter((s) => s.clientId !== clientId)
      if (viewpoint) sights.push({ clientId, userId: 'u-b', name: '지원', color: '#e11d48', viewpoint })
      emit()
    },
    offline() { synced = false; sights = []; emit() },
    /** 다시 연결해 서버의 전체 목록을 받았다. 그 사람이 아직 있으면 viewpoint가 함께 온다. */
    online(viewpoint: PresenceViewpoint | null) {
      synced = true
      if (viewpoint) sights = [{ clientId: 'tab-b', userId: 'u-b', name: '지원', color: '#e11d48', viewpoint }]
      emit()
    },
    /** 화면이 층을 바꾸고 다시 그렸다. */
    changeLevel(id: string) { state.level = id; follow.levelChanged(id) },
  }
}
const vp = (x: number, extra: Partial<PresenceViewpoint> = {}): PresenceViewpoint =>
  ({ levelId: 'level-1', position: { x, y: 2000 }, eyeHeight: 1500, heading: 90, pitch: 0, mode: 'first-person', ...extra })
const TARGET = { clientId: 'tab-b', name: '지원' }

describe('따라가기 (M5-11, RT-4)', () => {
  it('켜면 그 사람의 시점과 보기 방법을 넣고, 움직일 때마다 따라간다. 장면 밖의 저장소만 바꾼다', () => {
    const w = world()
    w.move(vp(1000))
    w.follow.start(TARGET)
    expect(w.follow.target.get()).toEqual(TARGET)
    expect(w.three.get()).toEqual({ mode: 'first-person', viewpoint: { levelId: 'level-1', position: { x: 1000, y: 2000 }, eyeHeight: 1500, heading: 90, pitch: 0 } })
    w.move(vp(1500, { mode: 'orbit', eyeHeight: 8000, pitch: -60 }))
    expect(w.three.get()).toMatchObject({ mode: 'orbit', viewpoint: { position: { x: 1500 }, eyeHeight: 8000, pitch: -60 } })
    // 다른 사람의 시점이 바뀌어도 따라가는 사람이 아니면 그대로다.
    const before = w.three.get()
    w.move(vp(9000), 'tab-c')
    expect(w.three.get()).toBe(before)
  })

  it('같은 시점이 다시 와도 저장소를 다시 쓰지 않는다', () => {
    const w = world()
    w.move(vp(1000))
    w.follow.start(TARGET)
    let writes = 0
    w.three.subscribe(() => { writes++ })
    w.move(vp(1000))
    expect(writes).toBe(0)
  })

  it('그만두면 더 따라가지 않고 구독을 푼다', () => {
    const w = world()
    w.move(vp(1000))
    w.follow.start(TARGET)
    w.follow.stop()
    expect(w.follow.target.get()).toBeNull()
    expect(w.listeners.size).toBe(0)
    w.move(vp(3000))
    expect(w.three.get().viewpoint?.position.x).toBe(1000)
  })

  it('남의 층이 다르면 층을 먼저 바꾸고, 바뀐 뒤에 시점을 넣는다', () => {
    const w = world()
    w.move(vp(1000, { levelId: 'level-2' }))
    w.follow.start(TARGET)
    expect(w.state.chosen).toEqual(['level-2'])
    expect(w.three.get().viewpoint).toBeNull()
    w.changeLevel('level-2')
    expect(w.three.get().viewpoint).toMatchObject({ levelId: 'level-2', position: { x: 1000 } })
    expect(w.follow.target.get()).toEqual(TARGET)
    // 그 사람이 다시 다른 층으로 가면 따라간다.
    w.move(vp(2000, { levelId: 'level-1' }))
    expect(w.state.chosen).toEqual(['level-2', 'level-1'])
    w.changeLevel('level-1')
    expect(w.three.get().viewpoint).toMatchObject({ levelId: 'level-1', position: { x: 2000 } })
  })

  it('내가 층을 바꾸면 멈춘다', () => {
    const w = world()
    w.move(vp(1000))
    w.follow.start(TARGET)
    w.changeLevel('level-3')
    expect(w.follow.target.get()).toBeNull()
    w.move(vp(5000))
    expect(w.three.get().viewpoint?.position.x).toBe(1000)
  })

  it('그 사람이 3D를 닫거나 나가면 멈추고 알린다', () => {
    const w = world()
    w.move(vp(1000))
    w.follow.start(TARGET)
    w.move(null)
    expect(w.follow.target.get()).toBeNull()
    expect(w.state.lost).toEqual([TARGET])
  })

  it('내 연결이 끊긴 동안은 기다렸다가 다시 연결되면 이어서 따라간다', () => {
    const w = world()
    w.move(vp(1000))
    w.follow.start(TARGET)
    w.offline()
    expect(w.follow.target.get()).toEqual(TARGET)
    expect(w.state.lost).toEqual([])
    w.online(vp(4000))
    expect(w.three.get().viewpoint?.position.x).toBe(4000)
    expect(w.follow.target.get()).toEqual(TARGET)
    // 끊긴 사이 그 사람이 나갔으면 다시 연결된 뒤에 알린다.
    w.offline()
    w.online(null)
    expect(w.follow.target.get()).toBeNull()
    expect(w.state.lost).toEqual([TARGET])
  })

  it('시점이 아직 없는 사람을 켜면 바로 알리고 멈춘다', () => {
    const w = world()
    w.follow.start(TARGET)
    expect(w.follow.target.get()).toBeNull()
    expect(w.state.lost).toEqual([TARGET])
  })
})
