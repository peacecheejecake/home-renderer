import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  addEntity, applyChanges, computeTopology, createId, detectRooms, emptyScene, faceContains,
  interiorPoint, invertChanges, moveCorner, moveLine, openingSpan, parseScene, removeEntity,
  roomRegions, splitWall, updateEntity, validateScene, type Change, type Scene,
} from '../src/index.ts'

const line = (id: string, x1: number, y1: number, x2: number, y2: number, thickness = 100) => ({
  id, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness,
})
const rect = (p: string, x: number, y: number, w: number, h: number) => [
  line(`${p}t`, x, y, x + w, y), line(`${p}r`, x + w, y, x + w, y + h),
  line(`${p}b`, x + w, y + h, x, y + h), line(`${p}l`, x, y + h, x, y),
]
function sceneOf(lines: ReturnType<typeof line>[]): Scene {
  let scene = emptyScene()
  scene = applyChanges(scene, addEntity(scene, 'levels', { id: 'L', name: '1층', elevation: 0, ceilingHeight: 2300 }))
  for (const l of lines) scene = applyChanges(scene, addEntity(scene, 'walls', { ...l, levelId: 'L' }))
  return scene
}
const codes = (scene: Scene) => validateScene(scene).map((i) => i.code)
/** 적용 → 되돌리기가 원본과 같은지 함께 확인한다. */
function run(scene: Scene, changes: Change[]): Scene {
  const next = applyChanges(scene, changes)
  expect(applyChanges(next, invertChanges(scene, changes))).toEqual(scene)
  return next
}

describe('닫힌 영역 계산', () => {
  it('벽 두께를 뺀 안쪽 면적을 구한다', () => {
    const { faces } = computeTopology(rect('a', 0, 0, 4000, 3000))
    expect(faces).toHaveLength(1)
    expect(faces[0]!.area).toBeCloseTo(3900 * 2900)
  })

  it('T자로 만나거나 교차하는 벽에서 영역을 나눈다', () => {
    const t = computeTopology([...rect('a', 0, 0, 4000, 3000), line('m', 2000, 0, 2000, 3000)])
    expect(t.faces).toHaveLength(2)
    const x = computeTopology([
      ...rect('a', 0, 0, 4000, 3000), line('m', 2000, 0, 2000, 3000), line('n', 0, 1500, 4000, 1500),
    ])
    expect(x.faces).toHaveLength(4)
    expect(x.openEnds).toEqual([])
  })

  it('두께가 다른 벽이 일직선으로 이어져도 면적이 맞다', () => {
    const { faces } = computeTopology([
      line('t1', 0, 0, 2000, 0, 100), line('t2', 2000, 0, 4000, 0, 300),
      ...rect('a', 0, 0, 4000, 3000).slice(1),
    ])
    expect(faces[0]!.area).toBeCloseTo(3900 * 2900 - 1950 * 100)
  })

  it('방 가운데 떨어진 벽 묶음은 구멍으로 뺀다', () => {
    const { faces } = computeTopology([...rect('a', 0, 0, 4000, 4000), ...rect('b', 1500, 1500, 1000, 1000)])
    expect(faces).toHaveLength(2)
    const outer = faces.find((f) => f.holes.length === 1)!
    expect(outer.area).toBeCloseTo(3900 ** 2 - 1100 ** 2)
    expect(faceContains(outer, { x: 2000, y: 2000 })).toBe(false)
    expect(faceContains(outer, interiorPoint(outer)!)).toBe(true)
  })

  it('열린 벽은 영역을 만들지 않고 끝점을 알려준다', () => {
    const { faces, openEnds } = computeTopology([...rect('a', 0, 0, 4000, 3000), line('stub', 2000, 0, 2000, 1000)])
    expect(faces).toHaveLength(1)
    expect(openEnds).toEqual([{ id: 'stub', point: { x: 2000, y: 1000 } }])
  })

  it('겹친 벽을 찾는다', () => {
    const { faces, overlaps } = computeTopology([...rect('a', 0, 0, 4000, 3000), line('dup', 1000, 0, 2000, 0)])
    expect(faces).toHaveLength(1)
    expect(overlaps).toEqual([['at', 'dup']])
  })

  it('기울어진 벽도 처리한다', () => {
    const { faces } = computeTopology([
      line('a', 0, 0, 3000, 0, 2), line('b', 3000, 0, 0, 4000, 2), line('c', 0, 4000, 0, 0, 2),
    ])
    // 3-4-5 삼각형을 1mm 안쪽으로 줄인 넓이: 내접원 반지름 1000 → 999
    expect(faces[0]!.area).toBeCloseTo(6_000_000 * 0.999 ** 2, 0)
  })
})

describe('편집 명령', () => {
  const base = sceneOf([...rect('a', 0, 0, 4000, 3000), line('m', 2000, 0, 2000, 3000)])

  it('모서리를 옮기면 이어진 벽이 함께 움직인다', () => {
    const next = run(base, moveCorner(base, 'L', { x: 4000, y: 0 }, { x: 4500, y: 0 }))
    expect(next.walls.at!.end).toEqual({ x: 4500, y: 0 })
    expect(next.walls.ar!.start).toEqual({ x: 4500, y: 0 })
    expect(base.walls.at!.end).toEqual({ x: 4000, y: 0 })
  })

  it('벽이 방 기준점을 지나가도 방이 같은 영역을 따라간다', () => {
    const withRoom = applyChanges(base, addEntity(base, 'rooms', {
      id: 'left', levelId: 'L', name: '왼쪽', type: 'bedroom', anchor: { x: 1800, y: 1500 },
    }))
    const next = run(withRoom, moveLine(withRoom, 'walls', 'm', { x: -1000, y: 0 }))
    const face = roomRegions(next, 'L').regions.get('left')!
    expect(face.boundaryIds).toContain('al')
    expect(face.area).toBeCloseTo(900 * 2900)
  })

  it('벽을 나누면 뒤쪽 창이 새 벽으로 옮겨진다', () => {
    const opening = { kind: 'window' as const, width: 500, height: 1000, sillHeight: 900 }
    let s = applyChanges(base, addEntity(base, 'openings', { ...opening, id: 'w1', position: { wallId: 'ab', x: 3650, y: 3000 } }))
    s = applyChanges(s, addEntity(s, 'openings', { ...opening, id: 'w2', position: { wallId: 'ab', x: 750, y: 3000 } }))
    const next = run(s, splitWall(s, 'ab', 2000, 'new'))
    expect(next.openings.w1!.position).toEqual({ wallId: 'ab', x: 3650, y: 3000 })
    expect(next.openings.w2!.position).toEqual({ wallId: 'new', x: 750, y: 3000 })
    expect(openingSpan(next.walls.ab!, next.openings.w1!).offset).toBe(100)
    expect(openingSpan(next.walls.new!, next.openings.w2!).offset).toBe(1000)
    expect(codes(next)).toEqual([])
    expect(() => splitWall(s, 'ab', 3200)).toThrow('나눌 수 없습니다')
  })

  it('벽과 층을 지우면 딸린 요소도 지운다', () => {
    const noWall = run(homeScene, removeEntity(homeScene, 'walls', 'wall-left'))
    expect(noWall.openings['window-living']).toBeUndefined()
    const noLevel = run(homeScene, removeEntity(homeScene, 'levels', 'level-1'))
    expect(noLevel).toEqual(emptyScene())
  })

  it('사용자가 정한 값은 AI가 덮어쓰지 않는다', () => {
    const ai = { source: 'ai', confidence: 0.8 } as const
    const byAi = run(homeScene, updateEntity(homeScene, 'levels', 'level-1', { ceilingHeight: 2400 }, ai))
    expect(byAi.levels['level-1']).toMatchObject({ ceilingHeight: 2400, provenance: { ceilingHeight: ai } })
    const byUser = run(byAi, updateEntity(byAi, 'levels', 'level-1', { ceilingHeight: 2350 }))
    expect(byUser.levels['level-1']!.provenance).toBeUndefined()
    expect(updateEntity(byUser, 'levels', 'level-1', { ceilingHeight: 2500 }, ai)).toEqual([])
  })

  it('잘못된 입력을 거부한다', () => {
    expect(() => updateEntity(base, 'walls', 'at', { thickness: 0 })).toThrow()
    expect(() => moveCorner(base, 'L', { x: 4000, y: 0 }, { x: 0, y: 0 })).toThrow('길이가 0')
    expect(() => updateEntity(base, 'walls', 'nope', { thickness: 1 })).toThrow('없습니다')
    expect(() => addEntity(base, 'walls', { ...line('at', 0, 0, 1, 1), levelId: 'L' })).toThrow('이미')
    expect(() => addEntity(base, 'walls', { ...line('z', 0, 0, 1, 1), levelId: 'X' })).toThrow('없습니다')
  })
})

describe('변경 목록', () => {
  it('JSON으로 전송해도 결과가 같다', () => {
    const changes = updateEntity(homeScene, 'openings', 'door-bath', { swing: undefined, width: 800 })
    const sent = JSON.parse(JSON.stringify(changes)) as Change[]
    expect(applyChanges(homeScene, sent)).toEqual(applyChanges(homeScene, changes))
    expect(applyChanges(homeScene, sent).openings['door-bath']).not.toHaveProperty('swing')
  })

  it('이미 삭제된 요소의 수정은 무시한다', () => {
    const edit = updateEntity(homeScene, 'rooms', 'room-3', { name: '서재' })
    const removed = applyChanges(homeScene, removeEntity(homeScene, 'rooms', 'room-3'))
    expect(applyChanges(removed, edit)).toEqual(removed)
  })

  it('id가 겹치지 않는다', () => {
    expect(new Set(Array.from({ length: 1000 }, createId)).size).toBe(1000)
  })
})

describe('유효성 검사', () => {
  it('동시 편집으로 생길 수 있는 문제를 찾는다', () => {
    const shorter = applyChanges(homeScene, moveCorner(homeScene, 'level-1', { x: 7500, y: 4790 }, { x: 6000, y: 4790 }))
    expect(codes(shorter)).toContain('OPENING_OUTSIDE_WALL')
    const orphan = applyChanges(homeScene, [{ type: 'remove', kind: 'walls', id: 'wall-left' }])
    expect(codes(orphan)).toEqual(expect.arrayContaining(['MISSING_REFERENCE', 'ROOM_NOT_ENCLOSED', 'OPEN_END']))
    const merged = applyChanges(homeScene, removeEntity(homeScene, 'dividers', 'divider-living-kitchen'))
    expect(codes(merged)).toEqual(['ROOMS_SHARE_REGION'])
    const low = applyChanges(homeScene, updateEntity(homeScene, 'levels', 'level-1', { ceilingHeight: 2000 }))
    expect(codes(low)).toContain('OPENING_TOO_TALL')
  })
})

describe('실제 평면도', () => {
  it('저장했다가 다시 읽을 수 있고 문제가 없다', () => {
    expect(parseScene(JSON.parse(JSON.stringify(homeScene)))).toEqual(homeScene)
    expect(validateScene(homeScene)).toEqual([])
  })

  it('도면 표기와 손으로 계산한 면적이 맞다', () => {
    const { regions, unassigned } = roomRegions(homeScene, 'level-1')
    expect(unassigned).toEqual([])
    expect(regions.get('room-bedroom')!.area).toBeCloseTo(3300 * 3100)
    expect(regions.get('room-3')!.area).toBeCloseTo(2350 * 2660)
    // 안쪽 폭 5170 × 깊이 3000에서 방 3 쪽 모서리(220 × 1070)를 뺀 값
    const ldk = regions.get('room-living')!.area + regions.get('room-kitchen')!.area
    expect(ldk).toBeCloseTo(5170 * 3000 - 220 * 1070)
  })

  it('방을 모두 지워도 같은 수의 영역을 다시 찾는다', () => {
    const empty = { ...homeScene, rooms: {} }
    const next = run(empty, detectRooms(empty, 'level-1'))
    expect(Object.keys(next.rooms)).toHaveLength(9)
    expect(validateScene(next)).toEqual([])
    expect(detectRooms(next, 'level-1')).toEqual([])
  })

  it('잘못된 파일을 거부한다', () => {
    expect(() => parseScene({ ...homeScene, schemaVersion: 2 })).toThrow()
    expect(() => parseScene({ ...homeScene, walls: { other: homeScene.walls['wall-top'] } })).toThrow('id')
  })
})
