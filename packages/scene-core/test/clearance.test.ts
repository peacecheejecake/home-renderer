import { describe, expect, it } from 'vitest'
import {
  addEntity, applyChanges, emptyScene, findConflicts, furnitureVersionId, placeFurniture,
  placementGaps, unitVector, validateScene,
  type Change, type Conflict, type FurnitureVersion, type Gap, type NewEntity, type Part, type Placement, type Point, type Scene,
} from '../src/index.ts'
import { homeScene } from '../fixtures/home.ts'

const L = 'level-1'
const apply = (scene: Scene, changes: readonly Change[]) => applyChanges(scene, changes)
const add = <K extends 'walls' | 'openings' | 'fixtures' | 'placements' | 'levels'>(scene: Scene, kind: K, entity: NewEntity<K>) =>
  apply(scene, addEntity(scene, kind, entity))

const edge = (ratio: number, mm = 0) => ({ ratio, mm })
const full = [edge(0), edge(1)] as [ReturnType<typeof edge>, ReturnType<typeof edge>]

function version(
  name: string, size: { width: number; depth: number; height: number }, extra: Partial<FurnitureVersion> = {},
): FurnitureVersion {
  const content = {
    furnitureId: name, name, category: 'other' as const, options: [], size,
    estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false, ...extra,
  }
  return { id: furnitureVersionId(content), ...content }
}

/** 상판(위 25mm)과 네 귀퉁이 다리(끝에서 30~80mm)로 된 식탁 */
const tableParts: Part[] = [
  { type: 'box', name: '상판', x: full, y: full, z: [edge(1, -25), edge(1)] },
  ...[[edge(0, 30), edge(0, 80)], [edge(1, -80), edge(1, -30)]].flatMap(([x0, x1]) =>
    [[edge(0, 30), edge(0, 80)], [edge(1, -80), edge(1, -30)]].map(([y0, y1]): Part => ({
      type: 'cylinder', name: '다리', x: [x0!, x1!], y: [y0!, y1!], z: [edge(0), edge(1, -25)],
    }))),
]
/** 다리 넷, 높이 400~450의 좌판, 뒤쪽 50mm의 등받이(좌판 위부터 끝까지)로 된 의자 */
const chairParts: Part[] = [
  { type: 'box', name: '좌판', x: full, y: full, z: [edge(0, 400), edge(0, 450)] },
  { type: 'box', name: '등받이', x: full, y: [edge(0), edge(0, 50)], z: [edge(0, 450), edge(1)] },
  ...[[edge(0), edge(0, 40)], [edge(1, -40), edge(1)]].flatMap(([x0, x1]) =>
    [[edge(0), edge(0, 40)], [edge(1, -40), edge(1)]].map(([y0, y1]): Part => ({
      type: 'box', name: '다리', x: [x0!, x1!], y: [y0!, y1!], z: [edge(0), edge(0, 400)],
    }))),
]

const table = version('식탁', { width: 1400, depth: 800, height: 720 }, { parts: tableParts })
const chair = version('의자', { width: 450, depth: 500, height: 850 }, { parts: chairParts })
const box = (width: number, depth: number, height: number, extra: Partial<FurnitureVersion> = {}) =>
  version(`상자 ${width}x${depth}x${height}`, { width, depth, height }, extra)
const rug = version('깔개', { width: 2000, depth: 1400, height: 10 }, { rug: true, category: 'rug' })

/** 안쪽 면이 x, y 모두 50~3950인 4m 방. 벽 두께 100, 천장고 2400 */
function room(): Scene {
  let scene = add(emptyScene(), 'levels', { id: L, name: '1층', elevation: 0, ceilingHeight: 2400 })
  const corners: [number, number][] = [[0, 0], [4000, 0], [4000, 4000], [0, 4000]]
  corners.forEach(([x, y], i) => {
    const [nx, ny] = corners[(i + 1) % 4]!
    scene = add(scene, 'walls', { id: `w${i}`, levelId: L, start: { x, y }, end: { x: nx, y: ny }, thickness: 100 })
  })
  return scene
}

interface At { x: number; y: number; rotation?: number; elevation?: number }
function place(scene: Scene, id: string, item: FurnitureVersion | 'void', { x, y, rotation = 0, elevation = 0 }: At, size?: Placement['size']) {
  const position = { x, y, elevation }
  if (item === 'void') {
    return add(scene, 'placements', { id, levelId: L, name: '빈 공간', position, rotation, size: size!, item: { type: 'void' } })
  }
  return apply(scene, placeFurniture(scene, item, { id, levelId: L, position, rotation }))
}

const gapsOf = (scene: Scene, id: string) =>
  Object.fromEntries(placementGaps(scene, scene.placements[id]!).map((g) => [g.face, g])) as Record<Gap['face'], Gap>
const conflictsOf = (scene: Scene) => findConflicts(scene).map(({ kind, placementId, target }) => `${kind} ${placementId} ${target.id}`)
const near = (p: Point, q: Point) => expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(0.01)

/** 배치를 평면에서 옮긴 장면. 위치는 반올림한다. */
function moved(scene: Scene, id: string, dx: number, dy: number): Scene {
  const p = scene.placements[id]!
  const position = { ...p.position, x: Math.round(p.position.x + dx), y: Math.round(p.position.y + dy) }
  return { ...scene, placements: { ...scene.placements, [id]: { ...p, position } } }
}

describe('간격', () => {
  it('네 면의 간격, 대상, 재는 선의 양 끝을 돌려준다', () => {
    const scene = place(room(), 'p', box(1000, 500, 800), { x: 2000, y: 2000 })
    const gaps = placementGaps(scene, scene.placements.p!)
    expect(gaps.map((g) => g.face)).toEqual(['back', 'right', 'front', 'left'])
    const g = gapsOf(scene, 'p')
    expect([g.back.distance, g.front.distance, g.left.distance, g.right.distance]).toEqual([1700, 1700, 1450, 1450])
    expect([g.back.target, g.right.target, g.front.target, g.left.target]).toEqual(
      ['w0', 'w1', 'w2', 'w3'].map((id) => ({ kind: 'walls', id })))
    near(g.back.from, { x: 2000, y: 1750 })
    near(g.back.to, { x: 2000, y: 50 })
    near(g.right.from, { x: 2500, y: 2000 })
    near(g.right.to, { x: 3950, y: 2000 })
    expect(g.back.overlap).toBe(false)
  })

  it('회전하면 면도 함께 돈다. 90도 돌린 가구의 앞면은 -x를 본다', () => {
    const scene = place(room(), 'p', box(1000, 500, 800), { x: 1000, y: 2000, rotation: 90 })
    const g = gapsOf(scene, 'p')
    expect(g.front.distance).toBe(1000 - 250 - 50)
    expect(g.back.distance).toBe(3950 - 1250)
    expect(g.left.target).toEqual({ kind: 'walls', id: 'w0' })
  })

  it('37도로 돌린 가구를 그 면의 방향으로 간격만큼 밀면 맞닿고, 더 밀면 겹친다', () => {
    let scene = room()
    scene = place(scene, 'other', box(600, 400, 900), { x: 2600, y: 1400, rotation: 12 })
    scene = place(scene, 'p', box(900, 450, 800), { x: 1900, y: 2100, rotation: 37 })
    const outward: Record<Gap['face'], Point> = { front: { x: 0, y: 1 }, back: { x: 0, y: -1 }, right: { x: 1, y: 0 }, left: { x: -1, y: 0 } }
    const { x: cos, y: sin } = unitVector(37)
    for (const gap of placementGaps(scene, scene.placements.p!)) {
      const o = outward[gap.face]
      const n = { x: o.x * cos - o.y * sin, y: o.x * sin + o.y * cos }
      // 재는 선은 면의 방향과 나란하고 길이가 간격이다.
      expect(Math.hypot(gap.to.x - gap.from.x, gap.to.y - gap.from.y)).toBeCloseTo(gap.distance!, -0.5)
      const shift = (d: number) => moved(scene, 'p', n.x * d, n.y * d)
      const touching = gapsOf(shift(gap.distance!), 'p')[gap.face]
      expect(touching.overlap).toBe(false)
      expect(touching.distance).toBeLessThanOrEqual(1)
      expect(gapsOf(shift(gap.distance! + 10), 'p')[gap.face].overlap).toBe(true)
    }
  })

  it('기울어진 벽에 뒷면을 붙인 가구의 뒤 간격은 0이고 겹침이 아니다', () => {
    let scene = add(emptyScene(), 'levels', { id: L, name: '1층', elevation: 0, ceilingHeight: 2400 })
    scene = add(scene, 'walls', { id: 'slant', levelId: L, start: { x: 0, y: 0 }, end: { x: 4000, y: 3000 }, thickness: 120 })
    // 벽의 방향은 (0.8, 0.6), 오른쪽(아래) 면의 법선은 (-0.6, 0.8). 뒷면이 벽에 닿게 중심을 둔다.
    const depth = 500
    const offset = 60 + depth / 2
    const rotation = (Math.atan2(3, 4) * 180) / Math.PI
    scene = place(scene, 'p', box(1000, depth, 800), { x: Math.round(2000 - 0.6 * offset), y: Math.round(1500 + 0.8 * offset), rotation })
    const g = gapsOf(scene, 'p')
    expect(g.back).toMatchObject({ distance: 0, overlap: false, target: { kind: 'walls', id: 'slant' } })
    expect(findConflicts(scene)).toEqual([])
  })

  it('면의 폭에 일부만 걸친 가구도 닿고, 옆에 맞닿은 가구는 앞의 대상이 아니다', () => {
    let scene = place(room(), 'p', box(1000, 500, 800), { x: 1000, y: 1000 })
    // 앞쪽으로 600 떨어져 있고 가로로는 100mm만 걸친다.
    scene = place(scene, 'partial', box(400, 400, 800), { x: 1000 + 500 + 200 - 100, y: 1000 + 250 + 600 + 200 })
    expect(gapsOf(scene, 'p').front).toMatchObject({ distance: 600, target: { kind: 'placements', id: 'partial' } })
    // 오른쪽에 맞닿은 깊은 장. 앞뒤로 튀어나와 있지만 앞면의 대상이 아니다.
    scene = place(room(), 'p', box(1000, 500, 800), { x: 1000, y: 1000 })
    scene = place(scene, 'side', box(400, 1500, 800), { x: 1700, y: 1000 })
    const g = gapsOf(scene, 'p')
    expect(g.front.target).toEqual({ kind: 'walls', id: 'w2' })
    expect(g.back.target).toEqual({ kind: 'walls', id: 'w0' })
    expect(g.right).toMatchObject({ distance: 0, overlap: false, target: { kind: 'placements', id: 'side' } })
  })

  it('높이가 겹치지 않는 것은 건너뛰고, 낮은 벽은 높이만큼만 막는다', () => {
    let scene = place(room(), 'desk', box(1200, 600, 720), { x: 2000, y: 350 })
    scene = place(scene, 'cabinet', box(1200, 350, 600, { mount: 'wall' }), { x: 2000, y: 225, elevation: 1500 })
    expect(gapsOf(scene, 'desk').back).toMatchObject({ distance: 0, target: { kind: 'walls', id: 'w0' } })
    expect(gapsOf(scene, 'cabinet').front.target).toEqual({ kind: 'walls', id: 'w2' })
    expect(findConflicts(scene)).toEqual([])

    scene = add(room(), 'walls', { id: 'low', levelId: L, start: { x: 50, y: 2000 }, end: { x: 3950, y: 2000 }, thickness: 100, height: 1000 })
    scene = place(scene, 'floor', box(500, 500, 800), { x: 1000, y: 1000 })
    scene = place(scene, 'shelf', box(500, 300, 300, { mount: 'wall' }), { x: 3000, y: 1000, elevation: 1200 })
    expect(gapsOf(scene, 'floor').front).toMatchObject({ distance: 2000 - 50 - 1250, target: { kind: 'walls', id: 'low' } })
    expect(gapsOf(scene, 'shelf').front.target).toEqual({ kind: 'walls', id: 'w2' })
  })

  it('문·창 자리는 벽으로 친다', () => {
    let scene = add(room(), 'openings', {
      id: 'door', position: { wallId: 'w2', x: 2000, y: 4000 }, kind: 'passage', width: 1200, height: 2100, sillHeight: 0,
    })
    scene = place(scene, 'p', box(600, 400, 800), { x: 2000, y: 2000 })
    expect(gapsOf(scene, 'p').front).toMatchObject({ distance: 3950 - 2200, target: { kind: 'walls', id: 'w2' } })
  })

  it('맞닿으면 간격 0, 반올림만큼 겹치면 간격 0, 더 겹치면 음수 대신 겹침이다', () => {
    const at = (y: number) => gapsOf(place(room(), 'p', box(1000, 500, 800), { x: 2000, y }), 'p').back
    expect(at(300)).toMatchObject({ distance: 0, overlap: false })
    expect(at(299)).toMatchObject({ distance: 0, overlap: false })
    const inside = at(250)
    expect(inside).toMatchObject({ distance: 0, overlap: true, target: { kind: 'walls', id: 'w0' } })
    near(inside.from, inside.to)
    expect(at(310)).toMatchObject({ distance: 10, overlap: false })
  })

  it('뒤의 벽을 파고든 가구의 앞면은 겹침이 아니고 앞의 벽까지 잰다', () => {
    const scene = place(room(), 'p', box(1000, 500, 800), { x: 2000, y: 250 })
    expect(gapsOf(scene, 'p').front).toMatchObject({ distance: 3950 - 500, overlap: false, target: { kind: 'walls', id: 'w2' } })
  })

  it('같은 자리에 겹쳐 놓은 가구와 큰 가구 안에 든 작은 가구는 네 면 모두 겹침이다', () => {
    let scene = place(room(), 'a', box(1000, 500, 800), { x: 2000, y: 2000 })
    scene = place(scene, 'b', box(1000, 500, 800), { x: 2000, y: 2000 })
    for (const id of ['a', 'b']) {
      for (const gap of Object.values(gapsOf(scene, id))) {
        expect(gap).toMatchObject({ distance: 0, overlap: true, target: { kind: 'placements', id: id === 'a' ? 'b' : 'a' } })
      }
    }
    scene = place(room(), 'big', box(1000, 1000, 800), { x: 2000, y: 2000 })
    scene = place(scene, 'small', box(200, 200, 500), { x: 2000, y: 2000 })
    for (const id of ['big', 'small']) {
      expect(Object.values(gapsOf(scene, id)).every((g) => g.overlap && g.distance === 0)).toBe(true)
    }
  })

  it('다른 층의 배치는 간격의 대상이 아니다', () => {
    let scene = place(room(), 'p', box(1000, 500, 800), { x: 2000, y: 2000 })
    scene = add(scene, 'levels', { id: 'level-2', name: '2층', elevation: 2600, ceilingHeight: 2400 })
    for (const [id, y] of [['up-front', 2700], ['up-same', 2000]] as const) {
      scene = add(scene, 'placements', {
        id, levelId: 'level-2', name: '', position: { x: 2000, y, elevation: 0 }, rotation: 0,
        size: { width: 500, depth: 500, height: 500 }, item: { type: 'void' },
      })
    }
    expect(gapsOf(scene, 'p').front).toMatchObject({ distance: 1700, overlap: false, target: { kind: 'walls', id: 'w2' } })
  })

  it('끄는 중의 위치를 잴 수 있고 장면의 같은 배치와 ignore는 빼고 잰다', () => {
    let scene = place(room(), 'p', box(1000, 500, 800), { x: 2000, y: 2000 })
    scene = place(scene, 'top', box(300, 300, 300), { x: 2000, y: 2000, elevation: 800 })
    scene = place(scene, 'front', box(400, 400, 800), { x: 2000, y: 3000 })
    const dragged = { ...scene.placements.p!, position: { x: 2000, y: 2100, elevation: 0 } }
    const gaps = Object.fromEntries(placementGaps(scene, dragged, { ignore: ['front'] }).map((g) => [g.face, g]))
    expect(gaps.back).toMatchObject({ distance: 1800, target: { kind: 'walls', id: 'w0' } })
    expect(gaps.front).toMatchObject({ distance: 3950 - 2350, target: { kind: 'walls', id: 'w2' } })
  })

  it('닿는 것이 없으면 null이다', () => {
    let scene = add(emptyScene(), 'levels', { id: L, name: '1층', elevation: 0, ceilingHeight: 2400 })
    scene = place(scene, 'p', box(1000, 500, 800), { x: 0, y: 0 })
    expect(placementGaps(scene, scene.placements.p!).every((g) => g.distance === null && g.target === null)).toBe(true)
  })

  it('식탁 아래로 넣은 의자의 앞 간격은 상판에 걸릴 등받이에서 잰다', () => {
    let scene = place(room(), 'table', table, { x: 2000, y: 2000 })
    // 상판의 앞 끝은 y=2400. 의자(앞면이 -y)의 앞쪽 200mm가 상판 아래에 있다.
    scene = place(scene, 'chair', chair, { x: 2000, y: 2450, rotation: 180 })
    expect(findConflicts(scene)).toEqual([])
    const g = gapsOf(scene, 'chair')
    // 등받이 앞면은 y=2650, 상판 끝까지 250
    expect(g.front).toMatchObject({ distance: 250, overlap: false, target: { kind: 'placements', id: 'table' } })
  })

  it('깔개는 벽만 보고, 다른 가구는 깔개를 보지 않는다', () => {
    let scene = place(room(), 'rug', rug, { x: 2000, y: 2000 })
    scene = place(scene, 'sofa', box(1800, 900, 800), { x: 2000, y: 2000 })
    expect(gapsOf(scene, 'sofa').front.target).toEqual({ kind: 'walls', id: 'w2' })
    expect(gapsOf(scene, 'rug').front).toMatchObject({ distance: 3950 - 2700, target: { kind: 'walls', id: 'w2' } })
  })
})

describe('충돌', () => {
  it('맞닿은 가구, 벽에 붙인 가구, 1mm 겹친 가구는 충돌이 아니고 10mm 겹치면 충돌이다', () => {
    let scene = place(room(), 'a', box(1000, 500, 800), { x: 1000, y: 300 })
    scene = place(scene, 'b', box(1000, 500, 800), { x: 2000, y: 300 })
    expect(findConflicts(scene)).toEqual([])
    expect(findConflicts(moved(scene, 'b', -1, -1))).toEqual([])
    expect(conflictsOf(moved(scene, 'b', -10, 0))).toEqual(['collision a b'])
    expect(conflictsOf(moved(scene, 'b', 0, -10))).toEqual(['wall b w0'])
  })

  it('37도로 돌려 맞닿은 두 가구의 위치를 반올림해도 충돌이 아니다', () => {
    const { x: cos, y: sin } = unitVector(37)
    for (let i = 0; i < 40; i++) {
      const cx = 1500 + i * 13.7
      const cy = 1500 + i * 7.3
      // b는 a의 오른쪽 면에 맞닿는다(가로 1000 + 800의 절반씩).
      const d = 900
      let scene = place(room(), 'a', box(1000, 500, 800), { x: Math.round(cx), y: Math.round(cy), rotation: 37 })
      scene = place(scene, 'b', box(800, 500, 800), { x: Math.round(cx + d * cos), y: Math.round(cy + d * sin), rotation: 37 })
      expect(findConflicts(scene)).toEqual([])
    }
  })

  it('식탁 아래로 들어간 의자는 충돌이 아니고, 등받이가 상판 아래에 들면 충돌이다. 부품이 없으면 상자로 본다', () => {
    let scene = place(room(), 'table', table, { x: 2000, y: 2000 })
    scene = place(scene, 'chair', chair, { x: 2000, y: 2450, rotation: 180 })
    expect(findConflicts(scene)).toEqual([])
    expect(conflictsOf(moved(scene, 'chair', 0, -300))).toEqual(['collision table chair'])
    let boxes = place(room(), 'table', box(1400, 800, 720), { x: 2000, y: 2000 })
    boxes = place(boxes, 'chair', box(450, 500, 850), { x: 2000, y: 2450, rotation: 180 })
    expect(conflictsOf(boxes)).toEqual(['collision table chair'])
  })

  it('높이가 겹치지 않는 벽걸이 장과 책상, 위에 올린 가구는 충돌이 아니다', () => {
    let scene = place(room(), 'desk', box(1200, 600, 720), { x: 2000, y: 350 })
    scene = place(scene, 'cabinet', box(1200, 350, 600, { mount: 'wall' }), { x: 2000, y: 225, elevation: 720 })
    scene = place(scene, 'lamp', box(200, 200, 400), { x: 2000, y: 400, elevation: 720 })
    expect(conflictsOf(scene)).toEqual(['collision cabinet lamp'])
    expect(findConflicts(moved(scene, 'lamp', 0, 200))).toEqual([])
  })

  it('설비와 부딪히면 알리고, 설비끼리나 설비와 벽은 알리지 않는다', () => {
    let scene = add(room(), 'fixtures', {
      id: 'f1', levelId: L, name: '', kind: 'other', position: { x: 300, y: 300, elevation: 0 }, rotation: 0, size: { width: 600, depth: 600, height: 900 },
    })
    scene = add(scene, 'fixtures', {
      id: 'f2', levelId: L, name: '', kind: 'other', position: { x: 500, y: 300, elevation: 0 }, rotation: 0, size: { width: 600, depth: 600, height: 900 },
    })
    expect(findConflicts(scene)).toEqual([])
    expect(validateScene(scene)).toEqual(validateScene(room()))
    scene = place(scene, 'p', box(500, 500, 800), { x: 1000, y: 500 })
    expect(conflictsOf(scene)).toEqual(['collision p f2'])
  })

  it('깔개는 가구, 설비, 문과 부딪히지 않고 벽과는 부딪힌다', () => {
    let scene = add(room(), 'openings', {
      id: 'door', position: { wallId: 'w2', x: 2000, y: 4000 }, kind: 'door', width: 900, height: 2100, sillHeight: 0, swing: { hinge: 'start', side: 'left' },
    })
    scene = place(scene, 'rug', rug, { x: 2000, y: 3200 })
    scene = place(scene, 'sofa', box(1800, 900, 800), { x: 2000, y: 2700 })
    scene = place(scene, 'rug2', rug, { x: 2100, y: 3250 })
    expect(findConflicts(scene).filter((c) => c.placementId.startsWith('rug') || c.target.id.startsWith('rug'))).toEqual([])
    expect(conflictsOf(moved(scene, 'rug', 0, 300))).toContain('wall rug w2')
  })

  it('빈 공간이 낀 충돌은 종류가 따로이고 모두 경고다', () => {
    let scene = place(room(), 'p', box(1000, 500, 800), { x: 1000, y: 1000 })
    scene = place(scene, 'v', 'void', { x: 1400, y: 1000 }, { width: 600, depth: 600, height: 1000 })
    scene = place(scene, 'v2', 'void', { x: 3800, y: 3000 }, { width: 600, depth: 600, height: 1000 })
    expect(conflictsOf(scene)).toEqual(['void p v', 'void v2 w1'])
    const issues = validateScene(scene).filter((i) => i.code === 'VOID_OVERLAP')
    expect(issues).toEqual([
      { code: 'VOID_OVERLAP', severity: 'warning', targets: [{ kind: 'placements', id: 'p' }, { kind: 'placements', id: 'v' }] },
      { code: 'VOID_OVERLAP', severity: 'warning', targets: [{ kind: 'placements', id: 'v2' }, { kind: 'walls', id: 'w1' }] },
    ])
  })

  it('사본이 없는 배치는 상자로 판정한다', () => {
    let scene = place(room(), 'a', box(1000, 500, 800), { x: 1000, y: 1000 })
    scene = apply(scene, [{ type: 'put', kind: 'placements', entity: {
      id: 'orphan', levelId: L, name: '', position: { x: 1400, y: 1000, elevation: 0 }, rotation: 0,
      size: { width: 400, depth: 400, height: 400 }, item: { type: 'furniture', variantVersionId: 'missing' },
    } }])
    expect(conflictsOf(scene)).toEqual(['collision a orphan'])
  })

  it('only를 주면 그 배치가 낀 것만 찾는다', () => {
    let scene = place(room(), 'a', box(1000, 500, 800), { x: 1000, y: 1000 })
    scene = place(scene, 'b', box(1000, 500, 800), { x: 1500, y: 1000 })
    scene = place(scene, 'c', box(1000, 500, 800), { x: 1000, y: 2000 })
    scene = place(scene, 'd', box(1000, 500, 800), { x: 1500, y: 2000 })
    expect(conflictsOf(scene)).toEqual(['collision a b', 'collision c d'])
    expect(findConflicts(scene, ['b']).map((c) => `${c.placementId} ${c.target.id}`)).toEqual(['a b'])
    expect(findConflicts(scene, ['c']).map((c) => `${c.placementId} ${c.target.id}`)).toEqual(['c d'])
  })

  it('다른 층의 것과는 부딪히지 않는다', () => {
    let scene = place(room(), 'a', box(1000, 500, 800), { x: 1000, y: 1000 })
    scene = add(scene, 'levels', { id: 'level-2', name: '2층', elevation: 2600, ceilingHeight: 2400 })
    scene = add(scene, 'placements', {
      id: 'up', levelId: 'level-2', name: '', position: { x: 1000, y: 1000, elevation: 0 }, rotation: 0,
      size: { width: 500, depth: 500, height: 500 }, item: { type: 'void' },
    })
    expect(findConflicts(scene)).toEqual([])
  })

  it('다른 층의 문과 창은 알리지 않는다', () => {
    let scene = add(room(), 'levels', { id: 'level-2', name: '2층', elevation: 2600, ceilingHeight: 2400 })
    scene = add(scene, 'walls', { id: 'up', levelId: 'level-2', start: { x: 4000, y: 4000 }, end: { x: 0, y: 4000 }, thickness: 100 })
    scene = add(scene, 'openings', {
      id: 'up-door', position: { wallId: 'up', x: 1950, y: 4000 }, kind: 'door', width: 900, height: 2100, sillHeight: 0, swing: { hinge: 'end', side: 'right' },
    })
    scene = place(scene, 'p', box(200, 200, 500), { x: 1700, y: 3700 })
    expect(findConflicts(scene)).toEqual([])
  })
})

describe('문과 창', () => {
  /** 아래 벽(w2, 중심선 y=4000)의 x 1500~2400에 방 안쪽(-y)으로 열리는 문. 경첩은 x=1500, 안쪽 면 y=3950 */
  function withDoor(): Scene {
    const scene = add(room(), 'openings', {
      id: 'door', position: { wallId: 'w2', x: 1950, y: 4000 }, kind: 'door', width: 900, height: 2100, sillHeight: 0,
      // w2는 (4000,4000)에서 (0,4000)으로 가므로 왼쪽이 방 안(-y)이고 start 쪽이 x가 큰 쪽이다.
      swing: { hinge: 'end', side: 'right' },
    })
    return scene
  }

  it('여는 방향을 시험 장면에서 확인한다', () => {
    const scene = withDoor()
    // 열리는 쪽에 놓은 작은 상자가 부채꼴 안에서 걸린다.
    expect(conflictsOf(place(scene, 'p', box(200, 200, 500), { x: 1700, y: 3700 }))).toEqual(['door-swing p door'])
  })

  it('열리는 범위를 침범하면 알리고, 부채꼴 모서리 바깥은 알리지 않는다', () => {
    const scene = withDoor()
    // 경첩(1500, 3950)에서 반지름 900. 상자의 가장 가까운 모서리 (2300, 3250)까지는 1063이다.
    expect(findConflicts(place(scene, 'corner', box(200, 200, 800), { x: 2400, y: 3150 }))).toEqual([])
    // 모서리 (2100, 3450)까지 781
    expect(conflictsOf(place(scene, 'inside', box(200, 200, 800), { x: 2200, y: 3350 }))).toEqual(['door-swing inside door'])
    // 부채꼴의 경계(경첩에서 방 안쪽으로 뻗은 선)에 맞닿은 장
    expect(findConflicts(place(scene, 'beside', box(600, 400, 2000), { x: 1200, y: 3750 }))).toEqual([])
  })

  it('문보다 높이 달린 선반은 제외하고, 그 아래로 내려오면 알린다', () => {
    const scene = withDoor()
    expect(findConflicts(place(scene, 'shelf', box(800, 300, 200, { mount: 'wall' }), { x: 1950, y: 3800, elevation: 2100 }))).toEqual([])
    expect(conflictsOf(place(scene, 'shelf', box(800, 300, 200, { mount: 'wall' }), { x: 1950, y: 3800, elevation: 1900 }))).toEqual(['door-swing shelf door'])
  })

  it('문이 열리지 않는 쪽에서 문 자리를 막는 가구, 미닫이와 출입구를 막는 가구를 알린다', () => {
    // 방 밖(아래, y > 4050)에 둔 장. 문이 열리는 쪽이 아니다.
    let scene = add(withDoor(), 'walls', { id: 'outer', levelId: L, start: { x: 0, y: 5000 }, end: { x: 4000, y: 5000 }, thickness: 100 })
    expect(conflictsOf(place(scene, 'p', box(900, 400, 2000), { x: 1950, y: 4250 }))).toEqual(['opening p door'])
    expect(findConflicts(place(scene, 'p', box(900, 400, 2000), { x: 1950, y: 4600 }))).toEqual([])
    scene = add(room(), 'openings', {
      id: 'slide', position: { wallId: 'w1', x: 4000, y: 2000 }, kind: 'sliding-door', width: 1200, height: 2100, sillHeight: 0,
    })
    expect(conflictsOf(place(scene, 'p', box(1000, 400, 2000), { x: 3750, y: 2000, rotation: 90 }))).toEqual(['opening p slide'])
    // 문 옆 벽에 붙인 장은 막지 않는다.
    expect(findConflicts(place(scene, 'p', box(1000, 400, 2000), { x: 3750, y: 900, rotation: 90 }))).toEqual([])
  })

  it('창 앞의 낮은 가구는 알리지 않고, 창을 가리는 높은 가구는 알린다', () => {
    const scene = add(room(), 'openings', {
      id: 'win', position: { wallId: 'w3', x: 0, y: 2000 }, kind: 'window', width: 1500, height: 1200, sillHeight: 900,
    })
    expect(findConflicts(place(scene, 'low', box(1800, 900, 800), { x: 500, y: 2000, rotation: 270 }))).toEqual([])
    expect(conflictsOf(place(scene, 'tall', box(800, 400, 1800), { x: 250, y: 2000, rotation: 270 }))).toEqual(['opening tall win'])
  })

  it('validateScene이 문 문제를 경고로 알린다', () => {
    const scene = place(withDoor(), 'p', box(200, 200, 500), { x: 1700, y: 3700 })
    expect(validateScene(scene).filter((i) => i.code === 'DOOR_SWING_BLOCKED')).toEqual([
      { code: 'DOOR_SWING_BLOCKED', severity: 'warning', targets: [{ kind: 'placements', id: 'p' }, { kind: 'openings', id: 'door' }] },
    ])
  })
})

describe('예시 장면', () => {
  const newCodes = ['FURNITURE_COLLISION', 'FURNITURE_IN_WALL', 'VOID_OVERLAP', 'DOOR_SWING_BLOCKED', 'OPENING_OBSTRUCTED']

  it('fixtures/home에서 새 알림이 나오지 않는다', () => {
    expect(findConflicts(homeScene)).toEqual([])
    expect(validateScene(homeScene).filter((i) => newCodes.includes(i.code))).toEqual([])
  })

  /** 예시 집에 흔한 배치를 한 장면. 벽에 붙이고, 식탁 아래로 의자를 넣고, 깔개 위에 탁자를 두고, 책상 위에 선반을 단다. */
  function furnished(): Scene {
    let scene = homeScene
    const put = (id: string, item: FurnitureVersion, at: At) => { scene = place(scene, id, item, at) }
    // 거실(x 50~2620, y 50~3050). 왼쪽 벽에 창(y 590~2590, 높이 900부터)
    put('tv', box(1600, 400, 500), { x: 1300, y: 250 })
    put('sofa', box(2000, 900, 800), { x: 1400, y: 2600, rotation: 180 })
    put('rug', rug, { x: 1400, y: 1500 })
    put('coffee', box(1000, 500, 400), { x: 1400, y: 1500 })
    put('armchair', box(800, 800, 850), { x: 500, y: 1500, rotation: 270 })
    // 주방(x 2620~5220). 설비 앞에 식탁과 의자
    put('table', table, { x: 3900, y: 1700 })
    put('chair1', chair, { x: 3600, y: 2150, rotation: 180 })
    put('chair2', chair, { x: 4200, y: 2150, rotation: 180 })
    put('chair3', chair, { x: 3600, y: 1250 })
    put('chair4', chair, { x: 4200, y: 1250 })
    // 침실(x 50~3350, y 3150~6250). 머리를 왼쪽 벽에 붙인 침대와 협탁, 오른쪽 벽의 옷장
    put('bed', box(1600, 2100, 450, { parts: [
      { type: 'box', name: '매트리스', x: full, y: [edge(0, 50), edge(1)], z: [edge(0), edge(0, 450)] },
      { type: 'box', name: '머리판', x: full, y: [edge(0), edge(0, 50)], z: [edge(0), edge(1)] },
    ] }), { x: 1100, y: 4700, rotation: 270 })
    put('stand1', box(450, 400, 500), { x: 250, y: 3675, rotation: 270 })
    put('stand2', box(450, 400, 500), { x: 250, y: 5725, rotation: 270 })
    put('wardrobe', box(1200, 600, 2100), { x: 3050, y: 4900, rotation: 90 })
    // 방 3(x 5100~7450, y 2080~4740). 오른쪽 벽의 책상과 그 위 선반, 창 옆 책장
    put('desk', box(1200, 600, 720), { x: 7150, y: 3400, rotation: 90 })
    put('shelf', box(1000, 300, 400, { mount: 'wall' }), { x: 7300, y: 3400, rotation: 90, elevation: 1500 })
    put('desk-chair', chair, { x: 6550, y: 3400, rotation: 270 })
    put('bookshelf', box(400, 300, 1800), { x: 7230, y: 4590, rotation: 180 })
    return scene
  }

  it('흔한 방 배치에서 경고가 나오지 않는다', () => {
    const scene = furnished()
    expect(Object.keys(scene.placements)).toHaveLength(18)
    expect(findConflicts(scene)).toEqual([])
  })

  it('흔한 배치에서 옷장을 문 앞으로 옮기면 그것 하나만 알린다', () => {
    const scene = moved(furnished(), 'wardrobe', 0, -1300)
    expect(findConflicts(scene)).toEqual<Conflict[]>([
      { kind: 'door-swing', placementId: 'wardrobe', target: { kind: 'openings', id: 'door-bedroom' } },
    ])
  })
})

describe('부품 모양', () => {
  it('원기둥은 축 방향의 끝이 정확해 벽에 붙인 원탁이 충돌도 간격도 아니다', () => {
    const round = version('원탁', { width: 1000, depth: 1000, height: 720 }, {
      parts: [{ type: 'cylinder', x: full, y: full, z: [edge(0), edge(1)] }],
    })
    const scene = place(room(), 'round', round, { x: 2000, y: 550 })
    expect(findConflicts(scene)).toEqual([])
    expect(gapsOf(scene, 'round').back).toMatchObject({ distance: 0, overlap: false })
    // 원 위의 대각선 자리는 모서리보다 안쪽이라, 모퉁이에 맞닿은 상자에 닿지 않는다.
    const corner = place(scene, 'box', box(300, 300, 800), { x: 2000 + 500 + 150 - 100, y: 550 + 500 + 150 - 100 })
    expect(findConflicts(corner)).toEqual([])
  })
})
