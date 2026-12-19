import { applyChanges, removeEntity, type Viewpoint } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { CameraController } from '../src/controller.ts'
import { buildLevelModel } from '../src/model.ts'
import type { ViewMode } from '../src/view-math.ts'

/**
 * 나란히 비교(VC-8)처럼 두 화면이 제어형 시점 하나를 함께 쓴다.
 * 부모는 어느 쪽이 알린 시점이든 하나의 값에 넣고 두 화면에 똑같이 내려준다(마지막에 알린 것이 이긴다).
 */
const L = 'level-1'
const left = buildLevelModel(homeScene, L)
// 비교하는 두 장면은 다르다. 오른쪽은 벽 하나를 지운 장면이다.
const right = buildLevelModel(applyChanges(homeScene, removeEntity(homeScene, 'walls', 'wall-room3-right')), L)

function pair(mode: ViewMode = 'orbit') {
  let now = 0
  let shared: Viewpoint | null = null
  let sharedMode = mode
  const a = new CameraController(L, mode, left)
  const b = new CameraController(L, mode, right)
  a.resize(500, 700)
  b.resize(500, 700)
  const reports = { a: 0, b: 0 }
  /** 한 프레임: 두 화면이 알릴 것을 알리고, 부모가 새 값을 두 화면에 내려준다. 이 프레임에 알린 수를 돌려준다. */
  const frame = () => {
    now += 16
    let sent = 0
    for (const [name, c] of [['a', a], ['b', b]] as const) {
      const report = c.takeReport(now)
      if (report) {
        reports[name]++
        sent++
        shared = structuredClone(report)
      }
    }
    a.sync(L, sharedMode, shared, now)
    b.sync(L, sharedMode, shared, now)
    return sent
  }
  /**
   * 알림이 멎을 때까지 돌리고 알림이 있었던 프레임 수를 돌려준다.
   * 속성으로 받은 모드는 다음 프레임에 알리므로 조용한 프레임이 셋 이어져야 멎은 것으로 본다.
   */
  const settle = () => {
    let busy = 0
    let quiet = 0
    for (let i = 0; i < 20 && quiet < 3; i++) {
      if (frame() > 0) { busy++; quiet = 0 } else quiet++
    }
    if (quiet < 3) throw new Error('알림이 멎지 않는다')
    return busy
  }
  /** 부모가 새 시점을 정해 내려준다(방으로 이동 등). */
  const give = (view: Viewpoint) => {
    shared = view
    a.sync(L, sharedMode, shared, now)
    b.sync(L, sharedMode, shared, now)
  }
  const setMode = (m: ViewMode) => { sharedMode = m }
  frame()
  return { a, b, frame, settle, give, reports, setMode }
}

describe('두 화면이 시점 하나를 함께 쓴다', () => {
  it('처음 띄운 뒤 같은 시점으로 모이고 더 알리지 않는다', () => {
    const p = pair()
    expect(p.settle()).toBeLessThanOrEqual(1)
    expect(p.b.view).toEqual(p.a.view)
    for (let i = 0; i < 20; i++) expect(p.frame()).toBe(0)
  })

  it('한쪽을 움직이면 다른 쪽이 매 프레임 따라가고, 따라간 쪽은 알리지 않는다', () => {
    const p = pair()
    p.settle()
    const before = { ...p.reports }
    for (let i = 0; i < 30; i++) {
      p.a.drag(4, 1)
      expect(p.frame()).toBe(1)
      expect(p.b.view).toEqual(p.a.view)
    }
    expect(p.reports.a - before.a).toBe(30)
    expect(p.reports.b).toBe(before.b)
    expect(p.settle()).toBe(0)

    // 반대쪽도 같다.
    for (let i = 0; i < 10; i++) {
      p.b.zoom(0.95)
      p.frame()
      expect(p.a.view).toEqual(p.b.view)
    }
    expect(p.reports.a - before.a).toBe(30)
    expect(p.settle()).toBe(0)
  })

  it('걷는 동안 부모가 늦게 내려준 값이 움직이는 쪽을 뒤로 끌지 않고, 멈추면 둘이 같은 곳에 선다', () => {
    const p = pair('first-person')
    p.settle()
    p.give({ levelId: L, position: { x: 1300, y: 2700 }, eyeHeight: 1500, heading: 0, pitch: 0 })
    expect(p.settle()).toBe(0)
    const delayed: Viewpoint[] = []
    let now = 10_000
    for (let i = 0; i < 20; i++) {
      p.a.walk(0, 50)
      delayed.push(structuredClone(p.a.takeReport(now += 16)!))
      // 부모가 세 프레임 늦게 내려준다.
      const late = delayed[i - 3]
      if (late) {
        p.a.sync(L, 'first-person', late, now)
        p.b.sync(L, 'first-person', late, now)
      }
      expect(p.a.view.position.y).toBeCloseTo(2700 - 50 * (i + 1), 6)
    }
    for (const late of delayed.slice(-3)) {
      p.a.sync(L, 'first-person', late, now += 16)
      p.b.sync(L, 'first-person', late, now)
    }
    expect(p.b.view).toEqual(p.a.view)
    expect(p.b.takeReport(now)).toBeNull()
    expect(p.a.takeReport(now)).toBeNull()
  })

  it('모드를 함께 바꾸면 한 프레임 알린 뒤 같은 시점으로 모인다', () => {
    const p = pair()
    p.settle()
    p.a.drag(30, 10)
    p.settle()
    // 두 장면이 달라 1인칭에서 서는 방이 다를 수 있다. 나중에 알린 쪽으로 모인다.
    p.setMode('first-person')
    expect(p.settle()).toBe(1)
    expect(p.b.view).toEqual(p.a.view)
    p.setMode('orbit')
    expect(p.settle()).toBe(1)
    expect(p.b.view).toEqual(p.a.view)
    for (let i = 0; i < 20; i++) expect(p.frame()).toBe(0)
  })
})
