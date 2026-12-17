import {
  DEFAULT_SNAP, TOLERANCE, addEntity, applyChanges, bodyOutline, createId, distance, distanceToSegment, emptyScene, invertChanges, levelOutlines,
  levelTopology, linesPushedTogether, openingSpan, parseScene, removeEntity, updateEntity, validateScene, type Change, type Point, type Scene,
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

  test('장면을 깨뜨리는 이동은 하지 않고 이유를 알린다', () => {
    const scene = placeOpening(box(), 'window', p(4000, 600))
    const id = wallId(scene, p(0, 0), p(4000, 0))
    const line: Target = { type: 'line', kind: 'walls', id }
    // 창이 벽 끝에 붙어 있어 조금도 옮길 수 없다.
    expect(dragEdit(context(scene, false), line, p(0, 0), p(0, 800)))
      .toMatchObject({ changes: [], problem: null, notice: '문이나 창이 벽 밖으로 나가게 됩니다. 더 옮길 수 없습니다.' })
    expect(dragEdit(context(scene, false), line, p(0, 0), p(0, 3000))).toMatchObject({ changes: [], notice: expect.stringContaining('더 옮길 수 없습니다.') })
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

// ── 벽 끌기 ──

type Spec = readonly [id: string, x1: number, y1: number, x2: number, y2: number, thickness?: number]
function build(walls: readonly Spec[], dividers: readonly Spec[] = [], rooms: readonly (readonly [string, number, number])[] = []): Scene {
  let s = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: levelId, name: '1층', elevation: 0, ceilingHeight: 2400 }))
  for (const [id, a, b, c, d, thickness = 100] of walls) s = applyChanges(s, addEntity(s, 'walls', { id, levelId, start: p(a, b), end: p(c, d), thickness }))
  for (const [id, a, b, c, d] of dividers) s = applyChanges(s, addEntity(s, 'dividers', { id, levelId, start: p(a, b), end: p(c, d) }))
  for (const [id, x, y] of rooms) s = applyChanges(s, addEntity(s, 'rooms', { id, levelId, name: id, type: 'other', anchor: p(x, y) }))
  return s
}
const ends = (scene: Scene, id: string) => {
  const { start, end } = scene.walls[id] ?? scene.dividers[id]!
  return [start.x, start.y, end.x, end.y]
}
const dragWall = (scene: Scene, id: string, x: number, y: number, snap = false, reach = 100) =>
  dragEdit(context(scene, snap, reach), { type: 'line', kind: 'walls', id }, p(0, 0), p(x, y))!

/** 같은 깊이의 방 둘을 하나씩 그린 집. 아래 바깥벽이 방마다 따로 있다. */
const PAIR: Spec[] = [
  ['lt', 0, 0, 5000, 0], ['m', 5000, 0, 5000, 4000], ['lb', 5000, 4000, 0, 4000], ['l', 0, 4000, 0, 0],
  ['bt', 5000, 0, 8000, 0], ['r', 8000, 0, 8000, 4000], ['bb', 8000, 4000, 5000, 4000],
]
const pair = build(PAIR, [], [['거실', 2500, 2000], ['침실', 6500, 2000]])

/** b를 위로 1mm만 옮기면 비스듬한 벽과 겹친 것으로 보이는 집 */
const SLIVER: Spec[] = [
  ['a', 0, 4000, 3000, 4000], ['b', 3000, 4000, 6000, 4000], ['r', 6000, 4000, 6000, 0], ['t', 6000, 0, 0, 0], ['l', 0, 0, 0, 4000],
  ['x', 3000, 4000, 0, 1500],
]

/** 벽이 처음 방향을 지키고, 이음매와 방이 그대로인지 본다. */
function expectIntact(before: Scene, after: Scene, moving: readonly string[], why: string) {
  for (const kind of ['walls', 'dividers'] as const) {
    for (const [id, old] of Object.entries(before[kind])) {
      const now = after[kind][id]!
      const u = { x: (old.end.x - old.start.x) / distance(old.start, old.end), y: (old.end.y - old.start.y) / distance(old.start, old.end) }
      const off = (q: Point) => (q.x - old.start.x) * -u.y + (q.y - old.start.y) * u.x
      // 좌표가 mm 정수라, 기울어진 짧은 벽은 늘어난 만큼 크게 벗어난 것처럼 보인다.
      const slack = u.x === 0 || u.y === 0 ? 0
        : 2 + 1.5 * (1 + Math.max(distance(now.start, old.start), distance(now.end, old.end)) / distance(old.start, old.end))
      expect(Math.abs(off(now.start) - off(now.end)), `${why} ${id} 기울어짐`).toBeLessThanOrEqual(slack)
      if (!moving.includes(id)) expect(Math.abs(off(now.start)), `${why} ${id} 밀림`).toBeLessThanOrEqual(slack)
      expect((now.end.x - now.start.x) * u.x + (now.end.y - now.start.y) * u.y, `${why} ${id} 뒤집힘`).toBeGreaterThan(0)
    }
  }
  const issues = (s: Scene) => validateScene(s).filter((i) => i.code !== 'OPENING_BLOCKED')
  expect(issues(after), why).toEqual(issues(before))
  expect(levelOutlines(after, levelId).faces.length, why).toBe(levelOutlines(before, levelId).faces.length)
  expect(Object.keys(after.rooms), why).toEqual(Object.keys(before.rooms))
}

/** 네모를 거듭 나눈 집. 벽은 한 번에 그은 것도, 방마다 나누어 그은 것도 있고, 두께가 제각각이다. */
function randomHouse(seed: number, degrees: number) {
  // 씨앗이 이웃하면 첫 값들이 비슷하므로 조금 돌리고 쓴다.
  const next = random(seed * 7919)
  for (let i = 0; i < 8; i++) next()
  const int = (a: number, b: number) => Math.round(a + next() * (b - a))
  const boxes: [number, number, number, number][] = [[0, 0, int(6000, 14000), int(6000, 12000)]]
  const [, , W, H] = boxes[0]!
  const spans: [number, number, number, number][] = [[0, 0, W, 0], [W, 0, W, H], [W, H, 0, H], [0, H, 0, 0]]
  for (let i = int(1, 6); i > 0; i--) {
    const at = int(0, boxes.length - 1)
    const [x, y, X, Y] = boxes[at]!
    const wide = X - x > Y - y
    if ((wide ? X - x : Y - y) < 2600) continue
    const m = wide ? int(x + 1200, X - 1200) : int(y + 1200, Y - 1200)
    spans.push(wide ? [m, y, m, Y] : [x, m, X, m])
    boxes.splice(at, 1, ...(wide ? [[x, y, m, Y], [m, y, X, Y]] : [[x, y, X, m], [x, m, X, Y]]) as typeof boxes)
  }
  const pieces = spans.flatMap(([x1, y1, x2, y2], span) => {
    const along = (x: number, y: number) => Math.abs(x1 === x2 ? y - y1 : x - x1)
    const cuts = spans.flatMap(([a, b, c, d]) => [[a, b], [c, d]] as const)
      .filter(([x, y]) => (x1 === x2 ? x === x1 && (y - y1) * (y - y2) < 0 : y === y1 && (x - x1) * (x - x2) < 0))
      .filter(() => next() < 0.6)
    // 가로지르는 벽이 없는 곳에서도 가끔 나눈다. 그런 벽은 함께 움직여야 한다.
    if (next() < 0.3) cuts.push([Math.round((x1 * 2 + x2) / 3), Math.round((y1 * 2 + y2) / 3)])
    const points = [[x1, y1] as const, ...cuts, [x2, y2] as const].sort((a, b) => along(...a) - along(...b))
      .filter((q, i, all) => i === 0 || along(...q) - along(...all[i - 1]!) > 100 || i === all.length - 1)
    // 안쪽 벽의 일부는 벽 없이 공간만 나누는 경계선이다.
    return points.slice(1).map((q, i) => ({ at: [...points[i]!, ...q] as const, open: span >= 4 && next() < 0.15 }))
  })
  const a = (degrees * Math.PI) / 180
  const turn = (x: number, y: number) => [Math.round(x * Math.cos(a) - y * Math.sin(a)), Math.round(x * Math.sin(a) + y * Math.cos(a))] as const
  const specs = pieces.map(({ at: [x1, y1, x2, y2], open }, i) => (
    { open, spec: [`w${i}`, ...turn(x1, y1), ...turn(x2, y2), [60, 100, 101, 150, 200][int(0, 4)]!] as Spec }))
  const [walls, dividers] = [false, true].map((open) => specs.filter((s) => s.open === open).map((s) => s.spec)) as [Spec[], Spec[]]
  const rooms = boxes.map(([x, y, X, Y], i) => [`r${i}`, ...turn((x + X) / 2, (y + Y) / 2)] as const)
  let scene = build(walls, dividers, rooms)
  for (const { id, start, end } of Object.values(scene.walls)) {
    if (distance(start, end) < 1500 || next() < 0.6) continue
    const added = placeOpeningEdit(context(scene, false), 'window', p((start.x + end.x) / 2, (start.y + end.y) / 2), `o-${id}`)
    if (!added.problem) scene = applyChanges(scene, added.changes)
  }
  return { scene, next, int }
}

describe('벽 끌기', () => {
  test('한 줄로 이어진 옆방의 벽은 곧게 남고, 사이 벽이 늘거나 남는다', () => {
    const out = dragWall(pair, 'lb', 30, 500)
    const after = apply(pair, out)
    expect([ends(after, 'lb'), ends(after, 'bb'), ends(after, 'm')]).toEqual([[5000, 4500, 0, 4500], ends(pair, 'bb'), [5000, 0, 5000, 4500]])
    expect(validateScene(after)).toEqual([])
    expect(out).toMatchObject({ notice: null, caption: '500mm 이동', moving: [{ kind: 'walls', id: 'lb' }] })
    const inward = apply(pair, dragWall(pair, 'lb', 0, -500))
    expect([ends(inward, 'lb'), ends(inward, 'bb'), ends(inward, 'm')]).toEqual([[5000, 3500, 0, 3500], ends(pair, 'bb'), ends(pair, 'm')])
  })

  test('가로지르는 벽이 없는 끝에서는 함께 움직이고, 무엇이 움직이는지 알린다', () => {
    const scene = build([['t1', 0, 0, 2000, 0], ['t2', 2000, 0, 5000, 0], ['r', 5000, 0, 5000, 3000], ['b', 5000, 3000, 0, 3000], ['l', 0, 3000, 0, 0]])
    const result = dragWall(scene, 't1', 0, -300)
    expect(result).toMatchObject({ caption: '이어진 벽 2개가 함께 300mm 이동', moving: [{ id: 't1' }, { id: 't2' }] })
    const after = apply(scene, result)
    expect([ends(after, 't1'), ends(after, 't2')]).toEqual([[0, -300, 2000, -300], [2000, -300, 5000, -300]])
    // 길이가 그대로인 옆 벽에는 길이를 쓰지 않는다.
    expect(result.measures.map((m) => m.text).sort()).toEqual(['2,000mm', '3,300mm', '3,300mm'])
    const open = build([['t', 0, 0, 6000, 0], ['b', 0, 3000, 6000, 3000], ['w', 3000, 0, 3000, 1500]], [['d', 3000, 1500, 3000, 3000]])
    const mixed = dragWall(open, 'w', 200, 0)
    expect(mixed.caption).toBe('이어진 벽 1개와 경계선 1개가 함께 200mm 이동')
    expect(ends(apply(open, mixed), 'd')).toEqual([3200, 1500, 3200, 3000])
  })

  test('벽과 나란히만 끌면 아무것도 바뀌지 않는다', () => {
    expect(dragWall(pair, 'lb', 700, 0)).toMatchObject({ changes: [], problem: null, notice: null })
  })

  test('더 갈 수 없으면 마지막으로 가능한 자리에 머물고, 더 끌어도 자리와 이유와 변경이 그대로다', () => {
    const scene = structuredClone(pair)
    const first = dragWall(scene, 'lb', 0, -3950)
    expect(first.notice).toBe('다른 벽이나 경계선에 걸립니다. 더 옮길 수 없습니다.')
    const after = apply(scene, first)
    // 맞은편 벽과 몸통이 닿기 직전이다.
    expect(after.walls.lb!.start.y).toBeGreaterThanOrEqual(100)
    expect(after.walls.lb!.start.y).toBeLessThanOrEqual(103)
    expectIntact(scene, after, ['lb'], '머문 자리')
    for (const y of [-3960, -4000, -4100, -9000, -3951]) {
      const result = dragWall(scene, 'lb', y / 7, y)
      expect(result.notice).toBe(first.notice)
      expect(result.changes).toBe(first.changes)
    }
    expect(dragWall(scene, 'lb', 0, -3000)).toMatchObject({ notice: null, caption: '3,000mm 이동' })
    // 처음부터 멀리 끌어도 같은 자리다.
    expect(dragWall(structuredClone(pair), 'lb', 0, -90000).changes).toEqual(first.changes)
  })

  test('막힌 이유를 벽의 id 없이 알린다', () => {
    const notice = (walls: Spec[], id: string, x: number, y: number, dividers: Spec[] = []) => dragWall(build(walls, dividers), id, x, y).notice
    expect(notice([...PAIR, ['stub', 2000, 4000, 2000, 3000]], 'lb', 0, -2000)).toContain('이어진 벽의 끝을 지나치게 됩니다.')
    expect(notice([['v', 0, 0, 0, 3000], ['h', 0, 1000, 2000, 1000]], 'h', 0, 2500)).toContain('이어진 벽의 끝을 지나치게 됩니다.')
    expect(notice([...PAIR, ['block', 5000, 4300, 9000, 4300]], 'lb', 0, 600)).toContain('따라 늘어나는 벽이 다른 벽에 부딪힙니다.')
    expect(notice([...PAIR, ['island', 1000, 4600, 3000, 4600]], 'lb', 0, 800)).toContain('다른 벽이나 경계선에 걸립니다.')
    expect(notice([['l', 0, 0, 1500, 3000], ['t', 1500, 3000, 2500, 3000], ['r', 2500, 3000, 4000, 0], ['b', 4000, 0, 0, 0]], 't', 0, 3000)).toContain('벽의 길이가 남지 않습니다.')
  })

  test('맞춘 자리에 놓을 수 없으면 맞추지 않은 자리에 놓는다', () => {
    // 맞은편 벽에서 150mm. 맞춤 거리 안이지만 겹쳐 놓을 수는 없다.
    const result = dragWall(pair, 'lb', 0, -3853, true, 160)
    expect(result.notice).toBeNull()
    expect(apply(pair, result).walls.lb!.start.y).toBe(150)
    // 격자에 맞춘 100mm에도 놓을 수 없으면 포인터를 그대로 따른다.
    const thick = build(PAIR.map((w): Spec => (w[0] === 'lt' ? ['lt', 0, 0, 5000, 0, 130] : w)))
    const exact = dragWall(thick, 'lb', 0, -3882, true, 160)
    expect([exact.notice, ends(apply(thick, exact), 'lb')]).toEqual([null, [5000, 118, 0, 118]])
    expect(dragWall(pair, 'lb', 0, 560, true)).toMatchObject({ caption: '550mm 이동' })
    // 옆방의 벽과 다시 나란해지는 자리
    const apart = apply(pair, dragWall(pair, 'lb', 0, 500))
    const back = dragWall(apart, 'lb', 0, -440, true)
    expect(back.guides).toHaveLength(1)
    expect(apply(apart, back).walls.lb).toMatchObject({ start: p(5000, 4000), end: p(0, 4000) })
  })

  test('아무것도 닿지 않은 벽은 어느 쪽으로든 옮기고, 다른 벽에 겹치는 자리에는 놓지 않는다', () => {
    const scene = build([['a', 0, 0, 3000, 0], ['b', 1000, 2000, 2000, 2000]])
    expect(ends(apply(scene, dragWall(scene, 'b', 700, -300)), 'b')).toEqual([1700, 1700, 2700, 1700])
    const near = dragWall(scene, 'b', 0, -1970, true)
    expect([near.notice, ends(apply(scene, near), 'b')]).toEqual([null, [1000, 30, 2000, 30]])
    const result = dragWall(scene, 'b', 0, -2000)
    expect(result.notice).toBe('다른 벽이나 경계선과 같은 자리에 겹칩니다. 가장 가까운 자리에 놓습니다.')
    expect(validateScene(apply(scene, result)).filter((i) => i.code !== 'OPEN_END')).toEqual([])
  })

  test('열린 끝을 다른 벽에 잇느라 벽이 기울거나, 옮기지 못하게 되지 않는다', () => {
    const inLine = build([['a', 0, 0, 3000, 0], ['b', 4000, 1000, 6000, 1000]])
    expect(ends(apply(inLine, dragWall(inLine, 'b', -960, -980)), 'b')).toEqual([3040, 20, 5040, 20])
    let scene = build([['v', 4000, 0, 4000, 3000], ['h', 1000, 1000, 3000, 1000]])
    // 벽까지 줄이면 끝에 붙은 창이 벽 밖으로 나간다.
    scene = applyChanges(scene, addEntity(scene, 'openings', {
      id: 'w', kind: 'window', position: { wallId: 'h', x: 2600, y: 1000 }, width: 800, height: 1200, sillHeight: 900,
    }))
    expect(dragWall(scene, 'h', 1040, 0).notice).toBeNull()
    expect(ends(apply(scene, dragWall(scene, 'h', 1040, 0)), 'h')).toEqual([2040, 1000, 4040, 1000])
    expect(ends(apply(scene, dragWall(scene, 'h', 960, 0)), 'h')).toEqual([1960, 1000, 4000, 1000])
  })

  test('비스듬한 벽이 이웃 벽을 뚫기 전에 멈춘다', () => {
    const scene = build([['t', 0, 0, 4000, 0], ['r', 4000, 0, 4000, 4000], ['b', 4000, 4000, 0, 4000], ['l', 0, 4000, 0, 0], ['x', 0, 0, 4000, 2500]])
    const result = dragWall(scene, 'r', 3000, 0)
    expect(result.notice).toBe('따라 늘어나는 벽이 다른 벽에 부딪힙니다. 더 옮길 수 없습니다.')
    const after = apply(scene, result)
    expect(after.walls.r!.start.x).toBeGreaterThan(6380)
    expect(after.walls.r!.start.x).toBeLessThanOrEqual(6403)
    expect(validateScene(after)).toEqual([])
    const open = build([['t', 0, 0, 4000, 0], ['r', 4000, 0, 4000, 4000], ['x', 0, 0, 4000, 2500]])
    expect(dragWall(open, 'r', 3000, 0).notice).toContain('이어진 벽의 끝을 지나치게 됩니다.')
  })

  test('비스듬한 벽의 끝이 함께 움직이는 옆 벽으로 옮겨 가도 멈추지 않는다', () => {
    const scene = build([['a', 0, 4000, 3000, 4000], ['b', 3000, 4000, 6000, 4000], ['r', 6000, 4000, 6000, 0], ['t', 6000, 0, 0, 0], ['l', 0, 0, 0, 4000], ['x', 0, 0, 2500, 4000]])
    const result = dragWall(scene, 'a', 0, 2000)
    expect([result.notice, result.problem]).toEqual([null, null])
    const after = apply(scene, result)
    expect([after.walls.a!.start.y, after.walls.x!.end]).toEqual([6000, { x: 3750, y: 6000 }])
  })

  test('1mm만 안 되는 자리를 밟아도 그 너머로 갈 수 있다', () => {
    const scene = build(SLIVER)
    const small = dragWall(scene, 'b', 0, -1)
    expect(small).toMatchObject({ changes: [], notice: '다른 벽이나 경계선과 같은 자리에 겹칩니다. 가장 가까운 자리에 놓습니다.' })
    expect(dragWall(scene, 'b', 0, -10)).toMatchObject({ notice: null, caption: '10mm 이동' })
    expect(apply(scene, dragWall(scene, 'b', 0, -1000)).walls.b!.start.y).toBe(3000)
  })

  test('기울어진 벽을 조금씩 끌어도 한 번에 끈 것과 같은 자리에 간다', () => {
    for (let degrees = 1; degrees <= 44; degrees += 3) {
      const a = (degrees * Math.PI) / 180
      const turn = (x: number, y: number) => [Math.round(x * Math.cos(a) - y * Math.sin(a)), Math.round(x * Math.sin(a) + y * Math.cos(a))] as const
      const corners = [turn(0, 0), turn(5000, 0), turn(5000, 4000), turn(0, 4000)]
      let scene = build(corners.map((c, i): Spec => [`w${i}`, ...c, ...corners[(i + 1) % 4]!]))
      scene = placeOpening(scene, 'window', p(...turn(60, 0)))
      for (const step of [5, 7]) {
        for (let size = step; size <= 1500; size += step) {
          const { start } = apply(scene, dragWall(scene, 'w0', -Math.sin(a) * size, Math.cos(a) * size)).walls.w0!
          expect(Math.abs(distance(start, scene.walls.w0!.start) - size), `${degrees}도 ${size}mm`).toBeLessThanOrEqual(5)
        }
      }
    }
  })

  test('모서리를 끌면 벽을 일부러 비스듬하게 만들 수 있다', () => {
    const after = apply(pair, dragEdit(context(pair, false), { type: 'corner', kind: 'walls', id: 'r', end: 'end' }, p(0, 0), p(600, 400)))
    expect([ends(after, 'r'), ends(after, 'bb')]).toEqual([[8000, 0, 8600, 4400], [8600, 4400, 5000, 4000]])
  })

  test.each([['수평·수직', 0], ['기울어진', 17], ['거의 수평인', 0.4]])('무작위 %s 집에서 벽을 끌어도 벽이 곧고 이음매와 방이 남으며, 미리 본 대로 놓이고 되돌아간다', (_, degrees) => {
    let [moved, stopped, together] = [0, 0, 0]
    for (let seed = 1; seed <= 40; seed++) {
      const { scene, next, int } = randomHouse(seed, degrees)
      // 돌리면서 좌표를 맞추다가 처음부터 어긋난 집은 비교할 수 없다.
      if (validateScene(scene).length > 0) continue
      const ids = Object.keys(scene.walls)
      const id = ids[int(0, ids.length - 1)]!
      const { start, end } = scene.walls[id]!
      const run = linesPushedTogether(scene, [{ kind: 'walls', id }]).map((l) => l.id)
      const u = p((end.x - start.x) / distance(start, end), (end.y - start.y) / distance(start, end))
      const goal = (next() < 0.5 ? -1 : 1) * [int(1, 60), int(60, 900), int(900, 12000)][int(0, 2)]!
      const side = int(-800, 800)
      const snap = next() < 0.5
      let stop: Edit | null = null
      // 차츰 멀리 끈 다음, 이리저리 돌아다니다가 여섯째 자리로 돌아온다.
      for (const step of [1, 2, 3, 4, 5, 6, 7, 8, ...Array.from({ length: 6 }, () => int(-60, 80) / 10), 6]) {
        const t = step / 6
        const result = dragWall(scene, id, (-u.y * goal + u.x * side) * t, (u.x * goal + u.y * side) * t, snap, 60)
        const why = `seed ${seed} ${id} ${goal} ${step}`
        expect(result.problem, why).toBeNull()
        expect(result.moving.map((l) => l.id), why).toEqual(run)
        // 앞서 어디를 거쳐 왔는지와 관계없이, 처음 보는 장면에서 한 번에 끈 것과 같다.
        const fresh = dragWall({ ...scene }, id, (-u.y * goal + u.x * side) * t, (u.x * goal + u.y * side) * t, snap, 60)
        expect([result.changes, result.notice], why).toEqual([fresh.changes, fresh.notice])
        const after = applyChanges(scene, result.changes)
        parseScene(after)
        expectIntact(scene, after, run, why)
        expect(applyChanges(after, invertChanges(scene, result.changes)), why).toEqual(scene)
        // 막힌 자리에서 더 끌어도 벽이 흔들리지 않는다.
        if (stop && step > 6) expect(result.changes, why).toEqual(stop.changes)
        if (result.notice?.includes('더 옮길 수') && step === 6) stop = result
        if (!result.notice && result.changes.length > 0) moved += 1
      }
      if (stop) stopped += 1
      if (run.length > 1) together += 1
    }
    expect([moved > 200, stopped > 2, together > 4], `${moved} ${stopped} ${together}`).toEqual([true, true, true])
  }, 60_000)

  test('닿아 있던 끝은 끈 뒤에도 어떤 벽에 닿아 있다', () => {
    for (const id of Object.keys(homeScene.walls)) {
      for (const delta of [p(250, 250), p(-900, -900)]) {
        const after = apply(homeScene, dragWall(homeScene, id, delta.x, delta.y))
        const all = Object.values(after.walls)
        for (const w of all) for (const q of [w.start, w.end]) expect(all.some((o) => o !== w && distanceToSegment(q, o) <= TOLERANCE), `${id} ${w.id}`).toBe(true)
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
