import {
  addEntity, applyChanges, boxVersion, containsPoint, emptyScene, levelTopology, type Kind, type NewEntity, type Scene, type Size,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, test } from 'vitest'
import { createViewport, fitCamera, moveAndZoom } from '../src/camera.ts'
import { hitTest } from '../src/hit.ts'
import { bodyLabelSources, onlyBodiesChange, labelSources, largestBox, placeLabels } from '../src/labels.ts'
import { roomAt, standingPoint } from '../src/navigate.ts'
import { buildPlan, planBounds } from '../src/plan.ts'
import { scenes } from '../demo/scenes.ts'

const L = 'level-1'
const size = { width: 800, height: 600 }
const add = <K extends Kind>(scene: Scene, kind: K, entity: NewEntity<K>) =>
  applyChanges(scene, addEntity(scene, kind, entity))
const furniture = (scene: Scene, size: Size) =>
  ({ scene: applyChanges(scene, addEntity(scene, 'furnitureVersions', boxVersion(size))), id: boxVersion(size).id })
const blank = () => scenes.empty!()
/** 가구 배치는 장면에 있는 사본을 가리켜야 하므로 크기가 같은 상자 사본을 함께 넣는다. */
const placement = (
  scene: Scene, id: string, width: number, depth: number, { x = 0, y = 0, elevation = 0, height = 500 } = {},
) => {
  const size = { width, depth, height }
  const version = furniture(scene, size)
  return add(version.scene, 'placements', {
    id, levelId: L, name: id, rotation: 0, position: { x, y, elevation }, size, item: { type: 'furniture', variantVersionId: version.id },
  })
}
const at = (scene: Scene, x: number, y: number, reach = 60) => hitTest(buildPlan(scene, L), { x, y }, reach)?.id ?? null

describe('좌표 변환', () => {
  const camera = { center: { x: 3000, y: 2000 }, scale: 0.1 }

  test('x는 오른쪽, y는 아래쪽이고 화면 가운데가 카메라의 중심이다', () => {
    const view = createViewport(camera, size)
    expect(view.toScreen({ x: 3000, y: 2000 })).toEqual({ x: 400, y: 300 })
    expect(view.toScreen({ x: 4000, y: 3000 })).toEqual({ x: 500, y: 400 })
    expect(view.toPlan({ x: 500, y: 400 })).toEqual({ x: 4000, y: 3000 })
  })

  test('확대하면서 옮겨도 잡은 점이 따라온다', () => {
    const from = { x: 120, y: 480 }
    const to = { x: 300, y: 90 }
    for (const factor of [0.3, 1, 2.5, 1e6, 1e-6]) {
      const held = createViewport(camera, size).toPlan(from)
      const moved = createViewport(moveAndZoom(camera, size, from, to, factor), size).toScreen(held)
      expect(moved.x).toBeCloseTo(to.x, 6)
      expect(moved.y).toBeCloseTo(to.y, 6)
    }
  })

  test('전체 보기는 모든 모양을 화면 안에 담고, 아래에 버튼 자리를 남긴다', () => {
    const bounds = planBounds(buildPlan(homeScene, L), null)!
    const small = { width: 220, height: 200 }
    const view = createViewport(fitCamera(bounds, small, 40), small)
    const a = view.toScreen({ x: bounds.minX, y: bounds.minY })
    const b = view.toScreen({ x: bounds.maxX, y: bounds.maxY })
    expect(Math.min(a.x, a.y)).toBeGreaterThan(0)
    expect(b.x).toBeLessThan(220)
    expect(b.y).toBeLessThan(160)
  })

  test('10km 도면도 전체 보기에서 더 축소할 수 있다', () => {
    const bounds = { minX: -1e7, minY: -1e7, maxX: 1e7, maxY: 1e7 }
    const fit = fitCamera(bounds, size)
    const middle = { x: 400, y: 300 }
    expect(moveAndZoom(fit, size, middle, middle, 0.8, bounds).scale).toBeCloseTo(fit.scale * 0.8)
  })
})

describe('누른 요소 찾기', () => {
  test('겹친 가구에서는 작은 것을, 크기가 같으면 높이 있는 것을 고른다', () => {
    let scene = placement(blank(), 'small', 300, 300)
    scene = placement(scene, 'large', 2000, 2000)
    expect(at(scene, 0, 0)).toBe('small')
    expect(at(scene, 800, 0)).toBe('large')
    scene = placement(scene, 'upper', 300, 300, { elevation: 1500 })
    expect(at(scene, 0, 0)).toBe('upper')
  })

  test('벽보다 문이, 방보다 벽과 경계선이 앞선다', () => {
    expect(at(homeScene, 5050, 2450)).toBe('door-room3')
    expect(at(homeScene, 5050, 3500)).toBe('wall-room3-left')
    expect(at(homeScene, 2620, 2000)).toBe('divider-living-kitchen')
    expect(at(homeScene, 1300, 1550)).toBe('room-living')
    expect(at(homeScene, 9000, 9000)).toBeNull()
  })

  test('벽의 모서리 조각도 벽으로 친다', () => {
    const scene = scenes.angled!()
    const plan = buildPlan(scene, L)
    for (const { wallId, outline } of levelTopology(scene, L).corners) {
      const middle = {
        x: outline.reduce((s, p) => s + p.x, 0) / outline.length,
        y: outline.reduce((s, p) => s + p.y, 0) / outline.length,
      }
      expect(plan.walls.find((w) => w.wall.id === wallId)!.pieces.some((p) => containsPoint(p, middle))).toBe(true)
      expect(hitTest(plan, middle, 0)?.kind).toBe('walls')
    }
  })

  test('얇은 요소는 손이 닿는 거리까지 넓혀 보지만, 옆에 나란히 있는 것이 앞서지는 않는다', () => {
    let scene = placement(blank(), 'booth', 2000, 2000)
    scene = placement(scene, 'partition', 1500, 10)
    scene = placement(scene, 'beside', 2000, 10, { x: 2010 })
    expect(at(scene, 0, 40)).toBe('partition')
    expect(at(scene, 0, 80)).toBe('booth')
    expect(at(scene, 980, 10)).toBe('booth')
    expect(at(scene, 2000, 40)).toBe('beside')
    expect(at(scene, 2000, 80)).toBeNull()
  })

  test('열린 문짝을 눌러도 문이 선택된다', () => {
    // door-entrance는 벽 바깥(오른쪽)으로 열리고 아래쪽에 경첩이 있다.
    expect(at(homeScene, 6700, 1790)).toBe('door-entrance')
    expect(at(homeScene, 5900, 1790)).toBe('room-entrance')
  })

  test('닫히지 않은 방은 기준점을 눌러 선택한다', () => {
    expect(at(scenes.angled!(), 9820, 2010)).toBe('open')
  })

  test('다른 층의 요소와 벽이 없는 문은 나오지 않는다', () => {
    let scene = add(blank(), 'levels', { id: 'level-2', name: '2층', elevation: 3000, ceilingHeight: 2400 })
    scene = placement(scene, 'sofa', 1000, 1000)
    expect(hitTest(buildPlan(scene, 'level-2'), { x: 0, y: 0 }, 10)).toBeNull()
    const opening = homeScene.openings['door-bath']!
    const broken = { ...emptyScene(), levels: scene.levels, openings: { [opening.id]: opening } }
    expect(buildPlan(broken, L).stack).toEqual([])
  })
})

describe('글자 자리', () => {
  test('가장 큰 상자를 찾는다', () => {
    const square = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 400 }, { x: 0, y: 400 }]
    const found = largestBox({ outline: square, holes: [] }, [], { width: 100, height: 50 })!
    expect(found.fit).toBeCloseTo(8, 5)
    expect(found.point).toEqual({ x: 500, y: 200 })
    // 가운데를 막으면 옆으로 비킨다. 남는 폭은 400이다.
    const block = [{ x: 400, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 400 }, { x: 400, y: 400 }]
    const aside = largestBox({ outline: square, holes: [] }, [block], { width: 100, height: 50 })!
    expect(aside.fit).toBeGreaterThan(3.8)
    expect(aside.fit).toBeLessThanOrEqual(4)
  })

  test('구멍과 겹치지 않는다', () => {
    const rect = (x0: number, y0: number, x1: number, y1: number) =>
      [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
    const hole = rect(300, 300, 700, 700).reverse()
    const { point, fit } = largestBox({ outline: rect(0, 0, 1000, 1000), holes: [hole] }, [], { width: 100, height: 100 })!
    expect(fit).toBeGreaterThan(2.8)
    expect(fit).toBeLessThanOrEqual(3)
    expect(Math.max(Math.abs(point.x - 500), Math.abs(point.y - 500))).toBeGreaterThan(300)
  })

  test('자리가 있으면 방 이름이 가구와 겹치지 않는다', () => {
    const plan = buildPlan(scenes.furnished!(), L)
    const view = createViewport({ center: { x: 3000, y: 3000 }, scale: 0.12 }, size)
    const labels = placeLabels(labelSources(plan, { size: 13, area: true, bodies: true }), view)
    const rooms = labels.filter((l) => ['room-living', 'room-kitchen', 'room-bedroom', 'room-3'].includes(l.roomId ?? ''))
    expect(rooms).toHaveLength(4)
    for (const { center, box, key } of rooms) {
      for (const sx of [-0.5, -0.25, 0, 0.25, 0.5]) for (const sy of [-0.5, 0, 0.5]) {
        const p = view.toPlan({ x: center.x + sx * box.width, y: center.y + sy * box.height })
        expect(plan.stack.filter((i) => containsPoint(i.outline, p)).map((i) => i.entity.id), key).toEqual([])
      }
    }
  })

  test('닫히지 않은 방의 이름은 벽과 겹치지 않을 때만 보인다', () => {
    const plan = buildPlan(scenes.angled!(), L)
    const sources = labelSources(plan, { size: 11.5, area: false, bodies: false })
    const labelAt = (scale: number) =>
      placeLabels(sources, createViewport({ center: { x: 9000, y: 2000 }, scale }, size)).find((l) => l.roomId === 'open')
    expect(labelAt(0.1)).toBeDefined()
    expect(labelAt(0.018)).toBeUndefined()
  })

  test('물체 이름표만 따로 구해도 함께 구한 것과 같다(끄는 동안 방 이름표를 멈출 때 쓴다)', () => {
    const plan = buildPlan(scenes.furnished!(), L)
    const rooms = labelSources(plan, { size: 13, area: true, bodies: false })
    const bodies = bodyLabelSources(plan, 13)
    expect(bodies.length).toBeGreaterThan(0)
    expect([...rooms, ...bodies]).toEqual(labelSources(plan, { size: 13, area: true, bodies: true }))
  })

  test('설비·가구만 바뀌는 미리보기에서만 방 이름표를 멈춘다', () => {
    expect(onlyBodiesChange(undefined)).toBe(false)
    expect(onlyBodiesChange([])).toBe(false)
    expect(onlyBodiesChange([{ kind: 'placements' }, { kind: 'furnitureVersions' }, { kind: 'fixtures' }])).toBe(true)
    expect(onlyBodiesChange([{ kind: 'placements' }, { kind: 'walls' }])).toBe(false)
    expect(onlyBodiesChange([{ kind: 'rooms' }])).toBe(false)
  })

  test.each(['home', 'furnished', 'angled'])('%s: 어느 배율에서도 방을 벗어나거나 서로 겹치지 않는다', (name) => {
    const plan = buildPlan(scenes[name]!(), L)
    const sources = labelSources(plan, { size: 13, area: true, bodies: true })
    let count = 0
    for (let scale = 0.01; scale < 1; scale *= 1.15) {
      const view = createViewport({ center: { x: 3000, y: 3000 }, scale }, size)
      const labels = placeLabels(sources, view)
      count += labels.length
      labels.forEach(({ key, roomId, box, center, lines, shrink }, i) => {
        for (const l of lines) expect(l.size * shrink).toBeGreaterThan(8.9)
        for (const other of labels.slice(i + 1)) {
          const apart = Math.abs(center.x - other.center.x) * 2 >= box.width + other.box.width ||
            Math.abs(center.y - other.center.y) * 2 >= box.height + other.box.height
          expect(apart, `${key} / ${other.key}`).toBe(true)
        }
        const face = plan.rooms.find((r) => r.room.id === roomId)?.face
        if (!face) return
        for (const sx of [-0.499, 0, 0.499]) for (const sy of [-0.499, 0, 0.499]) {
          const p = view.toPlan({ x: center.x + sx * box.width, y: center.y + sy * box.height })
          expect(face.inner.some((piece) => containsPoint(piece.outline, p)), `${key} ${scale}`).toBe(true)
        }
      })
    }
    expect(count).toBeGreaterThan(50)
  })
})

describe('미니맵에서 이동할 곳', () => {
  const plan = buildPlan(homeScene, L)

  test('방 안을 누르면 그 자리다', () => {
    expect(standingPoint(plan, { x: 1300, y: 1550 })).toEqual({ x: 1300, y: 1550 })
    expect(roomAt(plan, { x: 1300, y: 1550 })).toBe('room-living')
  })

  test('벽을 누르면 누른 쪽의 바닥으로 옮긴다', () => {
    const above = standingPoint(plan, { x: 1000, y: 3080 })
    const below = standingPoint(plan, { x: 1000, y: 3120 })
    expect(above).toEqual({ x: 1000, y: 2750 })
    expect(below).toEqual({ x: 1000, y: 3450 })
    expect(roomAt(plan, below)).toBe('room-bedroom')
    const corner = standingPoint(plan, { x: 5, y: 5 })
    expect(roomAt(plan, corner)).toBe('room-living')
    expect(plan.walls.some((w) => w.pieces.some((p) => containsPoint(p, corner)))).toBe(false)
  })

  test('벽의 어디를 눌러도 벽 밖의 방 안으로 옮긴다', () => {
    const shapes: [number, number][][] = [
      [[0, 0], [5000, 0], [5000, 3000]],
      [[0, 0], [6000, 0], [6000, 900]],
      [[0, 0], [4000, 0], [4000, 3000], [2000, 3000], [2000, 1200], [0, 1200]],
      [[0, 0], [3000, 2500], [6000, 0], [6000, 4000], [0, 4000]],
    ]
    for (const corners of shapes) {
      let scene = blank()
      corners.forEach(([x, y], i) => {
        const [ex, ey] = corners[(i + 1) % corners.length]!
        scene = add(scene, 'walls', { id: `w${i}`, levelId: L, start: { x, y }, end: { x: ex, y: ey }, thickness: 200 })
      })
      const bare = buildPlan(scene, L)
      const { inner } = levelTopology(scene, L).faces[0]!
      const anchor = largestBox(inner[0]!, [], { width: 100, height: 100 })!.point
      scene = add(scene, 'rooms', {
        id: 'r', levelId: L, name: '방', type: 'other', anchor: { x: Math.round(anchor.x), y: Math.round(anchor.y) },
      })
      const room = buildPlan(scene, L)
      let pressed = 0
      for (let x = -250; x <= 6250; x += 17.3) for (let y = -250; y <= 4250; y += 17.3) {
        const inWall = (p: { x: number; y: number }) => bare.walls.some((w) => w.pieces.some((piece) => containsPoint(piece, p)))
        if (!inWall({ x, y })) continue
        pressed++
        const to = standingPoint(room, { x, y })
        if (inWall(to) || roomAt(room, to) !== 'r') throw new Error(`${corners.length}각형 ${x},${y} -> ${to.x},${to.y}`)
      }
      expect(pressed).toBeGreaterThan(1000)
    }
  })

  test('방이 없으면 누른 자리를 그대로 알린다', () => {
    const scene = add(blank(), 'walls', { id: 'w', levelId: L, start: { x: 0, y: 0 }, end: { x: 1000, y: 0 }, thickness: 100 })
    expect(standingPoint(buildPlan(scene, L), { x: 500, y: 0 })).toEqual({ x: 500, y: 0 })
  })
})
