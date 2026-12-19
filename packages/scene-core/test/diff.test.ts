import { afterEach, describe, expect, it, vi } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  KINDS_TOP_DOWN, MOVE_FIELDS, STRUCTURAL_ISSUES, addEntity, applyChanges, boxVersion, changesBetween, checkBatch, diffScenes,
  emptyScene, fieldGroups, moveCorner, findStoredSceneProblem, issueKey, kinds, newIssues, parseScene, placeFurniture,
  removeEntity, replaceItem, sameEntity, updateEntity, validateScene,
  type Change, type Issue, type Scene, type SceneDiffEntry,
} from '../src/index.ts'
import { editScene, makeRng, type Rng } from './random-edits.ts'

// scene-core는 DOM·Node 타입을 쓰지 않는다(ids.ts와 같다).
declare const crypto: { getRandomValues(array: Uint8Array): Uint8Array }
declare const performance: { now(): number }

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const edit = (scene: Scene, ...steps: ((s: Scene) => Change[])[]) => steps.reduce((s, step) => applyChanges(s, step(s)), scene)
const entry = (diff: SceneDiffEntry[], id: string) => diff.find((d) => d.id === id)

/** createId가 시드에서 나오게 한다. 무작위 시험의 실패한 시드를 다시 돌리면 같은 id가 나온다. */
function seedIds(rng: Rng) {
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((array: Uint8Array) => {
    for (let i = 0; i < array.length; i++) array[i] = rng.int(0, 255)
    return array
  })
}
afterEach(() => { vi.restoreAllMocks() })

/** 사진 둘과 가구 몇 개를 더한 예시 집. 무작위 시험의 출발점이다. */
function baseScene(): Scene {
  const sofa = boxVersion({ width: 2000, depth: 900, height: 800 }, '소파')
  return edit(homeScene,
    (s) => placeFurniture(s, sofa, { id: 'p1', levelId: 'level-1', position: { x: 1300, y: 1500, elevation: 0 }, rotation: 0 }),
    (s) => placeFurniture(s, sofa.id, { id: 'p2', levelId: 'level-1', position: { x: 3900, y: 1700, elevation: 0 }, rotation: 0 }),
    (s) => addEntity(s, 'photos', { id: 'photo-1', roomId: 'room-living', imageId: 'img-1', width: 400, height: 300 }),
    (s) => addEntity(s, 'photos', { id: 'photo-2', roomId: 'room-bedroom', imageId: 'img-2', width: 400, height: 300 }))
}

describe('sameEntity', () => {
  it('필드 순서와 undefined 필드를 보지 않는다', () => {
    expect(sameEntity({ a: 1, b: { x: 1, y: 2 } }, { b: { y: 2, x: 1 }, a: 1, c: undefined })).toBe(true)
    expect(sameEntity({ a: 1 }, { a: 2 })).toBe(false)
    expect(sameEntity({ a: 1 }, { a: 1, b: null })).toBe(false)
    expect(sameEntity([1, 2], { 0: 1, 1: 2 })).toBe(false)
    expect(sameEntity([1, 2], [2, 1])).toBe(false)
    expect(sameEntity(undefined, undefined)).toBe(true)
  })
})

describe('diffScenes', () => {
  const B = baseScene()

  it('같은 장면이면 비어 있고, JSON을 거치거나 필드 순서가 달라도 같다', () => {
    expect(diffScenes(B, B)).toEqual([])
    expect(diffScenes(B, json(B))).toEqual([])
    const reordered = { ...B, walls: Object.fromEntries(Object.entries(B.walls).map(([id, w]) => [id, Object.fromEntries(Object.entries(w).reverse())])) }
    expect(diffScenes(B, reordered as Scene)).toEqual([])
    const withUndefined = { ...B, rooms: { ...B.rooms, 'room-living': { ...B.rooms['room-living']!, wallColor: undefined } } }
    expect(diffScenes(B, withUndefined)).toEqual([])
  })

  it('추가, 삭제, 이동, 변경과 바뀐 필드를 낸다', () => {
    const p1 = B.placements.p1!
    const after = edit(B,
      (s) => updateEntity(s, 'placements', 'p1', { position: { ...p1.position, x: p1.position.x + 100 }, rotation: 90 }),
      (s) => updateEntity(s, 'placements', 'p2', { name: '내 소파', rotation: 90 }),
      (s) => updateEntity(s, 'rooms', 'room-living', { floorColor: '#aabbcc' }),
      (s) => removeEntity(s, 'photos', 'photo-2'),
      (s) => addEntity(s, 'rooms', { id: 'room-new', levelId: 'level-1', name: '새 방', type: 'bedroom', anchor: { x: 10, y: 10 } }))
    const diff = diffScenes(B, after)
    expect(entry(diff, 'p1')).toEqual({ kind: 'placements', id: 'p1', type: 'moved', fields: ['position', 'rotation'], provenanceOnly: [] })
    expect(entry(diff, 'p2')).toEqual({ kind: 'placements', id: 'p2', type: 'changed', fields: ['name', 'rotation'], provenanceOnly: [] })
    expect(entry(diff, 'room-living')).toMatchObject({ type: 'changed', fields: ['floorColor'] })
    expect(entry(diff, 'photo-2')).toEqual({ kind: 'photos', id: 'photo-2', type: 'removed', fields: [], provenanceOnly: [] })
    expect(entry(diff, 'room-new')).toMatchObject({ kind: 'rooms', type: 'added', fields: [] })
    // 반대 방향은 추가와 삭제가 바뀐다.
    expect(entry(diffScenes(after, B), 'room-new')!.type).toBe('removed')
    expect(diff.map((d) => d.id).sort()).toEqual(['p1', 'p2', 'photo-2', 'room-living', 'room-new'])
  })

  it('종류는 위에서 아래로, 그 안은 id 순서로 낸다', () => {
    const after = edit(B, (s) => removeEntity(s, 'photos', 'photo-2'), (s) => removeEntity(s, 'photos', 'photo-1'),
      (s) => updateEntity(s, 'rooms', 'room-living', { name: '큰 거실' }))
    expect(diffScenes(B, after).map((d) => `${d.kind}:${d.id}`)).toEqual(['rooms:room-living', 'photos:photo-1', 'photos:photo-2'])
  })

  it('모서리를 옮기면 이어진 벽은 이동이다', () => {
    const wall = B.walls['wall-top']!
    const after = edit(B, (s) => moveCorner(s, 'level-1', wall.start, { x: wall.start.x, y: wall.start.y - 10 }))
    const moved = diffScenes(B, after).filter((d) => d.kind === 'walls')
    expect(moved.length).toBeGreaterThan(0)
    expect(moved.every((d) => d.type === 'moved')).toBe(true)
    expect(entry(moved, 'wall-top')!.fields).toEqual(['start'])
  })

  it('출처만 바뀐 필드는 따로 표시한다', () => {
    const [id, opening] = Object.entries(B.openings).find(([, o]) => o.provenance?.width && o.provenance.width.source !== 'user')!
    const after = edit(B, (s) => updateEntity(s, 'openings', id, { width: opening.width }))
    // 출처 기록이 없으면 사용자 값이다(isUserOwned).
    expect(after.openings[id]!.provenance?.width).toBeUndefined()
    expect(entry(diffScenes(B, after), id)).toEqual({ kind: 'openings', id, type: 'changed', fields: [], provenanceOnly: ['width'] })
    // 값과 출처가 함께 바뀌면 값의 변경이다.
    const both = edit(B, (s) => updateEntity(s, 'openings', id, { width: opening.width + 100 }))
    expect(entry(diffScenes(B, both), id)).toMatchObject({ fields: ['width'], provenanceOnly: [] })
  })

  it('배치의 가구와 크기는 한 묶음이다(FIELD_GROUPS)', () => {
    const table = boxVersion({ width: 1400, depth: 800, height: 750 }, '식탁')
    const after = edit(B, (s) => replaceItem(s, 'p1', { version: table }))
    expect(entry(diffScenes(B, after), 'p1')).toMatchObject({ type: 'changed', fields: ['item', 'name', 'size'] })
    expect(entry(diffScenes(B, after), table.id)).toMatchObject({ kind: 'furnitureVersions', type: 'added' })
    expect(fieldGroups('placements', ['item', 'name', 'size'])).toEqual([
      ['item', 'size', 'provenance.item', 'provenance.size'], ['name', 'provenance.name'],
    ])
    // 크기만 같고 가구가 바뀌어도 묶음 전체가 바뀐 것으로 본다.
    const same = { ...B, placements: { ...B.placements, p1: { ...B.placements.p1!, item: { type: 'void' as const } } } }
    expect(entry(diffScenes(B, same), 'p1')!.fields).toEqual(['item', 'size'])
  })

  it('이동 필드 표에 없는 새 필드도 변경으로 잡는다', () => {
    // 스키마에 필드를 더한 장면을 흉내 낸다. diffScenes는 스키마를 보지 않는다.
    const wall = B.walls['wall-top']!
    const added = { ...B, walls: { ...B.walls, 'wall-top': { ...wall, finish: 'tile' } } } as Scene
    expect(entry(diffScenes(B, added), 'wall-top')).toMatchObject({ type: 'changed', fields: ['finish'] })
    const both = { ...added, walls: { ...added.walls, 'wall-top': { ...wall, finish: 'tile', start: { x: 1, y: 1 } } } } as Scene
    expect(entry(diffScenes(B, both), 'wall-top')).toMatchObject({ type: 'changed', fields: ['finish', 'start'] })
    const fixture = { ...B, fixtures: Object.fromEntries(Object.entries(B.fixtures).map(([id, f]) => [id, { ...f, brand: 'x' }])) } as Scene
    expect(diffScenes(B, fixture).every((d) => d.type === 'changed' && d.fields.includes('brand'))).toBe(true)
    expect(MOVE_FIELDS.walls).toEqual(['start', 'end'])
  })
})

describe('issueKey와 newIssues', () => {
  const issue = (code: Issue['code'], ...ids: string[]): Issue =>
    ({ code, severity: 'warning', targets: ids.map((id) => ({ kind: 'walls' as const, id })) })

  it('대상 순서와 상관없이 같은 문제를 같게 본다', () => {
    expect(issueKey(issue('OVERLAPPING_LINES', 'a', 'b'))).toBe(issueKey(issue('OVERLAPPING_LINES', 'b', 'a')))
    expect(newIssues([issue('OVERLAPPING_LINES', 'a', 'b')], [issue('OVERLAPPING_LINES', 'b', 'a')])).toEqual([])
  })

  it('코드, 대상의 종류나 id가 다르면 다른 문제다', () => {
    expect(issueKey(issue('OPEN_END', 'a'))).not.toBe(issueKey(issue('ZERO_LENGTH', 'a')))
    expect(issueKey(issue('OPEN_END', 'a'))).not.toBe(issueKey({ ...issue('OPEN_END'), targets: [{ kind: 'dividers', id: 'a' }] }))
    // id에 구분 글자가 들어도 겹치지 않는다.
    expect(issueKey(issue('OVERLAPPING_LINES', 'a,b', 'c'))).not.toBe(issueKey(issue('OVERLAPPING_LINES', 'a', 'b,c')))
    const fresh = issue('OPEN_END', 'c')
    expect(newIssues([issue('OPEN_END', 'a')], [issue('OPEN_END', 'a'), fresh])).toEqual([fresh])
  })

  it('실제 장면에서 벽을 지워 생긴 문제만 새 문제다', () => {
    const before = validateScene(homeScene)
    const after = validateScene(edit(homeScene, (s) => removeEntity(s, 'walls', 'wall-top')))
    const fresh = newIssues(before, after)
    expect(fresh.length).toBeGreaterThan(0)
    expect(fresh.some((i) => i.code === 'OPEN_END')).toBe(true)
    expect(newIssues(after, [...after].reverse())).toEqual([])
  })

  it('구조 문제 목록에 OPENING_TOO_TALL이 있고 가구 문제는 없다', () => {
    expect(STRUCTURAL_ISSUES.has('OPENING_TOO_TALL')).toBe(true)
    expect(STRUCTURAL_ISSUES.has('MISSING_REFERENCE')).toBe(true)
    expect(STRUCTURAL_ISSUES.has('FURNITURE_COLLISION')).toBe(false)
    expect(STRUCTURAL_ISSUES.has('OPENING_OBSTRUCTED')).toBe(false)
    expect(STRUCTURAL_ISSUES.size).toBe(10)
  })
})

describe('changesBetween', () => {
  const B = baseScene()
  /** from을 to로 바꾸는 묶음이 검사를 통과하고 결과가 to와 같은지 */
  const expectReaches = (from: Scene, to: Scene, label: string) => {
    const changes = changesBetween(from, to)
    const outcome = checkBatch(from, json(changes))
    if (!outcome.ok) throw new Error(`${label}: ${outcome.rejection.code} ${outcome.rejection.reason}`)
    expect(sameEntity(outcome.scene, to), label).toBe(true)
    expect(diffScenes(outcome.scene, to), label).toEqual([])
    return changes
  }

  it('KINDS_TOP_DOWN은 모든 종류를 한 번씩 담는다', () => {
    expect([...KINDS_TOP_DOWN].sort()).toEqual([...kinds].sort())
  })

  it('같은 장면이면 비어 있다', () => {
    expect(changesBetween(B, json(B))).toEqual([])
  })

  it('지울 벽에서 다른 벽으로 옮겨 간 문은 함께 지워지지 않는다(patch가 remove보다 먼저)', () => {
    const [id, door] = Object.entries(B.openings)[0]!
    const other = Object.values(B.walls).find((w) => w.id !== door.position.wallId)!
    const position = { wallId: other.id, x: Math.round((other.start.x + other.end.x) / 2), y: Math.round((other.start.y + other.end.y) / 2) }
    const to = edit(B, (s) => updateEntity(s, 'openings', id, { position }), (s) => removeEntity(s, 'walls', door.position.wallId))
    expect(to.openings[id]).toBeDefined()
    const changes = expectReaches(B, to, '문 옮기고 벽 지우기')
    const types = changes.map((c) => c.type)
    expect(types.lastIndexOf('patch')).toBeLessThan(types.indexOf('remove'))
  })

  it('출처만 바뀌거나 필드를 비우면 그 필드만 고친다', () => {
    const [id, opening] = Object.entries(B.openings).find(([, o]) => o.provenance?.width && o.provenance.width.source !== 'user')!
    const to = edit(B, (s) => updateEntity(s, 'openings', id, { width: opening.width }),
      (s) => updateEntity(s, 'rooms', 'room-living', { floorColor: '#aabbcc' }))
    const cleared = edit(to, (s) => updateEntity(s, 'rooms', 'room-living', { floorColor: undefined }))
    expect(changesBetween(B, to)).toContainEqual({ type: 'patch', kind: 'openings', id, set: {}, unset: ['provenance.width'] })
    expectReaches(B, to, '출처')
    const clear = changesBetween(to, cleared)
    expect(clear).toHaveLength(1)
    expect(clear[0]).toMatchObject({ type: 'patch', kind: 'rooms', id: 'room-living' })
    expect((clear[0] as Extract<Change, { type: 'patch' }>).unset).toContain('floorColor')
    expectReaches(to, cleared, '비우기')
  })

  it('가구를 바꾸고 쓰지 않게 된 사본을 정리한 장면으로 간다', () => {
    const table = boxVersion({ width: 1400, depth: 800, height: 750 }, '식탁')
    const to = edit(B, (s) => replaceItem(s, 'p1', { version: table }), (s) => replaceItem(s, 'p2', { version: table }))
    const pruned = { ...to, furnitureVersions: { [table.id]: table } }
    expectReaches(B, pruned, '사본 정리')
    expectReaches(pruned, B, '되돌리기')
  })

  it('무작위로 편집한 장면으로 가는 묶음은 늘 checkBatch를 통과한다(한쪽에서 이어서 편집)', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const rng = makeRng(seed)
      seedIds(rng)
      const from = editScene(B, rng, 4)
      const to = editScene(from, rng, 1 + (seed % 12))
      expectReaches(from, to, `시드 ${seed}`)
      expectReaches(to, from, `시드 ${seed} 반대`)
    }
  })

  it('같은 조상에서 갈라진 두 장면 사이도 늘 통과한다(병합 확정과 같은 모양)', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const rng = makeRng(seed * 7919)
      seedIds(rng)
      const base = editScene(B, rng, 3)
      const ours = editScene(base, rng, 1 + (seed % 8))
      const theirs = editScene(base, rng, 1 + ((seed * 3) % 8))
      expectReaches(ours, theirs, `시드 ${seed}`)
    }
  })

  it('빈 장면과 예시 집 사이를 오간다', () => {
    const empty = emptyScene()
    expect(changesBetween(empty, B).every((c) => c.type === 'put')).toBe(true)
    expectReaches(empty, B, '빈 장면에서')
    expectReaches(B, empty, '빈 장면으로')
  })
})

/**
 * 저장 한도(STORED_SCENE_LIMITS)에 가까운 격자 집. 칸마다 방 하나, 칸 경계마다 벽과 문·창, 칸마다 가구 perRoom개.
 * 편집 명령을 쓰면 만드는 데 오래 걸려 요소를 직접 만들고 parseScene으로 검사한다.
 */
function gridHouse(cols: number, rows: number, perRoom: number): Scene {
  const cell = 4000
  const version = boxVersion({ width: 600, depth: 400, height: 1800 }, '책장')
  const scene = emptyScene() as Record<string, unknown> & Scene
  scene.levels = { L: { id: 'L', name: '1층', elevation: 0, ceilingHeight: 2400 } }
  scene.furnitureVersions = { [version.id]: version }
  const wall = (id: string, x1: number, y1: number, x2: number, y2: number, outer: boolean) => {
    scene.walls[id] = { id, levelId: 'L', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 100 }
    const position = { wallId: id, x: (x1 + x2) / 2, y: (y1 + y2) / 2 }
    scene.openings[`${id}-o`] = outer
      ? { id: `${id}-o`, position, kind: 'window', width: 1200, height: 1200, sillHeight: 900 }
      : { id: `${id}-o`, position, kind: 'door', width: 800, height: 2000, sillHeight: 0 }
  }
  for (let r = 0; r <= rows; r++) for (let c = 0; c < cols; c++) wall(`h${r}-${c}`, c * cell, r * cell, (c + 1) * cell, r * cell, r === 0 || r === rows)
  for (let c = 0; c <= cols; c++) for (let r = 0; r < rows; r++) wall(`v${c}-${r}`, c * cell, r * cell, c * cell, (r + 1) * cell, c === 0 || c === cols)
  const side = Math.ceil(Math.sqrt(perRoom))
  const pitch = Math.floor((cell - 1200) / side)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      scene.rooms[`room${r}-${c}`] = {
        id: `room${r}-${c}`, levelId: 'L', name: `방 ${r}-${c}`, type: 'bedroom', anchor: { x: c * cell + 300, y: r * cell + 300 },
      }
      for (let i = 0; i < perRoom; i++) {
        const id = `p${r}-${c}-${i}`
        scene.placements[id] = {
          id, levelId: 'L', name: '책장', rotation: 0, size: version.size, item: { type: 'furniture', variantVersionId: version.id },
          position: { x: c * cell + 700 + (i % side) * pitch, y: r * cell + 700 + Math.floor(i / side) * pitch, elevation: 0 },
        }
      }
    }
  }
  return parseScene(scene)
}

describe('성능', () => {
  it('저장 한도 장면 두 개의 비교가 50ms 안에 끝난다', () => {
    // 측정 환경: Node 24, vitest 한 프로세스. 다른 시험이 함께 돌아 흔들리므로 다섯 번 중 가장 빠른 값을 본다.
    const a = gridHouse(10, 10, 14)
    const count = Object.values(a).reduce((n, t) => n + (typeof t === 'object' ? Object.keys(t).length : 0), 0) - 1
    expect(count).toBeGreaterThan(1900)
    expect(findStoredSceneProblem(a)).toBeNull()
    // 절반쯤을 바꾸고 일부를 지우고 더한 장면. JSON을 거쳐 같은 객체를 나누지 않게 한다.
    const b = json(a)
    Object.values(b.placements).forEach((p, i) => { if (i % 2 === 0) p.position = { ...p.position, x: p.position.x + 10 } })
    Object.values(b.rooms).forEach((room, i) => { if (i % 3 === 0) room.name = `${room.name}*` })
    for (const id of Object.keys(b.placements).filter((_, i) => i % 7 === 0)) delete b.placements[id]
    for (let i = 0; i < 50; i++) b.placements[`new-${i}`] = { ...a.placements['p0-0-0']!, id: `new-${i}` }
    const runs: number[] = []
    let diff: SceneDiffEntry[] = []
    for (let i = 0; i < 5; i++) {
      const start = performance.now()
      diff = diffScenes(a, b)
      runs.push(performance.now() - start)
    }
    expect(diff.length).toBeGreaterThan(700)
    expect(Math.min(...runs)).toBeLessThan(50)
    const start = performance.now()
    const changes = changesBetween(a, b)
    expect(performance.now() - start).toBeLessThan(100)
    expect(checkBatch(a, changes).ok).toBe(true)
  })
})
