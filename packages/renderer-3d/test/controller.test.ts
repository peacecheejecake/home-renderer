import { applyChanges, updateEntity, viewDirection, type Viewpoint } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { beforeEach, describe, expect, it } from 'vitest'
import { CameraController, DEFAULT_EYE_HEIGHT } from '../src/controller.ts'
import { EchoFilter } from '../src/echo.ts'
import { buildLevelModel } from '../src/model.ts'
import type { ViewMode } from '../src/view-math.ts'

const L = 'level-1'
const model = buildLevelModel(homeScene, L)
const at = (x: number, y: number, extra: Partial<Viewpoint> = {}): Viewpoint =>
  ({ levelId: L, position: { x, y }, eyeHeight: 1500, heading: 0, pitch: 0, ...extra })

let now = 0
beforeEach(() => { now = 0 })
function start(mode: ViewMode, viewpoint: Viewpoint | null = null) {
  const c = new CameraController(L, mode, model)
  c.resize(1000, 700)
  c.sync(L, mode, viewpoint, now)
  return c
}

describe('시점 주고받기', () => {
  it('기본 시점은 한 번 알리고, 밖에서 받은 시점은 그대로 쓰고 알리지 않는다', () => {
    const c = start('orbit')
    expect(c.takeReport(now)).toEqual(c.view)
    expect(c.takeReport(now)).toBeNull()
    for (const pitch of [-90, -30, 0, 40, 90]) {
      const given = at(1234.5, -99, { eyeHeight: 7000, heading: 123.4, pitch })
      c.sync(L, 'orbit', given, now)
      expect(c.view).toEqual(given)
      expect(c.takeReport(now)).toBeNull()
    }
  })

  it('걷는 동안 늦게 되돌아온 알림이 카메라를 뒤로 끌지 않는다', () => {
    const c = start('first-person', at(1300, 2700))
    const sent: Viewpoint[] = []
    for (let i = 0; i < 10; i++) {
      c.walk(0, 50)
      sent.push(c.takeReport(now += 16)!)
      if (i >= 3) c.sync(L, 'first-person', structuredClone(sent[i - 3]!), now)
      expect(c.view.position.y).toBeCloseTo(2700 - 50 * (i + 1), 6)
    }
  })

  it('저장해 둔 예전 시점으로 돌아갈 수 있다', () => {
    const c = start('first-person', at(1300, 2700))
    c.walk(0, 100)
    const saved = c.takeReport(now += 16)!
    c.sync(L, 'first-person', saved, now)
    c.walk(0, 500)
    c.sync(L, 'first-person', c.takeReport(now += 16)!, now)
    c.sync(L, 'first-person', saved, now += 16)
    expect(c.view).toEqual(saved)
  })

  it('알림을 되돌려 넣지 않아도, 시간이 지나면 예전 시점을 받아들인다', () => {
    const filter = new EchoFilter()
    filter.send(at(1, 1), 0)
    expect(filter.isEcho(at(1, 1), 500)).toBe(true)
    filter.send(at(1, 1), 1000)
    expect(filter.isEcho(at(1, 1), 5000)).toBe(false)
  })

  it('같은 값을 다시 받으면 움직인 카메라를 되돌리지 않는다', () => {
    const c = start('first-person', at(1300, 2700))
    c.walk(0, 500)
    c.sync(L, 'first-person', at(1300, 2700), now)
    expect(c.view.position.y).toBeCloseTo(2200, 6)
  })

  it('다른 층의 시점은 무시하고, 그 층으로 바뀌면 따른다', () => {
    const c = start('orbit')
    const before = c.view
    const other = { ...at(0, 0), levelId: 'L2' }
    c.sync(L, 'orbit', other, now)
    expect(c.view).toBe(before)
    c.sync('L2', 'orbit', other, now)
    expect(c.view).toEqual(other)
  })
})

describe('누가 옮긴 시점인지 (M5-11 따라가기)', () => {
  it('처음 시점, 화면 크기 맞춤, 모드·층 전환으로 스스로 옮긴 것은 사용자 움직임이 아니다', () => {
    const c = start('orbit')
    expect(c.takeReport(now)).not.toBeNull()
    expect(c.reportedByUser).toBe(false)
    c.resize(800, 600)
    expect(c.takeReport(now)).not.toBeNull()
    expect(c.reportedByUser).toBe(false)
    c.sync(L, 'first-person', null, now)
    expect(c.takeReport(now += 16)).not.toBeNull()
    expect(c.reportedByUser).toBe(false)
    c.sync('level-2', 'first-person', null, now)
    expect(c.takeReport(now += 16)).not.toBeNull()
    expect(c.reportedByUser).toBe(false)
  })

  it('끌기, 확대, 걷기, 처음 시점 단추는 사용자 움직임이다', () => {
    const c = start('orbit')
    c.takeReport(now)
    const moves: ((c: CameraController) => void)[] = [
      (c) => c.drag(10, 0), (c) => c.zoom(0.9), (c) => c.pan(5, 5), (c) => c.reset(),
    ]
    for (const move of moves) {
      move(c)
      expect(c.takeReport(now += 16)).not.toBeNull()
      expect(c.reportedByUser).toBe(true)
    }
    const walker = start('first-person', at(1300, 2700))
    walker.walk(0, 100)
    expect(walker.takeReport(now += 16)).not.toBeNull()
    expect(walker.reportedByUser).toBe(true)
  })

  it('알리기 전에 사용자 움직임과 스스로 옮긴 것이 겹치면 사용자 움직임으로 알린다', () => {
    const c = start('orbit')
    c.takeReport(now)
    c.drag(10, 0)
    c.sync(L, 'first-person', null, now)
    expect(c.takeReport(now += 16)).not.toBeNull()
    expect(c.reportedByUser).toBe(true)
  })

  it('스스로 옮긴 뒤 알리기 전에 사용자가 움직이면 사용자 움직임으로 알린다', () => {
    const c = start('orbit')
    c.takeReport(now)
    c.sync(L, 'first-person', null, now)
    c.drag(10, 0)
    expect(c.takeReport(now += 16)).not.toBeNull()
    expect(c.reportedByUser).toBe(true)
  })

  it('밖에서 받은 시점(따라가기)은 모드와 함께 와도 알리지 않는다', () => {
    const c = start('orbit')
    c.takeReport(now)
    c.sync(L, 'first-person', at(1300, 2700, { heading: 30 }), now)
    expect(c.takeReport(now += 16)).toBeNull()
    c.sync(L, 'orbit', at(1400, 2700, { eyeHeight: 6000, pitch: -60 }), now)
    expect(c.takeReport(now += 16)).toBeNull()
  })
})

describe('모드 전환', () => {
  it('궤도에서 보던 곳 근처의 방 안에 눈높이로 서고, 돌아오면 전의 궤도 시점이다', () => {
    const c = start('orbit')
    c.drag(100, 20)
    const orbit = c.view
    c.takeReport(now)
    c.sync(L, 'first-person', null, now)
    expect(c.view.eyeHeight).toBe(DEFAULT_EYE_HEIGHT)
    expect(c.view.pitch).toBe(0)
    expect(c.view.heading).toBe(orbit.heading)
    const { x, y } = c.view.position
    expect(x > 0 && x < 7500 && y > 0 && y < 6300).toBe(true)
    expect(c.takeReport(now)).toEqual(c.view)
    const walked = c.view
    c.sync(L, 'orbit', null, now)
    expect(c.view).toEqual(orbit)
    c.sync(L, 'first-person', null, now)
    expect(c.view).toEqual(walked)
  })

  it('모드와 함께 새 시점이 오면 그 시점을 쓴다', () => {
    const c = start('orbit')
    c.takeReport(now)
    c.sync(L, 'first-person', at(1300, 1550), now)
    expect(c.view).toEqual(at(1300, 1550))
    expect(c.takeReport(now)).toBeNull()
  })
})

describe('장면 변경', () => {
  it('장면이 바뀌어도 시점은 그대로다', () => {
    const scene = applyChanges(homeScene, updateEntity(homeScene, 'walls', 'wall-top', { height: 5000 }))
    for (const mode of ['orbit', 'first-person'] as const) {
      const c = start(mode)
      const before = c.view
      c.setModel(buildLevelModel(scene, L))
      c.sync(L, mode, null, now)
      expect(c.view).toEqual(before)
    }
  })

  it('빈 장면에 처음 내용이 들어오면 화면에 맞춘다', () => {
    const c = new CameraController(L, 'orbit', { ...model, bounds: null, items: [], blockers: [], faces: [] })
    c.resize(1000, 700)
    c.sync(L, 'orbit', null, now)
    c.setModel(model)
    expect(c.view).toEqual(start('orbit').view)
  })
})

describe('조작', () => {
  const target = (c: CameraController) => {
    const d = viewDirection(c.view)
    return [c.view.position.x + d.x * c.distance, c.view.position.y + d.y * c.distance, c.view.eyeHeight + d.elevation * c.distance]
  }

  it('궤도 회전과 확대는 중심을 유지하고, 아래로는 바닥 밑으로 내려가지 않는다', () => {
    const c = start('orbit')
    const center = target(c)
    c.drag(250, -80)
    c.zoom(0.5)
    target(c).forEach((v, i) => expect(v).toBeCloseTo(center[i]!, 4))
    c.drag(0, -5000)
    expect(c.view.pitch).toBe(-5)
    expect(c.view.eyeHeight).toBeGreaterThan(0)
    c.drag(0, 5000)
    expect(c.view.pitch).toBe(-90)
  })

  it('오른쪽으로 끌면 장면이 손을 따라오는 방향으로 돈다', () => {
    const orbit = start('orbit', at(3000, 8000, { eyeHeight: 7000, pitch: -45 }))
    orbit.drag(100, 0)
    expect(orbit.view.heading).toBeCloseTo(30, 6)
    expect(orbit.view.position.x).toBeLessThan(3000)
    const walking = start('first-person', at(1300, 1550, { heading: 90 }))
    walking.drag(100, 0)
    expect(walking.view.heading).toBeCloseTo(60, 6)
  })

  it('궤도 이동은 장면이 손가락을 따라오는 방향이다', () => {
    const c = start('orbit', at(3000, 3000, { eyeHeight: 10_000, pitch: -90 }))
    c.pan(100, 50)
    expect(c.view.position.x).toBeLessThan(3000)
    expect(c.view.position.y).toBeLessThan(3000)
    expect(c.view.eyeHeight).toBe(10_000)
  })

  it('1인칭에서 키는 보는 방향을 기준으로 움직이고 눈높이를 지킨다', () => {
    const c = start('first-person', at(1300, 1550, { heading: 90, pitch: -40, eyeHeight: 1620 }))
    c.keys.add('KeyW')
    expect(c.tick(0.1)).toBe(true)
    expect(c.view.position.x).toBeCloseTo(1450, 3)
    expect(c.view.position.y).toBeCloseTo(1550, 3)
    c.keys.clear()
    c.keys.add('KeyD')
    c.tick(0.1)
    expect(c.view.position.y).toBeCloseTo(1700, 3)
    expect(c.view.eyeHeight).toBe(1620)
    c.keys.clear()
    c.keys.add('ArrowRight')
    c.tick(0.1)
    expect(c.view.heading).toBeGreaterThan(90)
    c.keys.clear()
    expect(c.tick(0.1)).toBe(false)
  })

  it('벽에 막혀 제자리면 알리지 않는다', () => {
    const c = start('first-person', at(1300, 1550))
    c.walk(0, 5000)
    c.takeReport(now)
    c.walk(0, 100)
    expect(c.takeReport(now)).toBeNull()
  })

  it('처음 시점에서는 층 전체가 화면 안에 들어온다', () => {
    for (const [width, height] of [[1000, 700], [390, 660]] as const) {
      const c = new CameraController(L, 'orbit', model)
      c.resize(width, height)
      c.sync(L, 'orbit', null, now)
      const { min, max, height: top } = model.bounds!
      const forward = viewDirection(c.view)
      const up = viewDirection({ ...c.view, pitch: c.view.pitch + 90 })
      const right = viewDirection({ heading: c.view.heading + 90, pitch: 0 })
      const tan = Math.tan((c.fov * Math.PI) / 360)
      for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const h of [0, top]) {
        const v = { x: x - c.view.position.x, y: y - c.view.position.y, elevation: h - c.view.eyeHeight }
        const dot = (d: typeof v) => v.x * d.x + v.y * d.y + v.elevation * d.elevation
        expect(Math.abs(dot(up)) / dot(forward)).toBeLessThan(tan)
        expect(Math.abs(dot(right)) / dot(forward)).toBeLessThan((tan * width) / height)
      }
    }
  })
})
