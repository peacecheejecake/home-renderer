import {
  DEFAULT_SNAP, addEntity, applyChanges, boxVersion, emptyScene, facesAgainstWall, findConflicts, invertChanges, placeFurniture,
  placementGaps, removeEntity, stackedOn, updateEntity, type FurnitureVersion, type Point, type Scene,
} from '@home-renderer/scene-core'
import { describe, expect, test } from 'vitest'
import { clearanceOf, conflictText, levelConflicts } from '../src/edit/clearance.ts'
import {
  attachBodyEdit, dragEdit, duplicateEdit, gapEdit, placeFixtureEdit, placeItemEdit, stackDownEdit, stackUpEdit, turnBodyEdit, wallFaces,
  type Edit, type EditContext,
} from '../src/edit/edits.ts'
import { handlesOf } from '../src/edit/handles.ts'
import type { PlanViewport } from '../src/camera.ts'

const levelId = 'level-1'
const p = (x: number, y: number): Point => ({ x, y })
const context = (scene: Scene, rest: Partial<EditContext> = {}): EditContext =>
  ({ scene, levelId, reach: 100, snap: { ...DEFAULT_SNAP }, ...rest })
const apply = (scene: Scene, result: Edit | null) => {
  expect(result?.problem ?? null).toBeNull()
  return applyChanges(scene, result!.changes)
}
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}

const sofa = boxVersion({ width: 1800, depth: 900, height: 800 }, '소파')
const lamp = boxVersion({ width: 300, depth: 300, height: 400 }, '스탠드')
const table = boxVersion({ width: 1600, depth: 800, height: 720 }, '식탁')
const stool = boxVersion({ width: 400, depth: 400, height: 450 }, '의자')

/** 가로 6000, 세로 4000인 방. 벽 두께 200, 벽의 안쪽 면은 x 100~5900, y 100~3900이다. 위쪽 벽 가운데에 여닫이문이 있다. */
function room(): Scene {
  let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400 }))
  const corners = [p(0, 0), p(6000, 0), p(6000, 4000), p(0, 4000)]
  corners.forEach((start, i) => {
    scene = applyChanges(scene, addEntity(scene, 'walls', { id: `w${i}`, levelId, start, end: corners[(i + 1) % 4]!, thickness: 200 }))
  })
  scene = applyChanges(scene, addEntity(scene, 'rooms', { id: 'r', levelId, name: '방', type: 'living', anchor: p(3000, 2000) }))
  return scene
}
const put = (scene: Scene, version: FurnitureVersion, id: string, x: number, y: number, rotation = 0, elevation = 0) =>
  applyChanges(scene, placeFurniture(scene, version, { id, levelId, position: { x, y, elevation }, rotation }))
const drag = (scene: Scene, id: string, from: Point, to: Point, rest: Partial<EditContext> = {}) =>
  dragEdit(context(scene, rest), { type: 'placement', id }, from, to)

describe('가구 놓기', () => {
  test('사본과 배치가 한 변경 목록이고, 되돌리면 배치가 없어진다', () => {
    const scene = room()
    const result = placeItemEdit(context(scene), { type: 'furniture', version: sofa }, p(3000, 2000), 'new')
    expect(result.changes.map((c) => `${c.type}:${c.kind}`)).toEqual(['put:furnitureVersions', 'put:placements'])
    expect(result.select).toEqual({ kind: 'placements', id: 'new' })
    const after = apply(scene, result)
    expect(after.placements.new!.size).toEqual(sofa.size)
    expect(after.placements.new!.position.elevation).toBe(0)
    const undone = applyChanges(after, invertChanges(scene, result.changes))
    expect(undone.placements).toEqual({})
  })

  test('벽 가까이에서는 뒷면이 벽에 붙고 앞면이 방을 본다', () => {
    const scene = room()
    for (const [raw, rotation] of [[p(3000, 150), 0], [p(5850, 2000), 90], [p(2000, 3850), 180], [p(150, 2000), 270]] as const) {
      const after = apply(scene, placeItemEdit(context(scene), { type: 'furniture', version: sofa }, raw, 'new'))
      const placed = after.placements.new!
      expect(placed.rotation).toBe(rotation)
      expect(facesAgainstWall(after, placed).back).toBe(true)
      expect(findConflicts(after)).toEqual([])
    }
  })

  test('벽면 가운데 가까이 놓으면 가운데에 맞는다. 설비는 벽 가운데에 맞추지 않는다', () => {
    const scene = room()
    const ctx = context(scene, { snap: { ...DEFAULT_SNAP, grid: false } })
    const after = apply(scene, placeItemEdit(ctx, { type: 'furniture', version: sofa }, p(2960, 150), 'new'))
    expect(after.placements.new!.position.x).toBe(3000)
    const fixture = apply(scene, placeFixtureEdit(ctx, 'washbasin', p(2960, 150), 'f'))
    expect(fixture.fixtures.f!.position.x).toBe(2960)
  })

  test('빈 공간도 놓고, 이름과 크기가 그대로다', () => {
    const scene = room()
    const after = apply(scene, placeItemEdit(context(scene), { type: 'void', size: { width: 1200, depth: 600, height: 750 }, name: '책상 자리' }, p(3000, 2000), 'v', 0))
    expect(after.placements.v).toMatchObject({ name: '책상 자리', item: { type: 'void' }, size: { width: 1200, depth: 600, height: 750 } })
  })

  test('바닥에서의 높이를 받는다', () => {
    const scene = room()
    const after = apply(scene, placeItemEdit(context(scene), { type: 'furniture', version: lamp }, p(3000, 2000), 'l', 1200))
    expect(after.placements.l!.position.elevation).toBe(1200)
  })
})

describe('가구 옮기기', () => {
  test('가로나 세로로 고정하면 다른 축은 1mm도 바뀌지 않는다. 37도로 놓인 가구도 같다', () => {
    const next = random(3)
    for (let i = 0; i < 200; i++) {
      const rotation = i % 2 === 0 ? 37 : 0
      const scene = put(room(), sofa, 's', 2000 + Math.round(next() * 2000), 1500 + Math.round(next() * 1000), rotation)
      const body = scene.placements.s!
      const from = p(body.position.x, body.position.y)
      const to = p(from.x + (next() - 0.5) * 3000, from.y + (next() - 0.5) * 3000)
      for (const lock of ['x', 'y'] as const) {
        const result = drag(scene, 's', from, to, { lock })
        const moved = apply(scene, result).placements.s!
        const other = lock === 'x' ? 'y' : 'x'
        expect(moved.position[other]).toBe(body.position[other])
        expect(moved.position.elevation).toBe(body.position.elevation)
      }
    }
  })

  test('잡은 점과 놓은 점이 실수여도 고정한 방향으로 옮기고, 다른 축은 원래의 정수 값이다', () => {
    const next = random(17)
    for (let i = 0; i < 400; i++) {
      // 정수 + 실수 - 같은 실수가 정수로 돌아오지 않는 일은 두 수의 2의 거듭제곱 구간이 다를 때 생긴다.
      // 난수는 2의 거듭제곱으로 나눈 값이라 그대로 더하면 오차가 없으므로, 화면에서 잡은 점처럼 3으로 나눈 값을 쓴다.
      const scene = put(room(), sofa, 's', 1950, 1700, i % 3 === 0 ? 37 : 0)
      const body = scene.placements.s!
      const from = p(body.position.x + ((next() - 0.5) * 2000) / 3, body.position.y + ((next() - 0.5) * 1000) / 3)
      const to = p(from.x + 500.3 + (next() - 0.5) * 1000, from.y + 211.7 + (next() - 0.5) * 1000)
      const lock = i % 2 === 0 ? 'x' as const : 'y' as const
      const snap = i % 4 < 2 ? { ...DEFAULT_SNAP } : { ...DEFAULT_SNAP, enabled: false }
      const result = drag(scene, 's', from, to, { lock, snap, reach: 200 })!
      expect(result.problem).toBeNull()
      const moved = applyChanges(scene, result.changes).placements.s!
      expect(moved.position[lock === 'x' ? 'y' : 'x']).toBe(body.position[lock === 'x' ? 'y' : 'x'])
      expect(Number.isInteger(moved.position.x) && Number.isInteger(moved.position.y)).toBe(true)
    }
  })

  test('고정한 방향으로 움직여 벽면에 닿는다', () => {
    const scene = put(room(), sofa, 's', 3000, 2000)
    const moved = apply(scene, drag(scene, 's', p(3000, 2000), p(3030, 3500), { lock: 'y' })).placements.s!
    expect(moved.position).toEqual({ x: 3000, y: 3900 - 450, elevation: 0 })
  })

  test('맞춤을 끄면 움직인 만큼만 옮기고, 바닥에서의 높이는 그대로다', () => {
    const scene = put(room(), lamp, 'l', 3000, 2000, 0, 700)
    const moved = apply(scene, drag(scene, 'l', p(3000, 2000), p(3123.4, 1987.6), { snap: { ...DEFAULT_SNAP, enabled: false } })).placements.l!
    expect(moved.position).toEqual({ x: 3123, y: 1988, elevation: 700 })
  })

  test('위에 얹힌 것은 함께 옮기고, 끄면 따로 옮긴다', () => {
    let scene = put(room(), table, 't', 3000, 2000)
    scene = put(scene, lamp, 'l', 3200, 2100, 0, 720)
    expect(stackedOn(scene, 't')).toEqual(['l'])
    const off = { ...DEFAULT_SNAP, enabled: false }
    const together = apply(scene, drag(scene, 't', p(3000, 2000), p(3500, 2000), { snap: off }))
    expect(together.placements.l!.position).toEqual({ x: 3700, y: 2100, elevation: 720 })
    const alone = apply(scene, drag(scene, 't', p(3000, 2000), p(3500, 2000), { snap: off, carry: false }))
    expect(alone.placements.l!.position).toEqual(scene.placements.l!.position)
    // 돌리면 얹힌 것도 함께 돈다.
    const turned = apply(scene, turnBodyEdit(scene, 'placements', 't', 90))
    expect(turned.placements.l!.rotation).toBe(90)
    expect(turned.placements.l!.position).toEqual({ x: 2900, y: 2200, elevation: 720 })
  })

  test('끄는 중에 가구가 지워지면 변경이 없다', () => {
    const scene = put(room(), sofa, 's', 3000, 2000)
    const removed = applyChanges(scene, removeEntity(scene, 'placements', 's'))
    expect(drag(removed, 's', p(3000, 2000), p(3500, 2000))).toBeNull()
  })

  test('다른 곳에서 크기가 바뀐 빈 공간도 지금의 장면에서 다시 계산한다', () => {
    let scene = apply(room(), placeItemEdit(context(room()), { type: 'void', size: { width: 1000, depth: 600, height: 700 } }, p(3000, 2000), 'v'))
    scene = applyChanges(scene, updateEntity(scene, 'placements', 'v', { size: { width: 2000, depth: 600, height: 700 } }))
    const moved = apply(scene, drag(scene, 'v', p(3000, 2000), p(3000, 3650), { lock: 'y' })).placements.v!
    expect(moved.size.width).toBe(2000)
    expect(moved.position.y).toBe(3900 - 300)
  })

  test('벽면 조각은 장면이 같으면 한 번만 계산한다', () => {
    const scene = room()
    expect(wallFaces(scene, levelId)).toBe(wallFaces(scene, levelId))
    expect(wallFaces(scene, levelId).length).toBeGreaterThan(0)
  })
})

describe('크기, 돌리기, 복제, 올리기', () => {
  const view: PlanViewport = {
    scale: 0.1, width: 800, height: 600, transform: '', toScreen: (q: Point) => ({ x: q.x * 0.1, y: q.y * 0.1 }), toPlan: (q: Point) => ({ x: q.x * 10, y: q.y * 10 }),
  } as unknown as PlanViewport

  test('가구에는 크기 손잡이가 없고 빈 공간에는 있다. 가구의 크기를 바꾸는 끌기는 거절한다', () => {
    let scene = put(room(), sofa, 's', 3000, 2000)
    scene = apply(scene, placeItemEdit(context(scene), { type: 'void', size: { width: 1000, depth: 600, height: 700 } }, p(1500, 2000), 'v'))
    const kinds = (id: string) => handlesOf(scene, levelId, { kind: 'placements', id }, view).map((h) => h.target.type)
    expect(kinds('s')).toEqual(['placement-rotate'])
    expect(kinds('v')).toEqual(['placement-side', 'placement-side', 'placement-side', 'placement-side', 'placement-rotate'])
    const refused = dragEdit(context(scene), { type: 'placement-side', id: 's', side: 'right' }, p(3900, 2000), p(4200, 2000))!
    expect(refused.problem).not.toBeNull()
    expect(refused.changes).toEqual([])
    const wider = apply(scene, dragEdit(context(scene, { snap: { ...DEFAULT_SNAP, enabled: false } }), { type: 'placement-side', id: 'v', side: 'right' }, p(2000, 2000), p(2300, 2000)))
    expect(wider.placements.v!.size.width).toBe(1300)
    expect(wider.placements.v!.position.x).toBe(scene.placements.v!.position.x + 150)
  })

  test('벽에 붙이기와 돌리기', () => {
    const scene = put(room(), sofa, 's', 3000, 2000, 30)
    const attached = apply(scene, attachBodyEdit(scene, 'placements', 's'))
    expect(facesAgainstWall(attached, attached.placements.s!).back).toBe(true)
    const turned = apply(scene, turnBodyEdit(scene, 'placements', 's', 30 + 90))
    expect(turned.placements.s!.rotation).toBe(120)
  })

  test('복제는 같은 사본을 쓰고 원래 가구와 부딪치지 않는 옆자리에 놓는다', () => {
    const scene = put(room(), sofa, 's', 5000, 2000)
    const result = duplicateEdit(scene, 's', 'copy')!
    expect(result.changes.map((c) => c.kind)).toEqual(['furnitureVersions', 'placements'])
    const after = apply(scene, result)
    expect(after.placements.copy!.item).toEqual(scene.placements.s!.item)
    expect(after.placements.copy!.rotation).toBe(0)
    // 오른쪽은 벽에 걸리므로 왼쪽에 놓는다.
    expect(after.placements.copy!.position).toEqual({ x: 3200, y: 2000, elevation: 0 })
    expect(findConflicts(after)).toEqual([])
    expect(result.select).toEqual({ kind: 'placements', id: 'copy' })
  })

  test('아래 가구 위에 올리고 바닥에 내린다', () => {
    let scene = put(room(), table, 't', 3000, 2000)
    scene = put(scene, lamp, 'l', 3200, 2100)
    const up = apply(scene, stackUpEdit(scene, 'l'))
    expect(up.placements.l!.position.elevation).toBe(720)
    expect(stackedOn(up, 't')).toEqual(['l'])
    const down = apply(up, stackDownEdit(up, 'l'))
    expect(down.placements.l!.position.elevation).toBe(0)
    const alone = put(room(), lamp, 'l', 3000, 2000)
    expect(stackUpEdit(alone, 'l')!.problem).not.toBeNull()
  })
})

describe('간격과 충돌', () => {
  test('간격 숫자를 입력하면 그 면의 간격이 그 값이 되도록 옮긴다. 기울어진 가구도 된다', () => {
    for (const rotation of [0, 90, 37]) {
      const scene = put(room(), sofa, 's', 3000, 2000, rotation)
      for (const face of ['back', 'right', 'front', 'left'] as const) {
        const gap = placementGaps(scene, scene.placements.s!).find((g) => g.face === face)!
        expect(gap.distance).not.toBeNull()
        const after = apply(scene, gapEdit(scene, 's', face, gap.distance!, 250))
        const now = placementGaps(after, after.placements.s!).find((g) => g.face === face)!
        expect(Math.abs(now.distance! - 250)).toBeLessThanOrEqual(1)
      }
    }
  })

  test('작은 가구가 큰 가구 앞면을 파고들어도 큰 가구의 옆면은 옆 벽까지의 간격을 보여준다', () => {
    let scene = put(room(), table, 't', 3000, 2000)
    // 식탁 앞면(+y, 2400)을 의자가 파고든다. 높이가 겹친다.
    scene = put(scene, stool, 'c', 2600, 2450)
    const raw = placementGaps(scene, scene.placements.t!)
    expect(raw.filter((g) => g.overlap).map((g) => g.face).sort()).toContain('left')
    const shown = clearanceOf(scene, 't')!
    const left = shown.gaps.find((g) => g.face === 'left')!
    expect(left.overlap).toBe(false)
    expect(left.distance).toBe(3000 - 800 - 100)
    expect(left.target?.kind).toBe('walls')
    expect(shown.overlaps).toEqual([{ target: { kind: 'placements', id: 'c' }, at: expect.anything() }])
  })

  test('벽을 파고든 면은 겹침이고 간격이 없다', () => {
    const scene = put(room(), sofa, 's', 3000, 300)
    const shown = clearanceOf(scene, 's')!
    expect(shown.gaps.find((g) => g.face === 'back')).toMatchObject({ overlap: true, distance: null })
    expect(shown.overlaps.some((o) => o.target.kind === 'walls')).toBe(true)
  })

  test('충돌과 문 열림 침범을 구분해 알린다', () => {
    let scene = room()
    scene = applyChanges(scene, addEntity(scene, 'openings', {
      id: 'door', kind: 'door', position: { wallId: 'w0', x: 3000, y: 0 }, width: 900, height: 2100, sillHeight: 0, swing: { hinge: 'start', side: 'right' },
    }))
    scene = put(scene, lamp, 'l', 3000, 400)
    scene = put(scene, sofa, 's', 3000, 2000)
    scene = put(scene, table, 't', 3500, 2300)
    const found = levelConflicts(scene, levelId)
    expect(found.map((c) => c.kind).sort()).toEqual(['collision', 'door-swing'])
    expect(conflictText(scene, found, 'l')).toBe('문 열림 침범: 문')
    expect(conflictText(scene, found, 't')).toBe('충돌: 소파')
    expect(levelConflicts(scene, levelId)).toBe(found)
  })
})
