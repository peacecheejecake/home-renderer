import {
  applyChanges, levelTopology, roomAt, roomRegions, signedArea, updateEntity, type Face, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { Color } from 'three'
import { describe, expect, it } from 'vitest'
import { DEFAULT_COLORS, WALL_CUT } from '../src/colors.ts'
import type { MeshData } from '../src/mesh.ts'
import { buildLevelModel, reuseItems, type LevelModel } from '../src/model.ts'
import { box, randomizer, sceneOf, withEntity, type Line } from './scenes.ts'

type Vec = [number, number, number]
interface Triangle { points: [Vec, Vec, Vec]; normal: Vec; color: Vec; center: Vec; area: number }

function triangles({ positions, normals, colors }: MeshData): Triangle[] {
  const vec = (list: number[], i: number) => list.slice(i * 3, i * 3 + 3) as Vec
  return Array.from({ length: positions.length / 9 }, (_, t) => {
    const points = [vec(positions, t * 3), vec(positions, t * 3 + 1), vec(positions, t * 3 + 2)] as [Vec, Vec, Vec]
    const [a, b, c] = points
    const u = b.map((v, i) => v - a[i]!) as Vec
    const w = c.map((v, i) => v - a[i]!) as Vec
    const cross: Vec = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
    const size = Math.hypot(...cross)
    const stored = vec(normals, t * 3)
    // 세 점의 순서로 구한 앞면과 조명에 쓰는 방향이 같아야 한다.
    if (size > 1e-9) cross.forEach((v, i) => expect(v / size).toBeCloseTo(stored[i]!, 3))
    return {
      points, normal: stored, color: vec(colors, t * 3), area: size / 2,
      center: [0, 1, 2].map((i) => (a[i]! + b[i]! + c[i]!) / 3) as Vec,
    }
  })
}
const meshOf = (model: LevelModel, key: string) => model.items.find((i) => i.key === key)!.opaque!
const linear = (hex: string) => new Color(hex).toArray()
const sameColor = (a: number[], hex: string) => linear(hex).every((v, i) => Math.abs(v - a[i]!) < 1e-6)
/** 닫힌 입체의 부피. 면이 빠지거나 방향이 뒤집히면 값이 달라진다. */
const volume = (mesh: MeshData) =>
  triangles(mesh).reduce((sum, { points: [a, b, c] }) => sum + (
    a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
  ) / 6, 0)

const room = (scene: Scene, id: string, x: number, y: number, wallColor?: string) =>
  withEntity(scene, 'rooms', { id, levelId: 'L', name: '', type: 'other', anchor: { x, y }, ...(wallColor ? { wallColor } : {}) })

describe('벽', () => {
  it('문과 창의 구멍을 뺀 부피를 가진 닫힌 입체다', () => {
    let scene = sceneOf([[0, 0, 4000, 0]])
    expect(volume(meshOf(buildLevelModel(scene, 'L'), 'walls:w0'))).toBeCloseTo(4 * 0.1 * 2.3, 6)
    scene = withEntity(scene, 'openings', {
      id: 'door', position: { wallId: 'w0', x: 1000, y: 0 }, kind: 'door', width: 800, height: 2100, sillHeight: 0,
    })
    scene = withEntity(scene, 'openings', {
      id: 'window', position: { wallId: 'w0', x: 3000, y: 0 }, kind: 'window', width: 1000, height: 1200, sillHeight: 900,
    })
    const mesh = meshOf(buildLevelModel(scene, 'L'), 'walls:w0')
    // 서로 맞닿은 면은 양쪽 모두 그리지 않으므로 부피는 그대로 맞는다.
    expect(volume(mesh)).toBeCloseTo(0.1 * (4 * 2.3 - 0.8 * 2.1 - 1 * 1.2), 6)
  })

  it('양쪽 면을 각각 마주 보는 방의 색으로 칠하고, 여러 방이 닿으면 구간마다 나눈다', () => {
    const red = '#cc0000'
    const blue = '#0000cc'
    let scene = sceneOf([...box, [1500, 0, 1500, 3000]])
    scene = room(room(scene, 'a', 700, 1500, red), 'b', 3000, 1500, blue)
    const model = buildLevelModel(scene, 'L')
    const facing = (key: string, axis: 0 | 2, sign: number) =>
      triangles(meshOf(model, key)).filter((t) => t.normal[axis] === sign)
    // 가운데 벽(아래로 향함)의 왼쪽 면은 +x를 본다.
    expect(facing('walls:w4', 0, 1).every((t) => sameColor(t.color, blue))).toBe(true)
    expect(facing('walls:w4', 0, -1).every((t) => sameColor(t.color, red))).toBe(true)
    // 위쪽 바깥벽의 안쪽 면
    const inner = facing('walls:w0', 2, 1).filter((t) => t.center[2] > 0.04)
    expect(inner.some((t) => sameColor(t.color, red)) && inner.some((t) => sameColor(t.color, blue))).toBe(true)
    for (const t of inner) expect(sameColor(t.color, t.center[0] < 1.5 ? red : blue)).toBe(true)
    for (const t of facing('walls:w0', 2, -1)) expect(sameColor(t.color, DEFAULT_COLORS.wall)).toBe(true)
  })

  it('예시 집에서 방을 마주 보는 모든 벽면이 그 방의 색이다', () => {
    let scene = homeScene
    Object.keys(scene.rooms).forEach((id, i) => {
      scene = applyChanges(scene, updateEntity(scene, 'rooms', id, { wallColor: `#${(i * 20 + 40).toString(16)}4080` }))
    })
    const regions = roomRegions(scene, 'level-1')
    let checked = 0
    for (const { key, opaque } of buildLevelModel(scene, 'level-1').items) {
      if (!key.startsWith('walls:')) continue
      for (const t of triangles(opaque!)) {
        if (t.normal[1] !== 0) continue
        const front = { x: (t.center[0] + t.normal[0] * 0.005) * 1000, y: (t.center[2] + t.normal[2] * 0.005) * 1000 }
        const id = roomAt(regions, front)
        if (id === null) continue
        expect(sameColor(t.color, scene.rooms[id]!.wallColor!), `${key} ${id}`).toBe(true)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(100)
  })

  it('낮은 벽을 바짝 붙여도 그 위로 보이는 벽과 천장이 방의 색이다', () => {
    const red = '#cc3030'
    const blue = '#3030cc'
    let scene = room(sceneOf([...box, [0, 100, 4000, 100]]), 'a', 2000, 1500, red)
    scene = applyChanges(scene, updateEntity(scene, 'walls', 'w4', { height: 850 }))
    scene = applyChanges(scene, updateEntity(scene, 'rooms', 'a', { ceilingColor: blue }))
    const model = buildLevelModel(scene, 'L')
    const inner = triangles(meshOf(model, 'walls:w0')).filter((t) => t.normal[2] === 1 && t.center[2] > 0.04)
    expect(inner.length).toBeGreaterThan(0)
    expect(inner.every((t) => sameColor(t.color, red))).toBe(true)
    const ceilings = model.items.filter((i) => i.key.startsWith('ceiling:'))
    expect(ceilings).toHaveLength(2)
    expect(ceilings.flatMap((i) => triangles(i.opaque!)).every((t) => sameColor(t.color, blue))).toBe(true)
    expect(new Set(model.items.map((i) => i.key)).size).toBe(model.items.length)
  })

  it('집 바깥에 낮은 턱을 붙여도 바깥벽이 방의 색이 되지 않는다', () => {
    let scene = room(sceneOf([...box, [0, -90, 4000, -90], [0, 0, 0, -90], [4000, 0, 4000, -90]]), 'a', 2000, 1500, '#cc3030')
    for (const id of ['w4', 'w5', 'w6']) scene = applyChanges(scene, updateEntity(scene, 'walls', id, { height: 600 }))
    const model = buildLevelModel(scene, 'L')
    const outer = triangles(meshOf(model, 'walls:w0')).filter((t) => t.normal[2] === -1 && t.center[2] < -0.04)
    expect(outer.length).toBeGreaterThan(0)
    expect(outer.every((t) => sameColor(t.color, DEFAULT_COLORS.wall))).toBe(true)
    const ledge = triangles(meshOf(model, 'walls:w4')).filter((t) => t.normal[1] === 1)
    expect(ledge.every((t) => sameColor(t.color, DEFAULT_COLORS.wall))).toBe(true)
    expect(model.items.filter((i) => i.key.startsWith('ceiling:')).map((i) => i.ref?.id)).toEqual([undefined, 'a'])
  })

  it('모서리 조각까지 세워 바깥 모서리가 파이지 않는다', () => {
    const model = buildLevelModel(sceneOf(box), 'L')
    const tops = model.items.filter((i) => i.key.startsWith('walls:'))
      .flatMap((i) => triangles(i.opaque!)).filter((t) => t.normal[1] === 1)
    const reach = (pick: (p: Vec) => number) => Math.max(...tops.flatMap((t) => t.points.map(pick)))
    expect(reach((p) => p[0] + p[2])).toBeCloseTo(4.05 + 3.05, 6)
    expect(reach((p) => -p[0] - p[2])).toBeCloseTo(0.1, 6)
    expect(tops.every((t) => sameColor(t.color, WALL_CUT))).toBe(true)
  })

  it('높이가 다른 벽이 만나는 모서리에서 높은 벽의 끝이 막혀 있다', () => {
    const scene = applyChanges(sceneOf(box), updateEntity(sceneOf(box), 'walls', 'w1', { height: 1000 }))
    const all = triangles(meshOf(buildLevelModel(scene, 'L'), 'walls:w0'))
    const ends = all.filter((t) => t.normal[0] > 0.5)
    // 낮은 벽 위로 드러난 1.3m만 그린다.
    expect(Math.min(...ends.flatMap((t) => t.points.map((p) => p[1])))).toBeCloseTo(1, 6)
    expect(Math.max(...ends.flatMap((t) => t.points.map((p) => p[1])))).toBeCloseTo(2.3, 6)
  })
})

describe('바닥과 천장', () => {
  const areaOf = (face: Face) => [face.outline, ...face.holes].reduce((s, l) => s + signedArea(l), 0) / 1e6
  const check = (scene: Scene, levelId: string) => {
    const { faces } = levelTopology(scene, levelId)
    const model = buildLevelModel(scene, levelId)
    const total = faces.reduce((s, f) => s + areaOf(f), 0)
    for (const [prefix, up] of [['floor:', 1], ['ceiling:', -1]] as const) {
      const parts = model.items.filter((i) => i.key.startsWith(prefix)).flatMap((i) => triangles(i.opaque!))
      expect(parts.every((t) => t.normal[1] === up)).toBe(true)
      expect(parts.reduce((s, t) => s + t.area, 0)).toBeCloseTo(total, 4)
    }
  }

  it('바닥은 위를, 천장은 아래를 보고 영역을 빈틈없이 덮는다', () => check(homeScene, 'level-1'))

  it('안에 떠 있거나 벽 하나로 이어진 구역이 있어도 넓이가 맞는다', () => {
    const island: Line[] = [[1000, 1000, 2000, 1000], [2000, 1000, 2000, 2000], [2000, 2000, 1000, 2000], [1000, 2000, 1000, 1000]]
    check(sceneOf([...box, ...island]), 'L')
    check(sceneOf([...box, ...island, [2000, 1500, 4000, 1500]]), 'L')
    check(sceneOf([...box, ...island, [0, 0, 1000, 1000]]), 'L')
  })

  it('무작위 배치에서도 넓이가 맞는다', () => {
    const random = randomizer(11)
    for (let round = 0; round < 80; round++) {
      const lines = Array.from({ length: 7 }, (): Line => {
        const [x, y] = [random(0, 8) * 500, random(0, 6) * 500]
        return random(0, 1) ? [x, y, (x + 500 * random(1, 7)) % 4001, y] : [x, y, x, (y + 500 * random(1, 5)) % 3001]
      }).filter(([a, b, c, d]) => a !== c || b !== d)
      check(sceneOf([...box, ...lines]), 'L')
    }
  })

  it('한 영역에 방이 둘이면 한 번만 깔고, 어느 쪽을 선택해도 강조할 수 있다', () => {
    const scene = room(room(sceneOf(box), 'a', 1000, 1000), 'b', 2000, 1000)
    const floors = buildLevelModel(scene, 'L').items.filter((i) => i.key.startsWith('floor:'))
    expect(floors).toHaveLength(1)
    expect([floors[0]!.ref?.id, ...floors[0]!.alsoRooms]).toEqual(['a', 'b'])
  })
})

describe('요소', () => {
  it('예시 집의 벽, 문·창, 설비가 빠짐없이 나온다', () => {
    const keys = new Set(buildLevelModel(homeScene, 'level-1').items.map((i) => i.key))
    for (const kind of ['walls', 'openings', 'fixtures'] as const) {
      for (const id of Object.keys(homeScene[kind])) expect(keys.has(`${kind}:${id}`), id).toBe(true)
    }
    for (const id of Object.keys(homeScene.rooms)) expect(keys.has(`floor:${id}`), id).toBe(true)
  })

  it('가구는 평면의 회전 방향대로 돌고, 빈 공간은 반투명하다', () => {
    const base = { levelId: 'L', name: '', position: { x: 1000, y: 2000, elevation: 300 }, size: { width: 1000, depth: 400, height: 700 } }
    let scene = withEntity(sceneOf([]), 'placements', {
      ...base, id: 'f', rotation: 90, item: { type: 'furniture', variantVersionId: 'v' },
    })
    scene = withEntity(scene, 'placements', { ...base, id: 'v', rotation: 0, item: { type: 'void' } })
    const model = buildLevelModel(scene, 'L')
    const all = triangles(meshOf(model, 'placements:f'))
    const range = (axis: number) => {
      const values = all.flatMap((t) => t.points.map((p) => p[axis]!))
      return [Math.min(...values), Math.max(...values)].map((v) => Math.round(v * 1000))
    }
    expect([range(0), range(1), range(2)]).toEqual([[800, 1200], [300, 1000], [1500, 2500]])
    // 회전 0에서 아래(+y)를 보던 앞면은 시계 방향으로 90도 돌면 왼쪽(-x)을 본다.
    const bodyColor = all.find((t) => t.normal[1] === 1)!.color
    const front = all.filter((t) => t.normal[1] === 0 && t.color.some((v, i) => Math.abs(v - bodyColor[i]!) > 1e-6))
    expect(front.length).toBeGreaterThan(0)
    expect(front.every((t) => t.normal[0] < -0.99)).toBe(true)
    const box = model.items.find((i) => i.key === 'placements:v')!
    expect([box.look, box.opaque, box.translucent !== null]).toEqual(['void', null, true])
  })

  it('없는 층과 벽 밖의 문, 빈 장면에서도 실패하지 않는다', () => {
    expect(buildLevelModel(homeScene, 'nowhere').items).toEqual([])
    const scene = withEntity(sceneOf([[0, 0, 1000, 0]]), 'openings', {
      id: 'o', position: { wallId: 'w0', x: 5000, y: 0 }, kind: 'door', width: 800, height: 2100, sillHeight: 0,
    })
    expect(buildLevelModel(scene, 'L').items.some((i) => i.key === 'openings:o')).toBe(false)
  })
})

describe('reuseItems', () => {
  it('바뀐 요소만 새 객체다', () => {
    const before = buildLevelModel(homeScene, 'level-1').items
    const scene = applyChanges(homeScene, updateEntity(homeScene, 'rooms', 'room-bath', { floorColor: '#123456' }))
    const after = reuseItems(before, buildLevelModel(scene, 'level-1').items)
    expect(after.filter((i, n) => i !== before[n]).map((i) => i.key)).toEqual(['floor:room-bath'])
  })
})
