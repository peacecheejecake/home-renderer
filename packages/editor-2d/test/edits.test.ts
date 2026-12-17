import {
  DEFAULT_SNAP, addEntity, applyChanges, bodyOutline, createId, distance, emptyScene, invertChanges, levelTopology,
  openingSpan, parseScene, removeEntity, updateEntity, validateScene, type Change, type Point, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, test } from 'vitest'
import { openingCatalog, withParticle, type OpeningKind } from '../src/edit/catalog.ts'
import {
  attachFixtureEdit, dragEdit, drawEdit, flipDoorEdit, placeFixtureEdit, placeOpeningEdit, removeEdit, scaleEdit,
  type DrawInput, type Edit, type EditContext, type Target,
} from '../src/edit/edits.ts'
import { parseLength } from '../src/edit/Panel.tsx'

const levelId = 'level-1'
const p = (x: number, y: number): Point => ({ x, y })
const context = (scene: Scene, snap = true, reach = 100): EditContext =>
  ({ scene, levelId, reach, snap: { ...DEFAULT_SNAP, enabled: snap } })
const apply = (scene: Scene, result: Edit | null) => {
  expect(result?.problem ?? null).toBeNull()
  return applyChanges(scene, result!.changes)
}
const errors = (scene: Scene) => validateScene(scene).filter((i) => i.code !== 'OPEN_END').map((i) => i.code)
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}

const draw = (scene: Scene, input: Partial<DrawInput>, snap = true) => drawEdit(context(scene, snap), {
  kind: 'walls', thickness: 100, anchor: null, start: null, previous: null, raw: p(0, 0), length: null, ...input,
})
function box(): Scene {
  let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400 }))
  const points = [p(0, 0), p(4000, 0), p(4000, 3000), p(0, 3000), p(0, 0)]
  points.slice(1).forEach((raw, i) => { scene = apply(scene, draw(scene, { anchor: points[i]!, raw })) })
  return scene
}
const wallId = (scene: Scene, a: Point, b: Point) => Object.values(scene.walls).find((w) =>
  [a, b].every((q) => distance(w.start, q) === 0 || distance(w.end, q) === 0))!.id
const placeOpening = (scene: Scene, kind: OpeningKind, at: Point, id: string = kind) =>
  apply(scene, placeOpeningEdit(context(scene), kind, at, id))

describe('그리기', () => {
  test('입력한 길이가 방향을 지키며 그대로 적용된다', () => {
    const scene = box()
    const result = draw(scene, { anchor: p(4000, 0), raw: p(5000, 30), length: 2345 })
    expect(result.point).toEqual(p(6345, 0))
    const diagonal = draw(scene, { anchor: p(5000, 5000), raw: p(6000, 6000), length: 1000 })
    expect(distance(p(5000, 5000), diagonal.point)).toBeCloseTo(1000, 0)
  })

  test('맞춤을 꺼도 벽의 두께 안에서 끝나면 이어져 방이 나뉜다', () => {
    const scene = box()
    const first = draw(scene, { raw: p(1503, 38) }, false)
    expect(first.point).toEqual(p(1503, 0))
    const result = draw(scene, { anchor: first.point, raw: p(1503, 2961) }, false)
    expect(result.point).toEqual(p(1503, 3000))
    const split = apply(scene, result)
    expect(levelTopology(split, levelId).faces).toHaveLength(2)
    expect(Object.keys(split.rooms)).toHaveLength(2)
    expect(validateScene(split)).toEqual([])
  })

  test('맞춤을 꺼도 시작점 가까이로 돌아오면 닫힌다', () => {
    const start = p(5000, 5000)
    expect(draw(box(), { anchor: p(5000, 8000), start, raw: p(5030, 4980) }, false)).toMatchObject({ point: start, closes: true })
    expect(draw(box(), { anchor: p(5000, 8000), start, raw: p(5100, 4980) }, false).closes).toBe(false)
  })

  test('겹친 자리와 길이 0은 만들지 않고 이유나 사실을 알린다', () => {
    const scene = box()
    expect(draw(scene, { anchor: p(0, 0), raw: p(4000, 0) })).toMatchObject({ covered: true, changes: [], problem: null })
    expect(draw(scene, { anchor: p(1000, 1000), raw: p(1000, 1000) }, false)).toMatchObject({ changes: [], problem: '선의 길이가 0이 됩니다.' })
    expect(draw(scene, { anchor: p(0, 0), raw: p(9_000_000, 0), length: 10_000_000 }).problem).toBeNull()
    expect(draw(scene, { anchor: p(4000, 0), raw: p(5000, 0), length: 10_000_000 }).problem).toMatch('범위')
  })
})

describe('길이의 기준', () => {
  test('안목 기준으로 입력하면 방 안쪽 치수가 그대로 나온다', () => {
    // 안쪽이 2900 x 4000인 방을 시계 방향과 반시계 방향으로 그린다.
    for (const flip of [1, -1]) {
      let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400 }))
      const path = [p(0, 0)]
      for (const [dx, dy, length] of [[1, 0, 2900], [0, flip, 4000], [-1, 0, 2900], [0, -flip, 4000]] as const) {
        const anchor = path.at(-1)!
        const result = draw(scene, {
          anchor, raw: p(anchor.x + dx * 1000, anchor.y + dy * 1000), length, basis: 'inner', path, start: path.length > 2 ? path[0]! : null,
        }, false)
        expect(result.caption).toContain(`${length.toLocaleString('ko-KR')}mm`)
        scene = apply(scene, result)
        path.push(result.point)
      }
      expect(path.at(-1)).toEqual(p(0, 0))
      const [face] = levelTopology(scene, levelId).faces
      expect(face!.area).toBeCloseTo(2900 * 4000, 0)
    }
  })

  test('오목한 모서리를 지나도 방 안쪽 면을 유지한다', () => {
    let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400 }))
    const path = [p(0, 0)]
    for (const [dx, dy, length] of [[1, 0, 5000], [0, 1, 2000], [-1, 0, 2000], [0, 1, 1500]] as const) {
      const anchor = path.at(-1)!
      const result = draw(scene, { anchor, raw: p(anchor.x + dx * 900, anchor.y + dy * 900), length, basis: 'inner', path }, false)
      scene = apply(scene, result)
      path.push(result.point)
    }
    // 넷째 벽은 오목한 모서리에서 시작하므로 안쪽 면이 중심선의 시작점보다 두께의 절반만큼 먼저 시작한다.
    expect(path).toEqual([p(0, 0), p(5100, 0), p(5100, 2100), p(3000, 2100), p(3000, 3600)])
  })

  test('면을 직접 고를 수 있고, 좌우가 다르면 어느 면인지 쓴다', () => {
    const scene = box()
    const input = { anchor: p(4000, 3000), raw: p(4000, 5000), length: 2000 } as const
    const left = draw(scene, { ...input, basis: 'left' }, false)
    const right = draw(scene, { ...input, basis: 'right' }, false)
    // 아래로 그리므로 왼쪽 면은 화면의 오른쪽이다. 그쪽에는 벽이 없고 위로 이어진 벽과 나란하다.
    expect([left.point, right.point]).toEqual([p(4000, 5050), p(4000, 5100)])
    expect(left.caption).toBe('안목 오른쪽 면 2,000mm, 각도 90°')
    expect(right.caption).toBe('안목 왼쪽 면 2,000mm, 각도 90°')
    expect(right.lengths).toBe('중심선 2,100mm · 안목 왼쪽 면 2,000mm (열린 끝은 100mm 벽으로 계산)')
    expect(right.summary).toBe('중심선 2,100mm · 안목 왼쪽 면 2,000mm, 오른쪽 면 2,050mm (열린 끝은 100mm 벽으로 계산)')
    const plain = draw(scene, { ...input }, false)
    expect(plain.caption).toBe('길이 2,000mm, 각도 90°')
    expect(plain.measures[0]!.note).toBe('중심선')
    expect(draw(scene, { ...input, kind: 'dividers', basis: 'left' }, false)).toMatchObject({ point: p(4000, 5000), lengths: null })
  })
})

describe('벽 이어짐', () => {
  const broken = () => {
    let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400 }))
    for (const [a, b] of [[p(0, 40), p(0, 3000)], [p(0, 3000), p(4000, 3000)], [p(4000, 3000), p(4000, -45)]] as const) {
      scene = apply(scene, draw(scene, { anchor: a, raw: b }, false))
    }
    return scene
  }
  test('새 벽의 두께 안에 있던 열린 끝이 이어져 방이 닫히고 한 번에 되돌아간다', () => {
    const scene = broken()
    const result = draw(scene, { anchor: p(-1000, 0), raw: p(5000, 0) }, false)
    const closed = apply(scene, result)
    expect(Object.keys(closed.rooms)).toHaveLength(1)
    expect(validateScene(closed).map((i) => i.code)).toEqual(['OPEN_END', 'OPEN_END'])
    expect(applyChanges(closed, invertChanges(scene, result.changes))).toEqual(scene)
  })

  test('이으면 문제가 생기는 끝은 두고 벽은 그린다', () => {
    let scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400 }))
    // 위아래 벽이 일직선으로 조금 떨어져 있어, 아래 벽을 새 벽까지 늘이면 위 벽과 겹친다.
    for (const [id, a, b] of [['down', p(1000, 45), p(1000, 3000)], ['up', p(1000, 20), p(1000, -2000)]] as const) {
      scene = applyChanges(scene, addEntity(scene, 'walls', { id, levelId, start: a, end: b, thickness: 100 }))
    }
    const after = apply(scene, draw(scene, { anchor: p(0, 0), raw: p(4000, 0) }, false))
    expect(Object.keys(after.walls)).toHaveLength(3)
    expect(after.walls).toMatchObject(scene.walls)
  })

  test('가로지르는 벽은 알리기만 하고 그리는 것을 막지 않는다', () => {
    const scene = placeOpening(box(), 'door', p(2000, 0))
    const result = draw(scene, { anchor: p(2000, 3000), raw: p(2000, 0) }, false)
    expect(errors(apply(scene, result))).toEqual(['OPENING_BLOCKED'])
  })
})

describe('옮기기', () => {
  test('이어진 벽은 수직으로만 움직이고, 이웃 벽이 늘어난다', () => {
    const scene = box()
    const id = wallId(scene, p(0, 0), p(4000, 0))
    const moved = apply(scene, dragEdit(context(scene, false), { type: 'line', kind: 'walls', id }, p(0, 0), p(300, -500)))
    expect([moved.walls[id]!.start, moved.walls[id]!.end]).toEqual([p(0, -500), p(4000, -500)])
    expect(levelTopology(moved, levelId).faces).toHaveLength(1)
    expect(errors(moved)).toEqual([])
  })

  test('장면을 깨뜨리는 이동은 이유를 알리고 변경을 내지 않는다', () => {
    const scene = placeOpening(box(), 'window', p(4000, 600))
    const id = wallId(scene, p(0, 0), p(4000, 0))
    const line: Target = { type: 'line', kind: 'walls', id }
    expect(dragEdit(context(scene, false), line, p(0, 0), p(0, 800))).toMatchObject({ changes: [], problem: '문이나 창이 벽 밖으로 나가게 됩니다.' })
    expect(dragEdit(context(scene, false), line, p(0, 0), p(0, 3000))!.problem).toBeTruthy()
    const corner: Target = { type: 'corner', kind: 'walls', id, end: scene.walls[id]!.start.x === 0 ? 'start' : 'end' }
    expect(dragEdit(context(scene), corner, p(0, 0), p(4000, 0))!.problem).toBeTruthy()
  })

  test('전부터 있던 문제는 다른 곳을 고치는 것을 막지 않는다', () => {
    let scene = placeOpening(box(), 'window', p(4000, 1500))
    const wall = scene.openings.window!.position.wallId
    scene = applyChanges(scene, [
      { type: 'patch', kind: 'openings', id: 'window', set: { position: { wallId: wall, x: 4000, y: 9000 } }, unset: [] },
    ])
    expect(errors(scene)).toEqual(['OPENING_OUTSIDE_WALL'])
    const id = wallId(scene, p(0, 0), p(0, 3000))
    const result = dragEdit(context(scene, false), { type: 'line', kind: 'walls', id }, p(0, 0), p(-500, 0))!
    expect(result.problem).toBeNull()
    expect(result.changes.length).toBeGreaterThan(0)
  })

  test('맞춤을 꺼도 끌어 놓은 끝이 벽의 두께 안이면 이어진다', () => {
    let scene = box()
    scene = apply(scene, draw(scene, { anchor: p(1000, 1000), raw: p(3000, 1000) }, false))
    const id = wallId(scene, p(1000, 1000), p(3000, 1000))
    const end = (scene: Scene) => Math.max(scene.walls[id]!.start.x, scene.walls[id]!.end.x)
    const which = scene.walls[id]!.end.x === 3000 ? 'end' : 'start'
    const corner = apply(scene, dragEdit(context(scene, false), { type: 'corner', kind: 'walls', id, end: which }, p(0, 0), p(970, 0)))
    expect(end(corner)).toBe(4000)
    const moved = apply(scene, dragEdit(context(scene, false), { type: 'line', kind: 'walls', id }, p(0, 0), p(965, 130)))
    expect(end(moved)).toBe(4000)
    expect(validateScene(moved).filter((i) => i.code === 'OPEN_END')).toHaveLength(1)
  })

  test('한쪽만 이어진 벽을 옮겨도 열린 끝이 다른 벽의 두께 안에 들어가면 이어진다', () => {
    let scene = box()
    // 기울어진 벽의 중간에서 나와 오른쪽 벽 바로 앞에서 끝나는 벽
    scene = apply(scene, draw(scene, { anchor: p(2000, 0), raw: p(3500, 3000) }, false))
    scene = apply(scene, draw(scene, { anchor: p(3000, 2000), raw: p(3940, 1500) }, false))
    const id = wallId(scene, p(3000, 2000), p(3940, 1500))
    const moved = apply(scene, dragEdit(context(scene, false), { type: 'line', kind: 'walls', id }, p(0, 0), p(30, 60)))
    expect(validateScene(moved)).toEqual([])
  })

  test('경계선의 끝을 끌 때 벽 모서리는 따라오지 않는다', () => {
    let scene = box()
    scene = apply(scene, draw(scene, { kind: 'dividers', anchor: p(0, 0), raw: p(4000, 3000) }))
    const [divider] = Object.values(scene.dividers)
    const end = divider!.start.x === 0 ? 'start' : 'end'
    const moved = apply(scene, dragEdit(context(scene), { type: 'corner', kind: 'dividers', id: divider!.id, end }, p(0, 0), p(1000, 0)))
    expect(moved.dividers[divider!.id]![end]).toEqual(p(1000, 0))
    expect(moved.walls).toEqual(scene.walls)
  })

  test('집 장면에서 아무 요소나 아무렇게나 끌어도 새 문제가 생기지 않고 그대로 되돌아간다', () => {
    const next = random(5)
    const pick = <T,>(items: T[]) => items[Math.floor(next() * items.length)]!
    const known = new Set(validateScene(homeScene).map((i) => JSON.stringify(i)))
    let scene = homeScene
    let applied = 0
    for (let i = 0; i < 250; i++) {
      const end = pick(['start', 'end'] as const)
      const wall = pick(Object.keys(scene.walls))
      const fixture = pick(Object.keys(scene.fixtures))
      const opening = pick(Object.keys(scene.openings))
      const target = pick(([
        { type: 'line', kind: 'walls', id: wall }, { type: 'corner', kind: 'walls', id: wall, end },
        { type: 'line', kind: 'dividers', id: 'divider-living-kitchen' }, { type: 'corner', kind: 'dividers', id: 'divider-living-kitchen', end },
        { type: 'opening', id: opening }, { type: 'opening-end', id: opening, end }, { type: 'fixture', id: fixture },
        { type: 'fixture-side', id: fixture, side: pick(['left', 'right', 'front', 'back'] as const) }, { type: 'fixture-rotate', id: fixture },
      ] as Target[]).filter((t) => t.type !== 'line' && t.type !== 'corner' || t.kind === 'walls' || 'divider-living-kitchen' in scene.dividers))
      const from = p(next() * 7000, next() * 6000)
      const result = dragEdit(context(scene, next() < 0.7), target, from, p(from.x + (next() - 0.5) * 900, from.y + (next() - 0.5) * 900))!
      if (result.problem) {
        expect(result.changes).toEqual([])
        continue
      }
      const after = applyChanges(scene, result.changes)
      expect(applyChanges(after, invertChanges(scene, result.changes))).toEqual(scene)
      parseScene(JSON.parse(JSON.stringify(after)))
      // 문·창을 가로지르는 벽은 알리기만 하고 편집을 막지 않는다.
      const bad = validateScene(after)
        .filter((issue) => !['OPEN_END', 'OPENING_BLOCKED'].includes(issue.code) && !known.has(JSON.stringify(issue)))
      expect(bad, JSON.stringify(target)).toEqual([])
      if (result.changes.length > 0) applied += 1
      scene = after
    }
    expect(applied).toBeGreaterThan(100)
  })

  test('없는 요소를 끌면 null이다', () => {
    const ctx = context(box())
    for (const target of [
      { type: 'line', kind: 'walls', id: 'x' }, { type: 'corner', kind: 'walls', id: 'x', end: 'start' }, { type: 'opening', id: 'x' },
      { type: 'opening-end', id: 'x', end: 'end' }, { type: 'fixture', id: 'x' }, { type: 'fixture-side', id: 'x', side: 'left' },
      { type: 'fixture-rotate', id: 'x' }, { type: 'underlay' },
    ] as Target[]) expect(dragEdit(ctx, target, p(0, 0), p(100, 100))).toBeNull()
  })

  test('제자리에 놓으면 변경이 없다. AI가 정한 값이 사용자 값으로 바뀌지 않는다', () => {
    for (const snap of [true, false]) {
      for (const id of Object.keys(homeScene.openings)) {
        for (const target of [{ type: 'opening', id }, { type: 'opening-end', id, end: 'start' }, { type: 'opening-end', id, end: 'end' }] as Target[]) {
          expect(dragEdit(context(homeScene, snap, 1), target, p(0, 0), p(0, 0))!.changes, id).toEqual([])
        }
      }
      for (const id of Object.keys(homeScene.fixtures)) {
        for (const target of [{ type: 'fixture', id }, { type: 'fixture-side', id, side: 'left' }, { type: 'fixture-rotate', id }] as Target[]) {
          expect(dragEdit(context(homeScene, snap, 1), target, p(0, 0), p(0, 0))!.changes, id).toEqual([])
        }
      }
    }
  })
})

describe('문·창', () => {
  test('벽 끝과 다른 문·창에서 멈추고, 누른 쪽으로 열린다', () => {
    let scene = placeOpening(box(), 'door', p(1000, 40))
    const wall = scene.walls[scene.openings.door!.position.wallId]!
    const inside = (scene: Scene) => Object.values(scene.openings).map((o) => openingSpan(wall, o)).sort((a, b) => a.offset - b.offset)
    expect(scene.openings.door!.swing!.side).toBe(wall.start.x === 0 ? 'right' : 'left')
    scene = placeOpening(scene, 'window', p(1200, 0))
    const [a, b] = inside(scene)
    expect(b!.offset).toBeGreaterThanOrEqual(a!.offset + a!.width)
    scene = apply(scene, dragEdit(context(scene), { type: 'opening', id: 'window' }, p(0, 0), p(9000, 0)))
    expect(inside(scene).at(-1)!.offset + 1500).toBe(4000)
    scene = apply(scene, dragEdit(context(scene), { type: 'opening-end', id: 'window', end: 'start' }, p(0, 0), p(-9000, 0)))
    const [door, window] = inside(scene)
    expect(window!.offset).toBe(door!.offset + door!.width)
    expect(errors(scene)).toEqual([])
  })

  test('벽에서 멀거나 자리가 없으면 놓지 않고, 낮은 벽에서는 높이를 줄인다', () => {
    let scene = box()
    expect(placeOpeningEdit(context(scene), 'door', p(2000, 1500), 'x').problem).toMatch('벽 위에')
    const wall = wallId(scene, p(0, 0), p(4000, 0))
    scene = applyChanges(scene, updateEntity(scene, 'walls', wall, { height: 1500 }))
    for (let i = 0; i < 5; i++) {
      const result = placeOpeningEdit(context(scene), 'window', p(2000, 0), `w${i}`)
      if (result.problem) break
      scene = applyChanges(scene, result.changes)
    }
    expect(errors(scene)).toEqual([])
    expect(placeOpeningEdit(context(scene), 'window', p(2000, 0), 'last').problem).toMatch('자리가 없')
  })

  test('경첩과 여는 쪽을 바꾼다', () => {
    const scene = placeOpening(box(), 'door', p(1000, 40))
    const { hinge, side } = scene.openings.door!.swing!
    expect(apply(scene, flipDoorEdit(scene, 'door', 'hinge')).openings.door!.swing).toEqual({ hinge: hinge === 'start' ? 'end' : 'start', side })
    expect(apply(scene, flipDoorEdit(scene, 'door', 'side')).openings.door!.swing).toEqual({ hinge, side: side === 'left' ? 'right' : 'left' })
  })
})

describe('설비', () => {
  test('벽에 붙고, 한쪽 크기를 바꾸면 반대쪽은 제자리다', () => {
    let scene = box()
    scene = apply(scene, placeFixtureEdit(context(scene), 'washbasin', p(3900, 1500), 'f'))
    expect(scene.fixtures.f).toMatchObject({ rotation: 90, position: { x: 4000 - 50 - 240, y: 1500 } })
    const before = bodyOutline(scene.fixtures.f!).map((q) => q.x)
    scene = apply(scene, dragEdit(context(scene, false), { type: 'fixture-side', id: 'f', side: 'front' }, p(0, 0), p(-120, 0)))
    expect(scene.fixtures.f!.size.depth).toBe(600)
    expect(Math.max(...bodyOutline(scene.fixtures.f!).map((q) => q.x))).toBe(Math.max(...before))
    scene = apply(scene, dragEdit(context(scene), { type: 'fixture', id: 'f' }, p(0, 0), p(-1500, 200)))
    scene = apply(scene, dragEdit(context(scene), { type: 'fixture-rotate', id: 'f' }, p(0, 0), p(0, 0)))
    scene = apply(scene, attachFixtureEdit(scene, 'f'))
    expect(Math.min(...bodyOutline(scene.fixtures.f!).map((q) => Math.min(q.x - 50, 3950 - q.x, q.y - 50, 2950 - q.y)))).toBeCloseTo(0, 6)
  })

  test('돌릴 때는 15도에 맞고, 맞춤을 끄면 1도씩 돈다', () => {
    const scene = apply(box(), placeFixtureEdit(context(box()), 'other', p(2000, 1500), 'f'))
    const turn = (snap: boolean) => apply(scene, dragEdit(context(scene, snap), { type: 'fixture-rotate', id: 'f' }, p(2000, 2500), p(1000, 1520))).fixtures.f!.rotation
    expect(turn(true)).toBe(90)
    expect(turn(false)).toBe(89)
  })
})

describe('배경과 삭제', () => {
  const underlay = { imageId: 'i', width: 800, height: 600, position: p(0, 0), mmPerPixel: 10 }

  test('축척은 첫 점을 제자리에 두고 벽을 바꾸지 않는다', () => {
    const base = box()
    const scene = applyChanges(base, updateEntity(base, 'levels', levelId, { underlay }))
    const scaled = apply(scene, scaleEdit(scene, levelId, p(100, 100), p(500, 100), 6000))
    expect(scaled.levels[levelId]!.underlay).toEqual({ ...underlay, mmPerPixel: 15, position: p(-500, -500) })
    expect(scaled.walls).toBe(scene.walls)
    expect(scaleEdit(scene, levelId, p(1, 1), p(1, 1), 100).problem).toBeTruthy()
    expect(scaleEdit(base, levelId, p(1, 1), p(2, 1), 100).problem).toMatch('배경')
    const moved = apply(scene, dragEdit(context(scene), { type: 'underlay' }, p(0, 0), p(33.4, -7.2)))
    expect(moved.levels[levelId]!.underlay!.position).toEqual(p(33, -7))
  })

  test('벽을 지우면 문·창도 지우고 개수와 방에 생긴 일을 알린다', () => {
    let scene = box()
    scene = apply(scene, draw(scene, { anchor: p(2000, 0), raw: p(2000, 3000) }))
    scene = placeOpening(scene, 'door', p(2000, 1500))
    const result = removeEdit(scene, { kind: 'walls', id: scene.openings.door!.position.wallId }, '벽')!
    expect(result.caption).toMatch(/^벽과 딸린 문·창 1개를 지웠습니다\. 한 공간이 된 방: 방 \d, 방 \d/)
    const after = applyChanges(scene, result.changes)
    expect(after.openings).toEqual({})
    expect(applyChanges(after, invertChanges(scene, result.changes))).toEqual(scene)
    const outer = removeEdit(box(), { kind: 'walls', id: 'x' }, '벽')
    expect(outer).toBeNull()
    expect(removeEdit(scene, { kind: 'levels', id: levelId }, '층')).toBeNull()
  })

  test('방을 지워도 다시 만들어지지 않는다', () => {
    const scene = box()
    const [room] = Object.keys(scene.rooms)
    expect(removeEdit(scene, { kind: 'rooms', id: room! }, '방 1')!.changes).toEqual(removeEntity(scene, 'rooms', room!))
  })
})

test('길이 입력은 쉼표와 단위를 받고 잘못된 값은 거른다', () => {
  expect(['3000', '3,000', ' 3000 mm', '12.5'].map(parseLength)).toEqual([3000, 3000, 3000, 12.5])
  expect(['', '0', '-5', '3m', '1e3', '99999999', '1.2.3'].map(parseLength)).toEqual(Array(7).fill(null))
})

test('조사를 받침에 맞춘다', () => {
  expect([withParticle('문', '을', '를'), withParticle('개구부', '을', '를'), withParticle('TV', '을', '를')]).toEqual(['문을', '개구부를', 'TV을(를)'])
  expect(Object.keys(openingCatalog)).toHaveLength(4)
  expect(createId()).not.toBe(createId())
})

test('변경 목록은 JSON으로 그대로 전송할 수 있다', () => {
  const scene = box()
  const changes: Change[] = draw(scene, { anchor: p(1000, 0), raw: p(1000, 3000) }).changes
  expect(applyChanges(scene, JSON.parse(JSON.stringify(changes)))).toEqual(applyChanges(scene, changes))
})
