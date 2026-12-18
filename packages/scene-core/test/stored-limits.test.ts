import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import { STORED_SCENE_LIMITS, boxVersion, countCrossings, findStoredSceneProblem, type Scene } from '../src/index.ts'

const L = Object.keys(homeScene.levels)[0]!

/** 가로선 n개와 세로선 n개가 바둑판처럼 서로를 뚫는 장면. 교차는 n × n곳이다. */
function grid(n: number): Scene {
  const walls: Scene['walls'] = {}
  for (let i = 0; i < n; i++) {
    walls[`h${i}`] = { id: `h${i}`, levelId: L, start: { x: -100, y: i * 100 }, end: { x: n * 100, y: i * 100 }, thickness: 10 }
    walls[`v${i}`] = { id: `v${i}`, levelId: L, start: { x: i * 100, y: -100 }, end: { x: i * 100, y: n * 100 }, thickness: 10 }
  }
  return { ...homeScene, walls, dividers: {}, openings: {}, rooms: {} }
}

describe('읽은 장면의 크기 한도', () => {
  it('예시 집은 한도 안이다', () => {
    expect(findStoredSceneProblem(homeScene)).toBeNull()
  })

  it('서로 뚫고 지나간 곳을 센다. 끝이 닿기만 한 것은 세지 않는다', () => {
    expect(countCrossings(grid(3))).toBe(9)
    // 예시 집의 벽은 모두 끝에서 만난다.
    expect(countCrossings(homeScene)).toBe(0)
  })

  it('교차가 한도를 넘으면 crossings', () => {
    const side = Math.ceil(Math.sqrt(STORED_SCENE_LIMITS.crossings + 1))
    expect(findStoredSceneProblem(grid(side))).toBe('crossings')
    expect(findStoredSceneProblem(grid(Math.floor(Math.sqrt(STORED_SCENE_LIMITS.crossings))))).toBeNull()
  })

  it('가구 사본도 요소 수에 든다', () => {
    const versions = Object.fromEntries(Array.from({ length: STORED_SCENE_LIMITS.entities }, (_, i) => {
      const version = boxVersion({ width: 100 + i, depth: 100, height: 100 })
      return [version.id, version]
    }))
    expect(findStoredSceneProblem({ ...homeScene, furnitureVersions: versions })).toBe('entities')
  })

  it('이름이 너무 길면 text', () => {
    const room = homeScene.rooms['room-living']!
    const long = { ...homeScene, rooms: { ...homeScene.rooms, [room.id]: { ...room, name: 'ㄱ'.repeat(STORED_SCENE_LIMITS.text + 1) } } }
    expect(findStoredSceneProblem(long)).toBe('text')
  })

  it('층과 선의 수', () => {
    const levels = Object.fromEntries(Array.from({ length: STORED_SCENE_LIMITS.levels + 1 }, (_, i) => [`l${i}`, { ...homeScene.levels[L]!, id: `l${i}` }]))
    expect(findStoredSceneProblem({ ...homeScene, levels })).toBe('levels')
    const walls = Object.fromEntries(Array.from({ length: STORED_SCENE_LIMITS.lines + 1 }, (_, i) => [`w${i}`, {
      id: `w${i}`, levelId: L, start: { x: 0, y: i * 1000 }, end: { x: 500, y: i * 1000 }, thickness: 100,
    }]))
    expect(findStoredSceneProblem({ ...homeScene, walls, dividers: {}, openings: {} })).toBe('lines')
  })
})
