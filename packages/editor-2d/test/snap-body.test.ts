import {
  DEFAULT_SNAP, applyChanges, attachToWall, boxVersion, placeFurniture, snapBody, type Point, type Scene, type SnapSettings,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, test } from 'vitest'
import { fixtureCatalog, type FixtureKind } from '../src/edit/catalog.ts'
import { dragEdit, placeFixtureEdit, sideDirection, type EditContext } from '../src/edit/edits.ts'

/**
 * 평면도 편집이 scene-core의 snapBody(M2-3)를 그대로 쓰는지 확인한다.
 * 설비는 벽 가운데에 맞추지 않아 이 패키지에 있던 맞춤과 결과가 같고, 가구는 벽 가운데에도 맞춘다.
 */

const levelId = 'level-1'
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}
const normalizeAngle = (degrees: number) => ((Math.round(degrees * 1000) / 1000) % 360 + 360) % 360
const settings: SnapSettings[] = [
  DEFAULT_SNAP,
  { ...DEFAULT_SNAP, grid: false },
  { ...DEFAULT_SNAP, line: false },
  { ...DEFAULT_SNAP, axis: false },
  { ...DEFAULT_SNAP, enabled: false },
]

describe('scene-core snapBody와 설비 편집의 맞춤', () => {
  test('설비를 끌어 옮긴 자리와 기준선이 같다', () => {
    const next = random(7)
    const ids = Object.keys(homeScene.fixtures)
    expect(ids.length).toBeGreaterThan(0)
    let compared = 0
    for (let i = 0; i < 600; i++) {
      const snap = settings[i % settings.length]!
      const reach = [30, 100, 250][i % 3]!
      const ctx: EditContext = { scene: homeScene, levelId, snap, reach }
      const id = ids[Math.floor(next() * ids.length)]!
      const fixture = homeScene.fixtures[id]!
      const from: Point = { x: fixture.position.x, y: fixture.position.y }
      const to: Point = { x: from.x + (next() - 0.5) * 3000, y: from.y + (next() - 0.5) * 3000 }
      const edit = dragEdit(ctx, { type: 'fixture', id }, from, to)!
      expect(edit.problem).toBeNull()
      const wanted = { ...fixture.position, x: fixture.position.x + to.x - from.x, y: fixture.position.y + to.y - from.y }
      const mine = snapBody(homeScene, levelId, { ...fixture, position: wanted }, { snap, reach, ignore: [id], wallCenters: false })
      const moved: Scene = applyChanges(homeScene, edit.changes)
      if (edit.changes.length > 0) {
        expect(moved.fixtures[id]!.position).toEqual(mine.position)
        compared++
      } else {
        expect(mine.position).toEqual(fixture.position)
      }
      expect(edit.guides).toEqual(mine.guides)
      expect(mine.position.elevation).toBe(fixture.position.elevation)
    }
    expect(compared).toBeGreaterThan(300)
  })

  test('설비를 처음 놓을 때(벽에 붙은 방향 고정 포함) 자리와 기준선이 같다', () => {
    const next = random(21)
    const kinds = Object.keys(fixtureCatalog) as FixtureKind[]
    let attached = 0
    for (let i = 0; i < 400; i++) {
      const snap = settings[i % settings.length]!
      const reach = [30, 100, 250][i % 3]!
      const ctx: EditContext = { scene: homeScene, levelId, snap, reach }
      const kind = kinds[i % kinds.length]!
      const raw = { x: Math.round(next() * 12000 - 1000), y: Math.round(next() * 10000 - 1000) }
      const edit = placeFixtureEdit(ctx, kind, raw, 'new')
      expect(edit.problem).toBeNull()
      const placed = applyChanges(homeScene, edit.changes).fixtures.new!
      const { size } = fixtureCatalog[kind]
      const wall = snap.enabled && snap.line ? attachToWall(homeScene, levelId, raw, size, reach * 2) : null
      if (wall) attached++
      const rotation = wall ? normalizeAngle(wall.rotation) : 0
      const start = { position: { ...(wall?.position ?? raw), elevation: 0 }, rotation, size }
      const mine = snapBody(homeScene, levelId, start, { snap, reach, fixed: wall && sideDirection(rotation, 'back'), wallCenters: false })
      expect(placed.position).toEqual(mine.position)
      expect(edit.guides).toEqual(mine.guides)
    }
    expect(attached).toBeGreaterThan(20)
  })
})

test('가구를 끌어 옮긴 자리와 기준선이 벽 가운데 맞춤을 켠 snapBody와 같다', () => {
  const next = random(11)
  const version = boxVersion({ width: 1200, depth: 600, height: 700 }, '장')
  let scene: Scene = homeScene
  scene = applyChanges(scene, placeFurniture(scene, version, { id: 'p', levelId, position: { x: 2000, y: 1500, elevation: 0 }, rotation: 0 }))
  let centered = 0
  for (let i = 0; i < 300; i++) {
    const snap = settings[i % settings.length]!
    const reach = [30, 100, 250][i % 3]!
    const body = scene.placements.p!
    const from: Point = { x: body.position.x, y: body.position.y }
    const to: Point = { x: from.x + (next() - 0.5) * 6000, y: from.y + (next() - 0.5) * 6000 }
    const edit = dragEdit({ scene, levelId, snap, reach }, { type: 'placement', id: 'p' }, from, to)!
    const wanted = { ...body.position, x: body.position.x + to.x - from.x, y: body.position.y + to.y - from.y }
    const mine = snapBody(scene, levelId, { ...body, position: wanted }, { snap, reach, ignore: ['p'] })
    const without = snapBody(scene, levelId, { ...body, position: wanted }, { snap, reach, ignore: ['p'], wallCenters: false })
    if (mine.guides.length !== without.guides.length || JSON.stringify(mine.position) !== JSON.stringify(without.position)) centered++
    const moved = applyChanges(scene, edit.changes).placements.p!
    expect(moved.position).toEqual(edit.changes.length > 0 ? mine.position : body.position)
    expect(edit.guides).toEqual(mine.guides)
  }
  expect(centered).toBeGreaterThan(5)
})
