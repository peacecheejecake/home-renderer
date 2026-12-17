import {
  containsPoint, distance, faceContains, levelTopology, wallOutline, type Point, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { WALKER_RADIUS, walk, walkBlockers } from '../src/walker.ts'
import { box, randomizer, sceneOf, withEntity } from './scenes.ts'

const blockersOf = (scene: Scene, levelId = 'L') => walkBlockers(scene, levelId, levelTopology(scene, levelId).corners)
const pt = (x: number, y: number): Point => ({ x, y })
const opening = (kind: 'door' | 'sliding-door' | 'window' | 'passage', width: number, sillHeight = 0, height = 2100) =>
  withEntity(sceneOf([[0, 0, 4000, 0]]), 'openings', {
    id: 'o', position: { wallId: 'w0', x: 2000, y: 0 }, kind, width, height, sillHeight,
  })

describe('걷기', () => {
  it('벽 앞에서 멈추고 한 번에 멀리 가도 건너뛰지 않는다', () => {
    const blockers = blockersOf(sceneOf([[0, 0, 4000, 0]]))
    for (const step of [10, 100, 5000]) {
      let at = pt(2000, 1000)
      for (let i = 0; i < 3000 / step; i++) at = walk(blockers, at, pt(0, -step))
      expect(at.y).toBeCloseTo(50 + WALKER_RADIUS, 0)
    }
  })

  it('비스듬히 부딪히면 벽을 따라 미끄러진다', () => {
    const at = walk(blockersOf(sceneOf([[0, 0, 4000, 0]])), pt(1000, 300), pt(1000, -1000))
    expect(at.x).toBeCloseTo(2000, 0)
    expect(at.y).toBeCloseTo(50 + WALKER_RADIUS, 0)
  })

  it.each(['door', 'sliding-door', 'passage'] as const)('%s은 지나간다', (kind) => {
    for (const width of [645, 400, 250]) {
      expect(walk(blockersOf(opening(kind, width)), pt(2000, 1000), pt(0, -2000)).y).toBeCloseTo(-1000, 0)
    }
    // 눈높이보다 낮은 문
    expect(walk(blockersOf(opening(kind, 645, 0, 1400)), pt(2000, 1000), pt(0, -2000)).y).toBeCloseTo(-1000, 0)
  })

  it('창과 허리 높이의 개구부, 낮은 벽은 막고 문턱은 넘는다', () => {
    const through = (scene: Scene) => walk(blockersOf(scene), pt(2000, 1000), pt(0, -2000)).y < 0
    expect(through(opening('window', 2000, 900, 1200))).toBe(false)
    expect(through(opening('window', 2000, 0, 2300))).toBe(false)
    expect(through(opening('passage', 2000, 900, 1200))).toBe(false)
    expect(through(sceneOf([[0, 0, 4000, 0]], { height: 1000 }))).toBe(false)
    expect(through(sceneOf([[0, 0, 4000, 0]], { height: 100 }))).toBe(true)
  })

  it('벽 속에서 시작하면 빠져나온다', () => {
    const at = walk(blockersOf(sceneOf([[0, 0, 4000, 0]])), pt(2000, 10), pt(5, 0))
    expect(Math.abs(at.y)).toBeGreaterThanOrEqual(50 + WALKER_RADIUS - 1)
  })

  it('좁은 쐐기에서 밀려나며 벽을 건너가지 않는다', () => {
    const scene = sceneOf([
      ...box, [3500, 700, 2300, 2600], [1300, 1600, 2800, 800], [4000, 1000, 600, 2500], [900, 1400, 3900, 1900],
    ], { thickness: 60 })
    const { faces } = levelTopology(scene, 'L')
    const faceOf = (p: Point) => faces.findIndex((f) => faceContains(f, p))
    const from = pt(2867, 1544)
    expect(faceOf(from)).toBeGreaterThanOrEqual(0)
    expect(faceOf(walk(blockersOf(scene), from, pt(-300, -400)))).toBe(faceOf(from))
  })

  it('무작위로 걸어도 닫힌 방을 벗어나지 못하고 벽에 묻히지 않는다', () => {
    const random = randomizer(3)
    const scene = sceneOf([...box, [0, 0, 1500, 900], [4000, 3000, 2500, 2800], [2000, 0, 2200, 1500]])
    const blockers = blockersOf(scene)
    for (let run = 0; run < 30; run++) {
      let at = pt(1800, 2000)
      for (let i = 0; i < 200; i++) {
        at = walk(blockers, at, pt(random(-900, 900), random(-900, 900)))
        expect(at.x > 50 && at.x < 3950 && at.y > 50 && at.y < 2950, JSON.stringify(at)).toBe(true)
        expect(blockers.some((b) => containsPoint(b, at))).toBe(false)
      }
    }
  })

  it('예시 집에서 침실의 문을 지나 주방, 방 3, 현관 앞까지 걸어간다', () => {
    const blockers = blockersOf(homeScene, 'level-1')
    const stops = [pt(1700, 4700), pt(3027, 3600), pt(3027, 2600), pt(4700, 2450), pt(5600, 2450), pt(4700, 2450), pt(4700, 1300), pt(5750, 1300), pt(5900, 1500), pt(7000, 1500)]
    let at = stops[0]!
    for (const stop of stops.slice(1)) {
      at = walk(blockers, at, pt(stop.x - at.x, stop.y - at.y))
      expect(distance(at, stop), JSON.stringify(stop)).toBeLessThan(120)
    }
    const walls = Object.values(homeScene.walls).filter((w) => w.id !== 'wall-entrance-right').map(wallOutline)
    expect(walls.some((w) => containsPoint(w, at))).toBe(false)
  })
})
