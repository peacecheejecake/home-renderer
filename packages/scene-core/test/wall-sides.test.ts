import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  addEntity, applyChanges, containsPoint, distance, emptyScene, levelTopology, removeEntity, roomAt,
  roomRegions, roomsInView, updateEntity, wallOutline, wallSides, type Point, type Scene, type WallStretch,
} from '../src/index.ts'

type Line = [x1: number, y1: number, x2: number, y2: number]

/** 벽 w0, w1…, 경계선 d0, d1…, 방 r0, r1…이 있는 장면 */
function build(walls: Line[], anchors: [number, number][], dividers: Line[] = [], thickness = 100): Scene {
  let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', {
    id: 'L', name: '', elevation: 0, ceilingHeight: 2300,
  }))
  const ends = ([x1, y1, x2, y2]: Line) => ({ levelId: 'L', start: { x: x1, y: y1 }, end: { x: x2, y: y2 } })
  walls.forEach((line, i) => {
    scene = applyChanges(scene, addEntity(scene, 'walls', { id: `w${i}`, ...ends(line), thickness }))
  })
  dividers.forEach((line, i) => {
    scene = applyChanges(scene, addEntity(scene, 'dividers', { id: `d${i}`, ...ends(line) }))
  })
  anchors.forEach(([x, y], i) => {
    scene = applyChanges(scene, addEntity(scene, 'rooms', {
      id: `r${i}`, levelId: 'L', name: '', type: 'other', anchor: { x, y },
    }))
  })
  return scene
}
const brief = (stretches: WallStretch[]) =>
  stretches.map((s) => [Math.round(s.offset), Math.round(s.offset + s.width), s.roomId])

const box: Line[] = [[0, 0, 4000, 0], [4000, 0, 4000, 3000], [4000, 3000, 0, 3000], [0, 3000, 0, 0]]

describe('벽의 양쪽 면이 마주 보는 방', () => {
  it('바깥벽은 안쪽 면만 방에 닿는다. 왼쪽과 오른쪽은 start에서 end를 볼 때의 방향이다', () => {
    const sides = wallSides(build(box, [[2000, 1500]]), 'L')
    for (let i = 0; i < 4; i++) {
      const { left, right } = sides.get(`w${i}`)!
      const length = i % 2 ? 3000 : 4000
      expect(brief(right)).toEqual([[0, length, 'r0']])
      expect(brief(left)).toEqual([[0, length, null]])
    }
  })

  it('한쪽에 여러 방이 닿으면 맞닿은 벽의 중심선에서 나뉜다', () => {
    const scene = build([...box, [1500, 0, 1500, 3000]], [[700, 1500], [3000, 1500]])
    const sides = wallSides(scene, 'L')
    expect(brief(sides.get('w0')!.right)).toEqual([[0, 1500, 'r0'], [1500, 4000, 'r1']])
    expect(brief(sides.get('w2')!.right)).toEqual([[0, 2500, 'r1'], [2500, 4000, 'r0']])
    expect(brief(sides.get('w4')!.right)).toEqual([[0, 3000, 'r0']])
    expect(brief(sides.get('w4')!.left)).toEqual([[0, 3000, 'r1']])
  })

  it('경계선이 닿는 곳에서도 나뉜다', () => {
    const sides = wallSides(build(box, [[700, 1500], [3000, 1500]], [[2620, 0, 2620, 3000]]), 'L')
    expect(brief(sides.get('w0')!.right)).toEqual([[0, 2620, 'r0'], [2620, 4000, 'r1']])
  })

  it('방을 지정하지 않은 영역은 null이다', () => {
    const sides = wallSides(build([...box, [1500, 0, 1500, 3000]], [[700, 1500]]), 'L')
    expect(brief(sides.get('w0')!.right)).toEqual([[0, 1500, 'r0'], [1500, 4000, null]])
  })

  it('방 안에 홀로 선 벽과 한쪽만 이어진 벽은 양쪽이 같은 방이다', () => {
    const scene = build([...box, [1000, 1000, 2000, 1000], [3000, 0, 3000, 1200]], [[500, 2000]])
    const sides = wallSides(scene, 'L')
    for (const [id, length] of [['w4', 1000], ['w5', 1200]] as const) {
      expect(brief(sides.get(id)!.left)).toEqual([[0, length, 'r0']])
      expect(brief(sides.get(id)!.right)).toEqual([[0, length, 'r0']])
    }
    expect(brief(sides.get('w0')!.right)).toEqual([[0, 4000, 'r0']])
  })

  it('비스듬히 만나는 벽에서, 상대 벽에 가려진 끝부분 때문에 닿지 않는 방이 나오지 않는다', () => {
    // 왼쪽 위 모서리에서 대각선으로 나눈 두 방
    const sides = wallSides(build([...box, [0, 0, 4000, 3000]], [[3000, 1000], [1000, 2000]]), 'L')
    expect(brief(sides.get('w4')!.left)).toEqual([[0, 5000, 'r0']])
    expect(brief(sides.get('w4')!.right)).toEqual([[0, 5000, 'r1']])
    expect(brief(sides.get('w0')!.right)).toEqual([[0, 4000, 'r0']])
    expect(brief(sides.get('w3')!.right)).toEqual([[0, 3000, 'r1']])
  })

  describe('낮은 벽을 바짝 붙였을 때', () => {
    const lower = (scene: Scene, ids: string[]) => ids.reduce(
      (s, id) => applyChanges(s, updateEntity(s, 'walls', id, { height: 900 })), scene)

    it('방의 폭을 다 지나도 뒤의 벽은 낮은 벽 너머의 방을 본다', () => {
      for (const gap of [30, 75, 100]) {
        const sides = wallSides(lower(build([...box, [0, gap, 4000, gap]], [[2000, 1500]]), ['w4']), 'L')
        expect(brief(sides.get('w0')!.right), `간격 ${gap}`).toEqual([[0, 4000, 'r0']])
        expect(brief(sides.get('w1')!.right)).toEqual([[0, 3000, 'r0']])
        expect(brief(sides.get('w0')!.left)).toEqual([[0, 4000, null]])
      }
    })

    it('낮은 벽의 뒷면은 윗면과 함께 보이므로 낮은 벽이 있는 방을 따른다', () => {
      for (const gap of [75, 100]) {
        const sides = wallSides(lower(build([...box, [0, gap, 4000, gap]], [[2000, 1500]]), ['w4']), 'L')
        expect(brief(sides.get('w4')!.left), `간격 ${gap}`).toEqual([[0, 4000, 'r0']])
      }
    })

    it('두 벽 너머로 이어지는 옆벽도 모서리까지 그 방의 면이다', () => {
      const scene = build([...box, [0, 1500, 4000, 1500], [0, 1410, 4000, 1410]], [[2000, 700]])
      const sides = wallSides(lower(scene, ['w5']), 'L')
      expect(brief(sides.get('w1')!.right)).toEqual([[0, 1500, 'r0'], [1500, 3000, null]])
      expect(brief(sides.get('w3')!.right)).toEqual([[0, 1500, null], [1500, 3000, 'r0']])
    })

    it('두 겹이어도 그 너머의 방을 보고, 사이가 비어 있으면 별개의 영역이다', () => {
      const two = build([...box, [0, 90, 4000, 90], [0, 180, 4000, 180]], [[2000, 1500]])
      expect(brief(wallSides(lower(two, ['w4', 'w5']), 'L').get('w0')!.right)).toEqual([[0, 4000, 'r0']])
      const apart = build([...box, [0, 150, 4000, 150]], [[2000, 1500]])
      expect(brief(wallSides(lower(apart, ['w4']), 'L').get('w0')!.right)).toEqual([[0, 4000, null]])
    })

    it('안벽의 반대편 방이 아니라 낮은 벽 너머의 방을 본다', () => {
      const scene = build([...box, [0, 1500, 4000, 1500], [0, 1590, 4000, 1590]], [[2000, 700], [2000, 2500]])
      const sides = wallSides(lower(scene, ['w5']), 'L')
      expect(brief(sides.get('w4')!.right)).toEqual([[0, 4000, 'r1']])
      expect(brief(sides.get('w4')!.left)).toEqual([[0, 4000, 'r0']])
    })

    it('너머가 바깥이거나 지정하지 않은 방이면 반대편 방을 끌어오지 않는다', () => {
      for (const gap of [60, 90]) {
        const ledge = build(
          [...box, [0, -gap, 4000, -gap], [0, 0, 0, -gap], [4000, 0, 4000, -gap]], [[2000, 1500]])
        const scene = lower(ledge, ['w4', 'w5', 'w6'])
        const sides = wallSides(scene, 'L')
        expect(brief(sides.get('w0')!.left), `간격 ${gap}`).toEqual([[0, 4000, null]])
        // 높은 벽에 붙은 턱의 뒷면은 벽 너머의 방을 보지 않는다.
        expect(brief(sides.get('w4')!.right)).toEqual([[0, 4000, null]])
        expect(brief(sides.get('w0')!.right)).toEqual([[0, 4000, 'r0']])
        expect(roomsInView(scene, 'L')({ x: 2000, y: -gap / 2 })).toBeNull()
      }
      const half = build([...box, [0, 1500, 4000, 1500], [0, 1590, 4000, 1590]], [[2000, 700]])
      const sides = wallSides(lower(half, ['w5']), 'L')
      expect(brief(sides.get('w4')!.right)).toEqual([[0, 4000, null]])
      expect(brief(sides.get('w4')!.left)).toEqual([[0, 4000, 'r0']])
    })

    it('옆벽이 더 낮아도 정면의 방을 본다', () => {
      const base = lower(build([...box, [0, 90, 4000, 90]], [[2000, 1500]]), ['w4'])
      const scene = applyChanges(base, updateEntity(base, 'walls', 'w1', { height: 500 }))
      expect(brief(wallSides(scene, 'L').get('w0')!.right)).toEqual([[0, 4000, 'r0']])
      expect(roomsInView(scene, 'L')({ x: 2000, y: 45 })).toBe('r0')
    })

    it('여러 방에 걸쳐 있으면 방마다 나뉘고, 한 방에만 있으면 옆방이 번지지 않는다', () => {
      const both = build([...box, [0, 90, 4000, 90], [1500, 90, 1500, 3000]], [[700, 1500], [3000, 1500]])
      expect(brief(wallSides(lower(both, ['w4']), 'L').get('w0')!.right))
        .toEqual([[0, 1500, 'r0'], [1500, 4000, 'r1']])
      for (const gap of [30, 90]) {
        const one = build([...box, [0, gap, 1500, gap], [1500, 0, 1500, 3000]], [[700, 1500], [3000, 1500]])
        expect(brief(wallSides(lower(one, ['w4']), 'L').get('w0')!.right), `간격 ${gap}`)
          .toEqual([[0, 1500, 'r0'], [1500, 4000, 'r1']])
      }
    })
  })

  it('예시 장면에서 거실과 주방이 함께 닿는 벽이 경계선에서 나뉜다', () => {
    const sides = wallSides(homeScene, 'level-1')
    expect(brief(sides.get('wall-top')!.right)).toEqual([
      [0, 2620, 'room-living'], [2620, 5270, 'room-kitchen'], [5270, 6300, 'room-entrance-shaft'],
    ])
    expect(brief(sides.get('wall-middle')!.left)).toEqual([
      [0, 2620, 'room-living'], [2620, 5050, 'room-kitchen'],
    ])
    expect(brief(sides.get('wall-middle')!.right)).toEqual([[0, 3400, 'room-bedroom'], [3400, 5050, 'room-bath']])
    expect(brief(sides.get('wall-entrance-left')!.left)).toEqual([
      [0, 500, 'room-entrance-shaft'], [500, 2030, 'room-entrance'],
    ])
    expect(brief(sides.get('wall-entrance-left')!.right)).toEqual([[0, 2030, 'room-kitchen']])
  })

  it('없는 층은 비어 있고, 방이 없어도 계산된다', () => {
    expect(wallSides(homeScene, 'nowhere').size).toBe(0)
    let scene = homeScene
    for (const id of Object.keys(scene.rooms)) scene = applyChanges(scene, removeEntity(scene, 'rooms', id))
    for (const { left, right } of wallSides(scene, 'level-1').values()) {
      expect(left.concat(right).every((s) => s.roomId === null)).toBe(true)
    }
  })

  it('무작위 배치에서 보이는 벽면의 모든 지점이 바로 앞의 방과 일치한다', () => {
    let seed = 7
    const random = (min: number, max: number) => {
      seed = (seed * 48271) % 2147483647
      return min + (seed % (max - min + 1))
    }
    let checked = 0
    for (let round = 0; round < 60; round++) {
      const inner = Array.from({ length: 5 }, (): Line => {
        const a: Point = { x: random(0, 8) * 500, y: random(0, 6) * 500 }
        const b: Point = { x: random(0, 8) * 500, y: random(0, 6) * 500 }
        return distance(a, b) === 0 ? [0, 0, 4000, 3000] : [a.x, a.y, b.x, b.y]
      })
      const anchors = Array.from({ length: 5 }, (): [number, number] => [random(100, 3900), random(100, 2900)])
      const scene = build([...box, ...inner], anchors, [], random(1, 4) * 50)
      const regions = roomRegions(scene, 'L')
      const bodies = [
        ...Object.values(scene.walls).map(wallOutline), ...levelTopology(scene, 'L').corners.map((c) => c.outline),
      ]
      for (const [id, sides] of wallSides(scene, 'L')) {
        const { start, end, thickness } = scene.walls[id]!
        const length = distance(start, end)
        const dir = { x: (end.x - start.x) / length, y: (end.y - start.y) / length }
        for (const [side, sign] of [['left', -1], ['right', 1]] as const) {
          const stretches = sides[side]
          expect(stretches[0]!.offset).toBe(0)
          stretches.forEach((s, i) => {
            const next = stretches[i + 1]
            expect(s.offset + s.width).toBeCloseTo(next?.offset ?? length, 6)
            if (next) expect(next.roomId).not.toBe(s.roomId)
          })
          for (let i = 0; i < 40; i++) {
            const t = ((i + 0.37) / 40) * length
            const away = sign * (thickness / 2 + 2)
            const p = { x: start.x + t * dir.x - away * dir.y, y: start.y + t * dir.y + away * dir.x }
            const near = stretches.some((s) => Math.abs(s.offset - t) < 10)
            if (near || bodies.some((b) => containsPoint(b, p))) continue
            const found = stretches.find((s) => t >= s.offset && t < s.offset + s.width)!
            expect(found.roomId, `${round}회 ${id} ${side} ${t}`).toBe(roomAt(regions, p))
            checked++
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(5000)
  })
})
