import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SNAP, SceneError, TOLERANCE, addEntity, applyChanges, bodyOutline, bodySnapLines, boxVersion, carryStacked,
  dragAxis, emptyScene, facesAgainstWall, furnitureVersionId, lockDrag, moveWithStacked, placeAgainstWall, placeBeside,
  placeFurniture, snapBody, stackElevation, stackedOn, visibleWallFaces, wallOutline,
  type BodySnapOptions, type Change, type FurnitureVersion, type Part, type Point, type Scene, type SnapLine, type Skip,
} from '../src/index.ts'

const L = 'level-1'
const apply = (scene: Scene, changes: readonly Change[]) => applyChanges(scene, changes)
const at = (x: number, y: number, elevation = 0) => ({ x, y, elevation })
const options = (extra: Partial<BodySnapOptions> = {}): BodySnapOptions =>
  ({ snap: { ...DEFAULT_SNAP, grid: false }, reach: 100, ...extra })
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}

interface WallInput { id: string; start: Point; end: Point; thickness?: number }
function sceneWith(walls: WallInput[], rooms: Point[] = []): Scene {
  let scene = emptyScene()
  scene = apply(scene, addEntity(scene, 'levels', { id: L, name: '1층', elevation: 0, ceilingHeight: 2400 }))
  for (const w of walls) scene = apply(scene, addEntity(scene, 'walls', { levelId: L, thickness: 100, ...w }))
  rooms.forEach((anchor, i) => { scene = apply(scene, addEntity(scene, 'rooms', { id: `room-${i}`, levelId: L, name: `방 ${i}`, type: 'other', anchor })) })
  return scene
}
/** 4000×3000 방. 벽 중심선 기준이고 두께는 100(왼쪽 벽만 따로 정할 수 있다). */
const box = (leftThickness = 100) => sceneWith([
  { id: 'top', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
  { id: 'right', start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 } },
  { id: 'bottom', start: { x: 4000, y: 3000 }, end: { x: 0, y: 3000 } },
  { id: 'left', start: { x: 0, y: 3000 }, end: { x: 0, y: 0 }, thickness: leftThickness },
], [{ x: 2000, y: 1500 }])

const body = (x: number, y: number, width = 800, depth = 400, rotation = 0, elevation = 0) =>
  ({ position: at(x, y, elevation), rotation, size: { width, depth } })

/** 물체의 선 중 대상 선과 나란하고 그 위에 놓인 것이 있는지 */
function meets(snapped: { position: Point; rotation: number; size: { width: number; depth: number } }, target: SnapLine) {
  const lines = bodySnapLines({ position: at(snapped.position.x, snapped.position.y), rotation: snapped.rotation, size: { ...snapped.size, height: 1 } })
  const length = Math.hypot(target.end.x - target.start.x, target.end.y - target.start.y)
  const d = { x: (target.end.x - target.start.x) / length, y: (target.end.y - target.start.y) / length }
  return lines.some((line) => {
    const e = { x: line.end.x - line.start.x, y: line.end.y - line.start.y }
    if (Math.abs(d.x * e.y - d.y * e.x) / Math.hypot(e.x, e.y) > 1e-3) return false
    const gap = (line.start.x - target.start.x) * -d.y + (line.start.y - target.start.y) * d.x
    return Math.abs(gap) <= TOLERANCE
  })
}

describe('물체 맞춤', () => {
  it('벽면에 닿게 맞추고 맞은 벽면을 돌려준다', () => {
    const scene = box()
    // 위 벽의 안쪽 면은 y=50이다. 뒷면이 y=80에 있다.
    const result = snapBody(scene, L, body(1000, 280), options({ wallCenters: false }))
    expect(result.position).toEqual(at(1000, 250))
    expect(result.targets).toHaveLength(1)
    expect(result.targets[0]).toMatchObject({ role: 'edge', extend: 0 })
    expect(result.guides).toHaveLength(1)
  })

  it('벽면의 가운데는 방 안에서 보이는 구간 기준이다', () => {
    // 왼쪽 벽이 두꺼우면 위 벽의 보이는 면은 150~3950이고 가운데는 2050이다.
    const thick = box(300)
    const face = visibleWallFaces(thick, L).find((f) => f.faces.some((x) => x.wallId === 'top') && f.roomId === 'room-0')!
    expect(face.start.x).toBeCloseTo(150)
    expect(face.end.x).toBeCloseTo(3950)
    const result = snapBody(thick, L, body(2080, 1500), options())
    expect(result.position.x).toBe(2050)
    expect(result.targets.some((t) => t.role === 'center' && t.start.x === 2050)).toBe(true)
    // 얇은 벽이면 2000이다.
    expect(snapBody(box(), L, body(2030, 1500), options()).position.x).toBe(2000)
  })

  it('나뉜 벽의 면은 하나로 보고 그 가운데에 맞춘다', () => {
    const scene = sceneWith([
      { id: 'a', start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } },
      { id: 'b', start: { x: 4000, y: 0 }, end: { x: 1000, y: 0 } },
      { id: 'right', start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 } },
      { id: 'bottom', start: { x: 4000, y: 3000 }, end: { x: 0, y: 3000 } },
      { id: 'left', start: { x: 0, y: 3000 }, end: { x: 0, y: 0 } },
    ], [{ x: 2000, y: 1500 }])
    const face = visibleWallFaces(scene, L).find((f) => f.faces.some((x) => x.wallId === 'a') && f.roomId === 'room-0')!
    expect(face.faces.map((f) => f.wallId).sort()).toEqual(['a', 'b'])
    expect(Math.min(face.start.x, face.end.x)).toBeCloseTo(50)
    expect(Math.max(face.start.x, face.end.x)).toBeCloseTo(3950)
    expect(snapBody(scene, L, body(2040, 1500), options()).position.x).toBe(2000)
  })

  it('벽면에 붙이는 것이 벽 가운데와 멀리 나란한 선보다 먼저이고, 가운데 맞춤이 붙이기를 막지 않는다', () => {
    const scene = box()
    // 뒷면이 벽면에서 60, 가운데 선에서 30 떨어져 있다.
    const result = snapBody(scene, L, body(2030, 310), options())
    expect(result.position).toEqual(at(2000, 250))
    expect(result.targets[0]).toMatchObject({ extend: 0 })
    expect(result.targets[1]).toMatchObject({ role: 'center' })
  })

  it('두 번째 방향도 닿는 벽면이 더 가까운 나란한 선보다 먼저다', () => {
    let scene = box()
    scene = apply(scene, addEntity(scene, 'fixtures', { id: 'f', levelId: L, kind: 'other', name: '', position: at(3510, 2500), rotation: 0, size: { width: 300, depth: 300, height: 800 } }))
    // 위 벽면까지 30, 오른쪽 벽면까지 60, 설비의 중심선까지 20
    const result = snapBody(scene, L, body(3490, 280), options({ wallCenters: false }))
    expect(result.position).toEqual(at(3550, 250))
    expect(result.targets.map((t) => t.extend)).toEqual([0, 0])
  })

  it('문·창, 설비, 가구, 빈 공간의 끝선과 중심선에 맞는다', () => {
    let scene = box()
    scene = apply(scene, addEntity(scene, 'openings', { id: 'door', kind: 'door', width: 900, height: 2100, sillHeight: 0, position: { wallId: 'top', x: 1000, y: 0 } }))
    // 문의 왼쪽 끝선 x=550에 가구의 왼쪽 끝선(중심 950, 너비 800)을 맞춘다.
    const door = snapBody(scene, L, body(960, 1500), options({ wallCenters: false }))
    expect(door.position.x).toBe(950)
    scene = apply(scene, addEntity(scene, 'fixtures', { id: 'sink', levelId: L, kind: 'kitchen-counter', name: '싱크대', position: at(3000, 2600), rotation: 0, size: { width: 1200, depth: 600, height: 850 } }))
    // 설비의 중심선 x=3000
    expect(snapBody(scene, L, body(3040, 1200), options({ wallCenters: false })).position.x).toBe(3000)
    scene = apply(scene, placeFurniture(scene, boxVersion({ width: 600, depth: 600, height: 700 }), { id: 'chair', levelId: L, position: at(1500, 1500), rotation: 0 }))
    scene = apply(scene, addEntity(scene, 'placements', { id: 'void', levelId: L, name: '', position: at(500, 2200), rotation: 0, size: { width: 400, depth: 400, height: 1 }, item: { type: 'void' } }))
    // 가구의 오른쪽 끝선 x=1800에 왼쪽 끝선을 맞춘다.
    expect(snapBody(scene, L, body(2230, 900), options({ wallCenters: false, ignore: [] })).position.x).toBe(2200)
    // 빈 공간의 아래 끝선 y=2400에 위 끝선을 맞춘다.
    expect(snapBody(scene, L, body(800, 2630, 200, 400), options({ wallCenters: false })).position.y).toBe(2600)
  })

  it('맞춤을 끄면 움직인 만큼만 가고 높이는 어떤 경우에도 그대로다', () => {
    const scene = box()
    const off = { ...DEFAULT_SNAP, enabled: false }
    expect(snapBody(scene, L, body(1000, 281, 800, 400, 0, 750), { snap: off, reach: 100 }).position).toEqual(at(1000, 281, 750))
    const next = random(3)
    for (let i = 0; i < 200; i++) {
      const elevation = Math.floor(next() * 2000)
      const rotation = Math.floor(next() * 360)
      const lock = [null, 'x', 'y'][i % 3] as 'x' | 'y' | null
      const result = snapBody(scene, L, body(next() * 4000, next() * 3000, 500, 400, rotation, elevation), options({ lock }))
      expect(result.position.elevation).toBe(elevation)
    }
  })

  it('끄는 축은 많이 움직인 쪽이고 다른 축은 시작점 그대로다', () => {
    expect(dragAxis({ x: 0, y: 0 }, { x: 30, y: -10 })).toBe('x')
    expect(dragAxis({ x: 0, y: 0 }, { x: 3, y: -10 })).toBe('y')
    expect(lockDrag({ x: 10, y: 20 }, { x: 500, y: 37 }, 'x')).toEqual({ x: 500, y: 20 })
    expect(lockDrag({ x: 10, y: 20 }, { x: 500, y: 37 }, 'y')).toEqual({ x: 10, y: 37 })
    expect(lockDrag({ x: 10, y: 20 }, { x: 500, y: 37 }, null)).toEqual({ x: 500, y: 37 })
  })
})

describe('방향 고정', () => {
  it('가로로 고정하면 세로는 1mm도 바뀌지 않고, 가로와 나란한 선은 닿을 수 없어 무시한다', () => {
    const scene = box()
    // 위 벽면이 30 거리에 있지만 세로로는 움직이지 않는다. 오른쪽 벽면(3950)에 오른쪽 끝선이 닿는다.
    const result = snapBody(scene, L, body(3530, 281.4), options({ lock: 'x', wallCenters: false }))
    expect(result.position.y).toBe(281.4)
    expect(result.position.x).toBe(3550)
    const locked = snapBody(scene, L, body(1000, 281), options({ lock: 'x', wallCenters: false }))
    expect(locked.position).toEqual(at(1000, 281))
    expect(locked.targets).toEqual([])
  })

  it('37도로 놓인 가구도 고정한 방향으로만 움직여 기울어진 벽면에 정확히 닿는다', () => {
    const angle = 37
    const u = { x: Math.cos((angle * Math.PI) / 180), y: Math.sin((angle * Math.PI) / 180) }
    const scene = sceneWith([{ id: 'w', start: { x: 0, y: 0 }, end: { x: Math.round(u.x * 5000), y: Math.round(u.y * 5000) }, thickness: 150 }])
    const wall = scene.walls.w!
    for (const lock of ['x', 'y'] as const) {
      // 벽의 오른쪽(아래) 면 근처에 벽과 같은 각도로 놓는다. 뒷면이 벽 쪽이다.
      const normal = { x: -u.y, y: u.x }
      const from = { x: 2500 * u.x + normal.x * (75 + 200 + 40), y: 2500 * u.y + normal.y * (75 + 200 + 40) }
      const start = { x: Math.round(from.x), y: Math.round(from.y) }
      const result = snapBody(scene, L, { position: at(start.x, start.y), rotation: angle, size: { width: 800, depth: 400 } }, options({ lock, wallCenters: false, reach: 200 }))
      const other = lock === 'x' ? 'y' : 'x'
      expect(result.position[other]).toBe(start[other])
      expect(result.position[lock]).not.toBe(start[lock])
      expect(result.targets).toHaveLength(1)
      expect(result.targets[0]!.extend).toBe(0)
      const [, , c, d] = wallOutline(wall) as [Point, Point, Point, Point]
      const [a, b] = bodyOutline({ position: result.position, rotation: angle, size: { width: 800, depth: 400, height: 1 } }) as [Point, Point]
      const offset = (p: Point) => Math.abs(((p.x - d.x) * (c.y - d.y) - (p.y - d.y) * (c.x - d.x)) / Math.hypot(c.x - d.x, c.y - d.y))
      expect(offset(a)).toBeLessThanOrEqual(TOLERANCE)
      expect(offset(b)).toBeLessThanOrEqual(TOLERANCE)
    }
  })

  it('고정해서 끌 때도 벽면에 닿는 것이 더 가까운 나란한 선보다 먼저다', () => {
    let scene = box()
    // 중심선이 x=3510인 설비. 가구의 중심선(3490)과 20, 오른쪽 끝선(3890)과 벽면(3950)은 60 떨어져 있다.
    scene = apply(scene, addEntity(scene, 'fixtures', { id: 'f', levelId: L, kind: 'other', name: '', position: at(3510, 2500), rotation: 0, size: { width: 300, depth: 300, height: 800 } }))
    const result = snapBody(scene, L, body(3490, 1500), options({ lock: 'x', wallCenters: false }))
    expect(result.position).toEqual(at(3550, 1500))
    expect(result.targets[0]).toMatchObject({ extend: 0 })
  })

  it('붙은 벽면에서 떨어지는 축으로 고정하면 움직이지 않고, 나란한 축으로는 움직인다', () => {
    const scene = box()
    const fixed = { x: 0, y: -1 }
    expect(snapBody(scene, L, body(1000, 290), options({ lock: 'y', fixed, wallCenters: false })).position).toEqual(at(1000, 290))
    expect(snapBody(scene, L, body(3530, 250), options({ lock: 'x', fixed, wallCenters: false })).position).toEqual(at(3550, 250))
  })

  it('고정한 축으로 옮긴 자리가 기울어진 벽면의 끝을 벗어나면 맞추지 않는다', () => {
    const scene = sceneWith([{ id: 'w', start: { x: 0, y: 0 }, end: { x: 2000, y: 2000 }, thickness: 100 }])
    // 벽 끝 너머의 가구. 가로로 288 옮기면 벽면과 나란히 닿는 거리가 되지만, 그 자리는 벽 끝에서 500 넘게 벗어난다.
    const result = snapBody(scene, L, body(2000, 2500, 400, 200, 45), { snap: { ...DEFAULT_SNAP, grid: false, axis: false }, reach: 300, lock: 'x', wallCenters: false })
    expect(result.position).toEqual(at(2000, 2500))
    expect(result.targets).toEqual([])
  })

  it('맞는 것이 없으면 고정한 축만 격자에 맞춘다', () => {
    const scene = box()
    const result = snapBody(scene, L, body(1013, 1517.3), { snap: DEFAULT_SNAP, reach: 30, lock: 'x', wallCenters: false })
    expect(result.position).toEqual(at(1000, 1517.3))
  })
})

describe('무작위 배치', () => {
  it('맞춘 자리에서 돌려준 대상 선마다 물체의 선이 TOLERANCE 안에 놓인다', () => {
    let scene = sceneWith([
      { id: 'a', start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } },
      { id: 'b', start: { x: 5000, y: 0 }, end: { x: 6000, y: 4000 }, thickness: 200 },
      { id: 'c', start: { x: 6000, y: 4000 }, end: { x: 0, y: 4000 }, thickness: 150 },
      { id: 'd', start: { x: 0, y: 4000 }, end: { x: 0, y: 0 } },
    ], [{ x: 2500, y: 2000 }])
    const next = random(11)
    for (let i = 0; i < 6; i++) {
      scene = apply(scene, addEntity(scene, 'fixtures', {
        id: `f${i}`, levelId: L, kind: 'other', name: '', position: at(Math.round(500 + next() * 4500), Math.round(500 + next() * 3000)),
        rotation: [0, 90, 37, 14][i % 4]!, size: { width: 600, depth: 500, height: 800 },
      }))
    }
    let met = 0
    for (let i = 0; i < 500; i++) {
      const rotation = [0, 90, 37, 14, Math.floor(next() * 360)][i % 5]!
      const lock = [null, null, 'x', 'y'][i % 4] as 'x' | 'y' | null
      const start = body(next() * 6000, next() * 4000, 300 + Math.floor(next() * 1500), 300 + Math.floor(next() * 600), rotation, 10)
      const result = snapBody(scene, L, start, options({ lock, reach: 150 }))
      for (const target of result.targets) {
        expect(meets({ position: result.position, rotation, size: start.size }, target)).toBe(true)
        met++
      }
      if (lock) expect(result.position[lock === 'x' ? 'y' : 'x']).toBe(start.position[lock === 'x' ? 'y' : 'x'])
      expect(Number.isInteger(result.position[lock ?? 'x'])).toBe(true)
    }
    expect(met).toBeGreaterThan(100)
  })
})

describe('상대 위치: 벽에 붙이기', () => {
  const size = { width: 1000, depth: 500 }

  it('정렬과 띄울 거리에 따라 벽면에 뒷면을 붙인다', () => {
    const scene = box()
    expect(placeAgainstWall(scene, { wallId: 'top', size })).toEqual({ position: { x: 2000, y: 300 }, rotation: 0, notes: [] })
    expect(placeAgainstWall(scene, { wallId: 'top', size, align: 'start', inset: 100 }).position).toEqual({ x: 650, y: 300 })
    expect(placeAgainstWall(scene, { wallId: 'top', size, align: 'end', gap: 20 }).position).toEqual({ x: 3450, y: 320 })
    // 오른쪽 벽: 앞면이 왼쪽(-x)을 본다.
    const right = placeAgainstWall(scene, { wallId: 'right', size, align: 'start' })
    expect(right.position).toEqual({ x: 3700, y: 550 })
    expect(right.rotation).toBe(90)
    const placed = { levelId: L, position: at(right.position.x, right.position.y), rotation: right.rotation, size: { ...size, height: 1 } }
    // 뒷면은 오른쪽 벽, 옆면 하나는 위 벽에 붙는다.
    const touching = facesAgainstWall(scene, placed)
    expect(touching.back).toBe(true)
    expect(touching.front).toBe(false)
    expect(Number(touching.left) + Number(touching.right)).toBe(1)
  })

  it('두께가 다른 벽이 만나는 모서리에서는 보이는 안쪽 면 끝에 맞춘다', () => {
    const scene = box(300)
    expect(placeAgainstWall(scene, { wallId: 'top', size, align: 'start' }).position).toEqual({ x: 650, y: 300 })
  })

  it('기울어진 벽에 붙이면 벽만큼 돌리고 뒷면이 벽면에 닿는다', () => {
    const scene = sceneWith([{ id: 'w', start: { x: 0, y: 0 }, end: { x: 4000, y: 3014 }, thickness: 150 }])
    const result = placeAgainstWall(scene, { wallId: 'w', side: 'right', size, align: 'center' })
    const placed = { levelId: L, position: at(result.position.x, result.position.y), rotation: result.rotation, size: { ...size, height: 1 } }
    expect(result.rotation).toBeCloseTo(36.996, 2)
    expect(facesAgainstWall(scene, placed).back).toBe(true)
    expect(result.notes).toEqual([])
    const other = placeAgainstWall(scene, { wallId: 'w', side: 'left', size })
    expect(facesAgainstWall(scene, { ...placed, position: at(other.position.x, other.position.y), rotation: other.rotation }).back).toBe(true)
  })

  it('벽보다 넓은 가구는 정렬한 대로 놓고 알린다', () => {
    const scene = box()
    const wide = placeAgainstWall(scene, { wallId: 'right', size: { width: 3500, depth: 500 }, align: 'start' })
    expect(wide.position).toEqual({ x: 3700, y: 1800 })
    expect(wide.notes.map((n) => n.code)).toEqual(['TOO_WIDE', 'HITS_WALL'])
  })

  it('띄울 자리가 모자라면 벽면 끝에 맞추고 알린다. 방이 얕으면 벽과 겹친다고 알린다', () => {
    const scene = box()
    const result = placeAgainstWall(scene, { wallId: 'right', size: { width: 2500, depth: 500 }, align: 'start', inset: 600 })
    expect(result.position).toEqual({ x: 3700, y: 1700 })
    expect(result.notes.map((n) => n.code)).toEqual(['NO_ROOM'])
    const deep = placeAgainstWall(scene, { wallId: 'top', size: { width: 1000, depth: 3000 } })
    expect(deep.notes.map((n) => n.code)).toEqual(['HITS_WALL'])
  })

  it('방과 가까운 점으로 면을 고르고, 없는 벽이나 잘못된 값은 오류다', () => {
    const scene = box()
    const outside = placeAgainstWall(scene, { wallId: 'top', size, near: { x: 2000, y: -500 } })
    expect(outside.position).toEqual({ x: 2000, y: -300 })
    expect(placeAgainstWall(scene, { wallId: 'top', size, roomId: 'room-0' }).position).toEqual({ x: 2000, y: 300 })
    expect(() => placeAgainstWall(scene, { wallId: 'nope', size })).toThrow(SceneError)
    expect(() => placeAgainstWall(scene, { wallId: 'top', size, roomId: 'other' })).toThrow(SceneError)
    expect(() => placeAgainstWall(scene, { wallId: 'top', size, gap: -1 })).toThrow(SceneError)
    expect(() => placeAgainstWall(scene, { wallId: 'top', size: { width: 0, depth: 1 } })).toThrow(SceneError)
  })
})

describe('상대 위치: 다른 가구 옆', () => {
  it('면과 정렬, 띄울 거리에 따라 같은 방향으로 놓는다', () => {
    let scene = box()
    scene = apply(scene, placeFurniture(scene, boxVersion({ width: 1000, depth: 600, height: 700 }), { id: 'desk', levelId: L, position: at(1000, 350), rotation: 0 }))
    const size = { width: 400, depth: 400 }
    expect(placeBeside(scene, { targetId: 'desk', side: 'right', size })).toEqual({ position: { x: 1700, y: 250 }, rotation: 0, notes: [] })
    expect(placeBeside(scene, { targetId: 'desk', side: 'left', size, align: 'end', gap: 50 }).position).toEqual({ x: 250, y: 450 })
    expect(placeBeside(scene, { targetId: 'desk', side: 'front', size, align: 'center' }).position).toEqual({ x: 1000, y: 850 })
    // 앞면 쪽은 왼쪽이 start
    expect(placeBeside(scene, { targetId: 'desk', side: 'front', size }).position).toEqual({ x: 700, y: 850 })
    // 뒤는 벽이다.
    expect(placeBeside(scene, { targetId: 'desk', side: 'back', size }).notes.map((n) => n.code)).toEqual(['HITS_WALL'])
    expect(() => placeBeside(scene, { targetId: 'none', side: 'left', size })).toThrow(SceneError)
  })

  it('돌아간 가구 옆에도 같은 각도로 붙는다', () => {
    let scene = box()
    scene = apply(scene, placeFurniture(scene, boxVersion({ width: 1000, depth: 600, height: 700 }), { id: 'desk', levelId: L, position: at(2000, 1500), rotation: 90 }))
    // 90도면 가구의 오른쪽은 +y다.
    const result = placeBeside(scene, { targetId: 'desk', side: 'right', size: { width: 400, depth: 600 } })
    expect(result).toEqual({ position: { x: 2000, y: 2200 }, rotation: 90, notes: [] })
  })
})

/** 상판(위 25mm)과 네 다리로 된 책상 */
const deskParts: Part[] = [
  { type: 'box', name: '상판', x: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }], y: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }], z: [{ ratio: 1, mm: -25 }, { ratio: 1, mm: 0 }] },
  { type: 'box', name: '선반', x: [{ ratio: 0, mm: 50 }, { ratio: 0.5, mm: 0 }], y: [{ ratio: 0, mm: 50 }, { ratio: 1, mm: -50 }], z: [{ ratio: 0, mm: 300 }, { ratio: 0, mm: 320 }] },
]
const desk = (): FurnitureVersion => {
  const content = {
    furnitureId: 'desk', name: '책상', category: 'desk' as const, options: [], size: { width: 1200, depth: 600, height: 720 },
    estimated: { width: false, depth: false, height: false }, parts: deskParts, mount: 'floor' as const, rug: false,
  }
  return { id: furnitureVersionId(content), ...content }
}

describe('올리기', () => {
  function withDesk() {
    let scene = box()
    scene = apply(scene, placeFurniture(scene, desk(), { id: 'desk', levelId: L, position: at(2000, 1000), rotation: 0 }))
    return scene
  }
  const put = (scene: Scene, id: string, x: number, y: number, elevation: number, width = 200, depth = 200, height = 300) =>
    apply(scene, placeFurniture(scene, boxVersion({ width, depth, height }), { id, levelId: L, position: at(x, y, elevation), rotation: 0 }))

  it('아래 가구의 윗면 높이를 구한다. 겹치지 않으면 null이다', () => {
    const scene = withDesk()
    expect(stackElevation(scene, 'desk', body(2000, 1000, 200, 200))).toBe(720)
    // 맞닿기만 한 자리
    expect(stackElevation(scene, 'desk', body(2700, 1000, 200, 200))).toBeNull()
    expect(() => stackElevation(scene, 'none', body(0, 0))).toThrow(SceneError)
  })

  it('얹힌 것만 찾고, 옆에 나란히 있거나 떠 있는 벽걸이 장은 빼며, 선반 위에 놓인 것도 찾는다', () => {
    let scene = withDesk()
    scene = put(scene, 'lamp', 2300, 1000, 720)
    // 책상 오른쪽에 맞닿아 같은 높이에 걸린 벽걸이 장
    scene = put(scene, 'cabinet', 2700, 1000, 720)
    // 책상 위로 떠 있는 장
    scene = put(scene, 'shelf', 2000, 1000, 1500)
    // 아래 선반(320) 위의 상자
    scene = put(scene, 'box', 1600, 1000, 320, 200, 200, 100)
    expect(stackedOn(scene, 'desk').sort()).toEqual(['box', 'lamp'])
  })

  it('겹겹이 얹혀도 끝나고, 아래 것을 옮기면 위의 것이 함께 돈다', () => {
    let scene = withDesk()
    let elevation = 720
    for (let i = 0; i < 40; i++) {
      scene = put(scene, `s${i}`, 2000, 1000, elevation, 200, 200, 10)
      elevation += 10
    }
    scene = put(scene, 'lamp', 2400, 1000, 720)
    const stacked = stackedOn(scene, 'desk')
    expect(stacked).toHaveLength(41)
    expect(stacked.indexOf('s0')).toBeLessThan(stacked.indexOf('s1'))

    const carried = carryStacked(scene, 'desk', { position: at(1000, 1500, 100), rotation: 90 })
    const lamp = carried.find((c) => c.id === 'lamp')!
    // 책상 중심에서 오른쪽 400이던 램프는 90도 돌면 아래 400이다.
    expect(lamp).toEqual({ id: 'lamp', position: at(1000, 1900, 820), rotation: 90 })
    expect(carried.find((c) => c.id === 's39')!.position).toEqual(at(1000, 1500, 720 + 390 + 100))

    const moved = apply(scene, moveWithStacked(scene, 'desk', { position: at(1000, 1500, 100), rotation: 90 }))
    expect(moved.placements.desk!.position).toEqual(at(1000, 1500, 100))
    expect(moved.placements.lamp!.position).toEqual(at(1000, 1900, 820))
    expect(stackedOn(moved, 'desk')).toHaveLength(41)
    expect(moveWithStacked(scene, 'desk', {})).toEqual([])
  })

  it('에이전트가 옮길 때 사용자가 정한 아래 가구는 그대로 두고 아무것도 바꾸지 않는다', () => {
    let scene = withDesk()
    scene = put(scene, 'lamp', 2300, 1000, 720)
    const skipped: Skip[] = []
    const changes = moveWithStacked(scene, 'desk', { position: at(1000, 1000, 0) }, { source: 'ai', onSkip: (s) => skipped.push(s) })
    expect(changes).toEqual([])
    expect(skipped).toHaveLength(1)
  })
})
