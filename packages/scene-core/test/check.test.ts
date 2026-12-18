import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  MAX_BATCH_CHANGES, SCENE_LIMITS, SceneError, STORED_SCENE_LIMITS, countContacts, countCrossings, addEntity, applyChanges, boxVersion, checkBatch, moveCorner, moveLine,
  placeFurniture, removeEntity, replaceItem, splitLine, updateEntity,
  type Change, type EditOrigin, type Scene, type WireChange,
} from '../src/index.ts'

const L = 'level-1'
const VERSIONS = [
  boxVersion({ width: 2000, depth: 900, height: 800 }, '소파'),
  boxVersion({ width: 1400, depth: 800, height: 750 }, '식탁'),
  boxVersion({ width: 600, depth: 400, height: 1800 }, '책장'),
]

/** 실행 취소·다시 실행의 묶음으로 검사할 때 넘긴다. */
const UNDO = { conditional: true }
const ok = (scene: Scene, changes: readonly WireChange[], options: { conditional?: boolean } = {}) => {
  const outcome = checkBatch(scene, changes, options)
  if (!outcome.ok) throw new Error(`거절됨: ${outcome.rejection.code} ${outcome.rejection.reason}`)
  return outcome
}
const code = (scene: Scene, changes: readonly unknown[], options: { conditional?: boolean } = {}) => {
  const outcome = checkBatch(scene, changes as WireChange[], options)
  return outcome.ok ? 'OK' : outcome.rejection.code
}
const place = (scene: Scene, id: string, version = VERSIONS[0]!) =>
  placeFurniture(scene, version, { id, levelId: L, position: { x: 1000, y: 1000, elevation: 0 }, rotation: 0 })
const door = (id: string, wallId: string, x: number, y: number) =>
  ({ id, position: { wallId, x, y }, kind: 'door' as const, width: 700, height: 2000, sillHeight: 0 })

describe('묶음 검사의 결과(기준 1)', () => {
  it('적용한 변경과 장면, 건너뛴 항목을 돌려주고 원본은 바꾸지 않는다', () => {
    const outcome = ok(homeScene, [
      { type: 'patch', kind: 'rooms', id: 'room-living', set: { name: '큰 거실' }, unset: [] },
      { type: 'remove', kind: 'rooms', id: 'nope' },
    ])
    expect(outcome.scene.rooms['room-living']!.name).toBe('큰 거실')
    expect(homeScene.rooms['room-living']!.name).toBe('거실')
    expect(outcome.changes).toEqual([{ type: 'patch', kind: 'rooms', id: 'room-living', set: { name: '큰 거실' }, unset: [] }])
    expect(outcome.notes).toEqual([{ code: 'GONE', index: 1, kind: 'rooms', id: 'nope' }])
    // 다른 클라이언트가 적용한 변경을 applyChanges로 그대로 적용하면 같은 장면이 된다.
    expect(applyChanges(homeScene, outcome.changes)).toEqual(outcome.scene)
  })

  it('거절에는 원인이 된 변경의 순서와 이유가 있다', () => {
    const outcome = checkBatch(homeScene, [
      { type: 'patch', kind: 'rooms', id: 'room-living', set: { name: 'a' }, unset: [] },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: { bogus: 1 }, unset: [] },
    ])
    expect(outcome).toMatchObject({ ok: false, rejection: { code: 'BAD_FIELD', index: 1 } })
  })
})

describe('거절(기준 2)', () => {
  it('있는 id의 put을 거절한다. 다른 종류의 id와 겹쳐도 거절한다', () => {
    const wall = homeScene.walls['wall-top']!
    expect(code(homeScene, [{ type: 'put', kind: 'walls', entity: wall }])).toBe('EXISTS')
    expect(code(homeScene, [{ type: 'put', kind: 'dividers', entity: { id: 'wall-top', levelId: L, start: { x: 0, y: 0 }, end: { x: 1, y: 0 } } }])).toBe('EXISTS')
  })

  it('잘못된 필드와 바꿀 수 없는 필드를 거절한다', () => {
    const patch = (set: object, unset: string[] = []) => [{ type: 'patch', kind: 'rooms', id: 'room-living', set, unset }]
    expect(code(homeScene, patch({ bogus: 1 }))).toBe('BAD_FIELD')
    expect(code(homeScene, patch({ id: 'x' }))).toBe('BAD_FIELD')
    expect(code(homeScene, patch({ provenance: {} }))).toBe('BAD_FIELD')
    expect(code(homeScene, patch({ 'provenance.bogus': { source: 'ai' } }))).toBe('BAD_FIELD')
    expect(code(homeScene, patch({}, ['__proto__']))).toBe('BAD_FIELD')
    expect(code(homeScene, patch({ name: 3 }))).toBe('INVALID')
    expect(code(homeScene, patch({}, ['name']))).toBe('INVALID')
  })

  it('길이가 0인 선과 없는 부모를 거절한다', () => {
    const w = homeScene.walls['wall-top']!
    expect(code(homeScene, [{ type: 'patch', kind: 'walls', id: w.id, set: { end: w.start }, unset: [] }])).toBe('INVALID')
    expect(code(homeScene, [{ type: 'put', kind: 'openings', entity: door('d2', 'nope', 0, 0) }])).toBe('MISSING_PARENT')
    expect(code(homeScene, [{ type: 'put', kind: 'photos', entity: { id: 'ph', roomId: 'nope', imageId: 'img', width: 1, height: 1 } }])).toBe('MISSING_PARENT')
    expect(code(homeScene, [{ type: 'patch', kind: 'fixtures', id: 'fixture-tall', set: { levelId: 'nope' }, unset: [] }])).toBe('MISSING_PARENT')
    expect(code(homeScene, [{ type: 'patch', kind: 'openings', id: 'door-bath', set: { position: { wallId: 'nope', x: 0, y: 0 } }, unset: [] }])).toBe('MISSING_PARENT')
  })

  it('한 묶음 안에서 중간에 길이가 0이 되는 것은 받아들인다', () => {
    const w = homeScene.walls['wall-top']!
    // 벽 방향 뒤집기: 첫 patch 뒤에는 두 끝이 같다.
    const outcome = ok(homeScene, [
      { type: 'patch', kind: 'walls', id: w.id, set: { start: w.end }, unset: [] },
      { type: 'patch', kind: 'walls', id: w.id, set: { end: w.start }, unset: [] },
    ])
    expect(outcome.scene.walls[w.id]).toMatchObject({ start: w.end, end: w.start })
  })

  it('묶음의 마지막 변경이 잘못되면 앞의 것도 남지 않는다', () => {
    const outcome = checkBatch(homeScene, [
      { type: 'put', kind: 'rooms', entity: { ...homeScene.rooms['room-3']!, id: 'room-new' } },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: { name: '새 이름' }, unset: [] },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: { name: 3 }, unset: [] },
    ])
    expect(outcome.ok).toBe(false)
    expect(homeScene.rooms['room-living']!.name).toBe('거실')
    expect(homeScene.rooms['room-new']).toBeUndefined()
  })

  it('형식이 잘못된 입력은 던지지 않고 MALFORMED로 거절한다', () => {
    const cases: unknown[] = [
      null, 3, 'x', [], { type: 'put', kind: 'walls' }, { type: 'put', kind: 'bogus', entity: { id: 'a' } },
      { type: 'put', kind: 'walls', entity: { id: 3 } }, { type: 'move', kind: 'walls', id: 'a' },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: { name: 'a' } },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: [], unset: 3 },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: null, unset: [] },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: {}, unset: [], origin: 'user' },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: {}, unset: [], expect: { name: 'a' } },
      { type: 'patch', kind: 'rooms', id: 'room-living', set: {}, unset: [], expect: { name: [1, 2] } },
      { type: 'remove', kind: 'rooms', id: 5 },
      { type: 'remove', kind: 'rooms', id: 'room-living', expect: { entity: {}, children: 'a' } },
      { type: 'patch', kind: 'toString', id: 'a', set: {}, unset: [] },
    ]
    for (const c of cases) expect(code(homeScene, [c]), JSON.stringify(c)).toBe('MALFORMED')
    expect(checkBatch(homeScene, 'x' as never)).toMatchObject({ ok: false, rejection: { code: 'MALFORMED', index: null } })
  })

  it('__proto__ id의 put은 장면의 표를 망가뜨리지 않고 거절한다', () => {
    const entity = { ...homeScene.rooms['room-3']!, id: '__proto__' }
    expect(code(homeScene, [JSON.parse(JSON.stringify({ type: 'put', kind: 'rooms', entity }))])).toBe('INVALID')
    expect(Object.getPrototypeOf(homeScene.rooms)).toBe(Object.prototype)
  })

  it('변경이 너무 많으면 거절한다', () => {
    const many = Array.from({ length: MAX_BATCH_CHANGES + 1 }, () => ({ type: 'remove', kind: 'rooms', id: 'nope' }))
    expect(code(homeScene, many)).toBe('TOO_MANY')
  })
})

describe('동시 편집(기준 3, 4)', () => {
  it('두 사람이 벽의 양 끝을 하나로 모으면 나중 묶음만 거절한다', () => {
    const w = homeScene.walls['wall-entrance-shaft']!
    const mid = { x: 5800, y: 500 }
    const a: WireChange[] = [{ type: 'patch', kind: 'walls', id: w.id, set: { start: mid }, unset: [] }]
    const b: WireChange[] = [{ type: 'patch', kind: 'walls', id: w.id, set: { end: mid }, unset: [] }]
    expect(code(ok(homeScene, a).scene, b)).toBe('INVALID')
    expect(code(ok(homeScene, b).scene, a)).toBe('INVALID')
  })

  it('실제 명령으로 두 사람이 양 끝 모서리를 같은 점으로 옮기면 나중 것만 거절한다', () => {
    const w = homeScene.walls['wall-entrance-shaft']!
    const mid = { x: 5800, y: 500 }
    const a = moveCorner(homeScene, L, w.start, mid)
    const b = moveCorner(homeScene, L, w.end, mid)
    expect(code(ok(homeScene, a).scene, b)).toBe('INVALID')
  })

  it('벽을 지우면 적용하는 순간의 문·창까지 지운다', () => {
    const remove = removeEntity(homeScene, 'walls', 'wall-middle') // 명령을 만든 시점의 문 둘만 담는다
    const withDoor = applyChanges(homeScene, addEntity(homeScene, 'openings', door('late-door', 'wall-middle', 1000, 3100)))
    const outcome = ok(withDoor, remove)
    expect(outcome.scene.openings['late-door']).toBeUndefined()
    expect(outcome.changes).toContainEqual({ type: 'remove', kind: 'openings', id: 'late-door' })
    // 문 삭제가 벽 삭제보다 먼저 온다. 받은 쪽이 applyChanges로 적용해도 같다.
    const order = outcome.changes.map((c) => (c.type === 'put' ? c.entity.id : c.id))
    expect(order.indexOf('late-door')).toBeLessThan(order.indexOf('wall-middle'))
    expect(applyChanges(withDoor, outcome.changes)).toEqual(outcome.scene)
  })

  it('방을 지우면 적용하는 순간의 사진까지, 층을 지우면 딸린 것 모두를 지운다', () => {
    const photo = { id: 'ph', roomId: 'room-living', imageId: 'img', width: 10, height: 10 }
    const withPhoto = applyChanges(homeScene, addEntity(homeScene, 'photos', photo))
    expect(ok(withPhoto, removeEntity(homeScene, 'rooms', 'room-living')).scene.photos.ph).toBeUndefined()
    const all = ok(withPhoto, [{ type: 'remove', kind: 'levels', id: L }]).scene
    for (const kind of ['walls', 'openings', 'dividers', 'rooms', 'fixtures', 'placements', 'photos'] as const) {
      expect(Object.keys(all[kind])).toEqual([])
    }
  })

  it('조건 없는 편집이 지워진 요소를 고치면 묶음 전체를 거절한다(삭제가 이긴다)', () => {
    const gone = applyChanges(homeScene, removeEntity(homeScene, 'rooms', 'room-living'))
    expect(code(gone, updateEntity(homeScene, 'rooms', 'room-living', { name: 'x' }))).toBe('GONE')
  })

  it('벽 삭제 뒤에 도착한 나누기는 반쪽을 되살리지 않고 거절된다', () => {
    const split = splitLine(homeScene, 'walls', 'wall-middle', 1000, 'half')
    const removed = ok(homeScene, removeEntity(homeScene, 'walls', 'wall-middle')).scene
    expect(code(removed, split)).toBe('GONE')
  })

  it('없는 요소의 remove는 건너뛰고 알린다(같은 것을 동시에 지운 경우)', () => {
    const remove = removeEntity(homeScene, 'fixtures', 'fixture-tall')
    const once = ok(homeScene, remove).scene
    const twice = ok(once, remove)
    expect(twice.changes).toEqual([])
    expect(twice.notes).toEqual([{ code: 'GONE', index: 0, kind: 'fixtures', id: 'fixture-tall' }])
  })
})

describe('조건부 변경(기준 5)', () => {
  it('값이 다른 필드만 건너뛰고, 객체 값은 내용으로 비교한다', () => {
    const p = homeScene.fixtures['fixture-tall']!
    const outcome = ok(homeScene, [{
      type: 'patch', kind: 'fixtures', id: p.id, set: { name: 'a', size: { width: 1, depth: 1, height: 1 } }, unset: [],
      // 키 순서가 달라도 같은 값이다.
      expect: { name: ['다른 이름'], size: [{ height: p.size.height, depth: p.size.depth, width: p.size.width }] },
    }], UNDO)
    expect(outcome.scene.fixtures[p.id]!.name).toBe(p.name)
    expect(outcome.scene.fixtures[p.id]!.size).toEqual({ width: 1, depth: 1, height: 1 })
    expect(outcome.notes).toEqual([{ code: 'CHANGED', index: 0, kind: 'fixtures', id: p.id, fields: ['name'] }])
    expect(outcome.changes).toEqual([{ type: 'patch', kind: 'fixtures', id: p.id, set: { size: { width: 1, depth: 1, height: 1 } }, unset: [] }])
  })

  it('빈 기대값은 값이 없을 때만이다. 필드를 건너뛰면 그 출처도 함께 건너뛴다', () => {
    const room = homeScene.rooms['room-living']!
    expect(room.wallColor).toBeUndefined()
    const set = { wallColor: '#ffffff', 'provenance.wallColor': { source: 'ai' } }
    const fresh = ok(homeScene, [{ type: 'patch', kind: 'rooms', id: room.id, set, unset: [], expect: { wallColor: [] } }], UNDO)
    expect(fresh.scene.rooms[room.id]!.wallColor).toBe('#ffffff')
    const skipped = ok(fresh.scene, [{ type: 'patch', kind: 'rooms', id: room.id, set: { wallColor: '#000000', 'provenance.wallColor': { source: 'user' } }, unset: [], expect: { wallColor: [] } }], UNDO)
    expect(skipped.changes).toEqual([])
    expect(skipped.scene.rooms[room.id]).toEqual(fresh.scene.rooms[room.id])
  })

  it('배치의 item과 size는 함께 판정한다', () => {
    let s = applyChanges(homeScene, place(homeScene, 'p'))
    s = applyChanges(s, [{ type: 'put', kind: 'furnitureVersions', entity: VERSIONS[1]! }])
    const p = s.placements.p!
    const outcome = ok(s, [{
      type: 'patch', kind: 'placements', id: 'p', unset: [],
      set: { item: { type: 'furniture', variantVersionId: VERSIONS[1]!.id }, size: VERSIONS[1]!.size },
      // size는 맞지만 item이 다르므로 둘 다 건너뛴다.
      expect: { item: [{ type: 'furniture', variantVersionId: 'other' }], size: [p.size] },
    }], UNDO)
    expect(outcome.scene.placements.p).toEqual(p)
    expect(outcome.notes[0]).toMatchObject({ code: 'CHANGED', fields: ['item', 'size'] })
  })

  it('벽 끝이 하나라도 달라졌으면 묶음 전체를 거절한다', () => {
    const w = homeScene.walls['wall-room3-right']!
    expect(code(homeScene, [
      { type: 'patch', kind: 'rooms', id: 'room-3', set: { name: 'x' }, unset: [], expect: { name: ['방 3'] } },
      { type: 'patch', kind: 'walls', id: w.id, set: { start: { x: 1, y: 1 } }, unset: [], expect: { start: [{ x: 0, y: 0 }] } },
    ], UNDO)).toBe('ENDPOINT_CHANGED')
    // 끝이 아닌 필드(두께)는 그 필드만 건너뛴다.
    const thick = ok(homeScene, [{ type: 'patch', kind: 'walls', id: w.id, set: { thickness: 1 }, unset: [], expect: { thickness: [3] } }], UNDO)
    expect(thick.changes).toEqual([])
  })

  it('조건부 patch가 지워진 요소를 고치면 건너뛰고 알린다', () => {
    const gone = applyChanges(homeScene, removeEntity(homeScene, 'rooms', 'room-living'))
    const outcome = ok(gone, [{ type: 'patch', kind: 'rooms', id: 'room-living', set: { name: 'x' }, unset: [], expect: { name: ['거실'] } }], UNDO)
    expect(outcome.notes).toEqual([{ code: 'GONE', index: 0, kind: 'rooms', id: 'room-living' }])
  })

  it('조건부 remove는 내용이 같고 딸린 요소가 목록 안일 때만 지운다', () => {
    const wall = { id: 'nw', levelId: L, start: { x: 100, y: 1000 }, end: { x: 2000, y: 1000 }, thickness: 100 }
    const s = applyChanges(homeScene, addEntity(homeScene, 'walls', wall))
    const remove: WireChange = { type: 'remove', kind: 'walls', id: 'nw', expect: { entity: s.walls.nw!, children: [] } }
    expect(ok(s, [remove], UNDO).scene.walls.nw).toBeUndefined()
    const withDoor = applyChanges(s, addEntity(s, 'openings', door('od', 'nw', 1000, 1000)))
    const kept = ok(withDoor, [remove], UNDO)
    expect(kept.scene.walls.nw).toBeDefined()
    expect(kept.notes.map((n) => n.code)).toEqual(['HAS_NEW_CHILDREN'])
    expect(ok(withDoor, [{ ...remove, expect: { entity: s.walls.nw!, children: ['od'] } }], UNDO).scene.openings.od).toBeUndefined()
    const moved = applyChanges(s, updateEntity(s, 'walls', 'nw', { thickness: 150 }))
    expect(ok(moved, [remove], UNDO).notes.map((n) => n.code)).toEqual(['CHANGED'])
  })
})

describe('맞닿은 벽 쌍의 한도', () => {
  /** 두꺼운 벽 n개가 서로 파묻힌 장면. 교차는 없고 모든 쌍이 맞닿는다(n(n-1)/2쌍). */
  const buried = (n: number): Change[] => Array.from({ length: n }, (_, i) => ({
    type: 'put', kind: 'walls',
    entity: { id: `b${i}`, levelId: L, start: { x: 30_000, y: 30_000 + i * 20 }, end: { x: 35_000, y: 30_000 + i * 20 }, thickness: 1000 },
  }))
  const pairs = (n: number) => (n * (n - 1)) / 2
  /** 예시 집의 맞닿은 쌍에 더해 처음으로 한도를 넘는 벽 수 */
  const n = Array.from({ length: 100 }, (_, i) => i).find((i) => countContacts(homeScene) + pairs(i) > SCENE_LIMITS.contacts)!

  it('예시 집과 기존 시험 장면은 한도 안이다', () => {
    expect(countContacts(homeScene)).toBeLessThanOrEqual(SCENE_LIMITS.contacts)
    expect(countCrossings(homeScene)).toBeLessThanOrEqual(STORED_SCENE_LIMITS.crossings)
  })

  it('선 수와 교차가 한도 안이어도 맞닿은 쌍이 한도를 넘게 되면 거절한다', () => {
    const changes = buried(n)
    expect(changes.length).toBeLessThan(STORED_SCENE_LIMITS.lines)
    expect(countCrossings(applyChanges(homeScene, changes))).toBe(0)
    const outcome = checkBatch(homeScene, changes)
    expect(outcome).toMatchObject({ ok: false, rejection: { code: 'LIMIT', index: null } })
    if (!outcome.ok) expect(outcome.rejection.reason).toContain('contacts')
    expect(code(homeScene, buried(n - 1))).toBe('OK')
  })

  it('맞닿은 쌍이 이미 한도를 넘은 장면은 그 수가 늘 때만 거절한다', () => {
    const legacy = applyChanges(homeScene, buried(n))
    const before = countContacts(legacy)
    expect(before).toBeGreaterThan(SCENE_LIMITS.contacts)
    const b0 = legacy.walls.b0!
    // 선이 아닌 편집
    expect(code(legacy, [{ type: 'patch', kind: 'rooms', id: 'room-living', set: { name: 'x' }, unset: [] }])).toBe('OK')
    // 맞닿은 쌍의 수가 같은 선 편집(벽 하나를 조금 평행 이동)
    const shifted = { start: { ...b0.start, y: b0.start.y + 5 }, end: { ...b0.end, y: b0.end.y + 5 } }
    expect(countContacts(applyChanges(legacy, [{ type: 'patch', kind: 'walls', id: 'b0', set: shifted, unset: [] }]))).toBe(before)
    expect(code(legacy, [{ type: 'patch', kind: 'walls', id: 'b0', set: shifted, unset: [] }])).toBe('OK')
    // 맞닿은 쌍을 줄이는 편집
    expect(code(legacy, [{ type: 'remove', kind: 'walls', id: 'b0' }])).toBe('OK')
    // 맞닿은 쌍을 늘리는 편집
    expect(code(legacy, [{ type: 'put', kind: 'walls', entity: { id: 'more', levelId: L, start: { x: 31_000, y: 30_000 }, end: { x: 32_000, y: 30_000 }, thickness: 1000 } }])).toBe('LIMIT')
  })
})

describe('조건을 허용하지 않는 묶음', () => {
  it('옵션이 없으면 일반 편집으로 보고 expect가 붙은 변경을 MALFORMED로 거절한다(빈 expect로 5.1을 비켜 가지 못하게)', () => {
    const removed = ok(homeScene, removeEntity(homeScene, 'walls', 'wall-middle')).scene
    const split = splitLine(homeScene, 'walls', 'wall-middle', 1000, 'half')
      .map((c) => (c.type === 'patch' ? { ...c, expect: {} } : c)) as WireChange[]
    expect(checkBatch(removed, split)).toMatchObject({ ok: false, rejection: { code: 'MALFORMED' } })
    expect(checkBatch(removed, split, { conditional: false })).toMatchObject({ ok: false, rejection: { code: 'MALFORMED' } })
    const remove: WireChange = { type: 'remove', kind: 'rooms', id: 'room-living', expect: { entity: homeScene.rooms['room-living']!, children: [] } }
    expect(checkBatch(homeScene, [remove])).toMatchObject({ ok: false, rejection: { code: 'MALFORMED', index: 0 } })
    // 실행 취소·다시 실행만 conditional: true로 부른다. 그러면 지워진 벽의 patch는 건너뛰고 알린다.
    expect(code(removed, split, UNDO)).toBe('OK')
    expect(code(homeScene, [remove], UNDO)).toBe('OK')
    // 조건이 없는 일반 편집은 옵션 없이 받아들인다.
    expect(checkBatch(homeScene, updateEntity(homeScene, 'rooms', 'room-living', { name: 'x' })).ok).toBe(true)
  })
})

describe('출처와 사용자 값', () => {
  it('AI patch가 사용자 값을 건너뛰면 USER_VALUE로 알리고 보낼 변경에서 뺀다', () => {
    const ai: WireChange = {
      type: 'patch', kind: 'rooms', id: 'room-living', origin: 'ai', unset: [],
      set: { name: 'AI 이름', 'provenance.name': { source: 'ai' }, wallColor: '#123456', 'provenance.wallColor': { source: 'ai' } },
    }
    const outcome = ok(homeScene, [ai])
    expect(outcome.scene.rooms['room-living']!.name).toBe('거실')
    expect(outcome.scene.rooms['room-living']!.wallColor).toBe('#123456')
    expect(outcome.notes).toEqual([{ code: 'USER_VALUE', index: 0, kind: 'rooms', id: 'room-living', fields: ['name'] }])
    expect(outcome.changes).toEqual([{
      type: 'patch', kind: 'rooms', id: 'room-living', origin: 'ai', unset: [],
      set: { wallColor: '#123456', 'provenance.wallColor': { source: 'ai' } },
    }])
    expect(applyChanges(homeScene, outcome.changes)).toEqual(outcome.scene)
  })
})

describe('가구 사본', () => {
  it('같은 내용의 put은 성공하고 알리며, 다른 내용이면 거절한다. 대표 사진만 다르면 같은 사본이다', () => {
    const v = VERSIONS[0]!
    const s = applyChanges(homeScene, place(homeScene, 'p'))
    const same = ok(s, [{ type: 'put', kind: 'furnitureVersions', entity: { ...v } }])
    expect(same.notes).toEqual([{ code: 'SAME_VERSION', index: 0, kind: 'furnitureVersions', id: v.id }])
    expect(same.changes).toEqual([])
    expect(code(s, [{ type: 'put', kind: 'furnitureVersions', entity: { ...v, image: 'other-image' } }])).toBe('OK')
    expect(code(s, [{ type: 'put', kind: 'furnitureVersions', entity: { ...v, name: '다른 이름' } }])).toBe('DIFFERENT_VERSION')
  })

  it('사본 patch는 거절하고, 쓰이는 사본의 remove는 건너뛰고 알린다', () => {
    const v = VERSIONS[0]!
    const s = applyChanges(homeScene, place(homeScene, 'p'))
    expect(code(s, [{ type: 'patch', kind: 'furnitureVersions', id: v.id, set: { name: 'x' }, unset: [] }])).toBe('IMMUTABLE')
    const removed = ok(s, [{ type: 'remove', kind: 'furnitureVersions', id: v.id }])
    expect(removed.scene.furnitureVersions[v.id]).toBeDefined()
    expect(removed.notes).toEqual([{ code: 'VERSION_IN_USE', index: 0, kind: 'furnitureVersions', id: v.id }])
    // 같은 묶음에서 배치를 먼저 지우면 사본도 지울 수 있다.
    const both = ok(s, [{ type: 'remove', kind: 'placements', id: 'p' }, { type: 'remove', kind: 'furnitureVersions', id: v.id }])
    expect(both.scene.furnitureVersions[v.id]).toBeUndefined()
  })

  it('사본 없는 새 배치 put과 크기가 사본과 다른 배치를 거절한다', () => {
    const changes = place(homeScene, 'p')
    const placement = changes.find((c) => c.kind === 'placements')! as Extract<Change, { type: 'put' }>
    expect(code(homeScene, [placement])).toBe('MISSING_PARENT')
    // 사본이 배치보다 뒤에 와도 거절한다.
    expect(code(homeScene, [placement, changes[0]!])).toBe('MISSING_PARENT')
    expect(code(homeScene, [changes[0]!, { ...placement, entity: { ...placement.entity, size: { width: 1, depth: 1, height: 1 } } }])).toBe('MISSING_PARENT')
    expect(code(homeScene, changes)).toBe('OK')
  })

  it('사본 없이 item만 바꾸는 patch를 거절하고, 교체 명령은 받아들인다', () => {
    const s = applyChanges(homeScene, place(homeScene, 'p'))
    const swap = { item: { type: 'furniture', variantVersionId: VERSIONS[1]!.id }, size: VERSIONS[1]!.size }
    expect(code(s, [{ type: 'patch', kind: 'placements', id: 'p', set: swap, unset: [] }])).toBe('MISSING_PARENT')
    expect(code(s, replaceItem(s, 'p', { version: VERSIONS[1]! }))).toBe('OK')
  })

  it('사본이 없는 옛 배치도 위치는 고칠 수 있다', () => {
    const s = applyChanges(homeScene, place(homeScene, 'p'))
    const orphan = { ...s, furnitureVersions: {} }
    expect(code(orphan, [{ type: 'patch', kind: 'placements', id: 'p', set: { rotation: 90 }, unset: [] }])).toBe('OK')
  })
})

describe('장면 크기 한도', () => {
  const dividers = (n: number, from = 0): WireChange[] => Array.from({ length: n }, (_, i) => ({
    type: 'put', kind: 'dividers',
    entity: { id: `d${from + i}`, levelId: L, start: { x: (from + i) * 10, y: 100_000 }, end: { x: (from + i) * 10, y: 100_005 } },
  }))
  const lines = Object.keys(homeScene.walls).length + Object.keys(homeScene.dividers).length

  it('장면이 한도보다 커지는 묶음을 거절한다', () => {
    expect(code(homeScene, dividers(STORED_SCENE_LIMITS.lines - lines))).toBe('OK')
    expect(code(homeScene, dividers(STORED_SCENE_LIMITS.lines - lines + 1))).toBe('LIMIT')
  })

  it('이미 한도를 넘은 장면은 더 커질 때만 거절한다', () => {
    const over = ok(homeScene, dividers(STORED_SCENE_LIMITS.lines - lines)).scene
    const legacy = applyChanges(over, dividers(5, 10_000) as Change[])
    expect(code(legacy, [{ type: 'patch', kind: 'rooms', id: 'room-living', set: { name: 'x' }, unset: [] }])).toBe('OK')
    expect(code(legacy, [{ type: 'remove', kind: 'dividers', id: 'd0' }])).toBe('OK')
    expect(code(legacy, dividers(1, 20_000))).toBe('LIMIT')
  })

  it('교차가 한도를 넘게 되는 묶음을 거절한다', () => {
    const n = Math.ceil(Math.sqrt(STORED_SCENE_LIMITS.crossings + 1))
    const grid: WireChange[] = []
    for (let i = 0; i < n; i++) {
      grid.push({ type: 'put', kind: 'walls', entity: { id: `h${i}`, levelId: L, start: { x: 20_000, y: 20_000 + i * 100 }, end: { x: 20_000 + n * 100, y: 20_000 + i * 100 }, thickness: 10 } })
      grid.push({ type: 'put', kind: 'walls', entity: { id: `v${i}`, levelId: L, start: { x: 20_050 + i * 100, y: 19_900 }, end: { x: 20_050 + i * 100, y: 20_000 + n * 100 }, thickness: 10 } })
    }
    const outcome = checkBatch(homeScene, grid)
    expect(outcome).toMatchObject({ ok: false, rejection: { code: 'LIMIT', index: null } })
    if (outcome.ok) return
    expect(outcome.rejection.reason).toContain('crossings')
  })

  it('교차가 이미 한도를 넘은 장면은 교차가 늘 때만 거절한다', () => {
    const n = Math.ceil(Math.sqrt(STORED_SCENE_LIMITS.crossings + 1))
    const grid: Change[] = []
    for (let i = 0; i < n; i++) {
      grid.push({ type: 'put', kind: 'walls', entity: { id: `h${i}`, levelId: L, start: { x: 20_000, y: 20_000 + i * 100 }, end: { x: 20_000 + n * 100, y: 20_000 + i * 100 }, thickness: 10 } })
      grid.push({ type: 'put', kind: 'walls', entity: { id: `v${i}`, levelId: L, start: { x: 20_050 + i * 100, y: 19_900 }, end: { x: 20_050 + i * 100, y: 20_000 + n * 100 }, thickness: 10 } })
    }
    const legacy = applyChanges(homeScene, grid)
    const h0 = legacy.walls.h0!
    // 선이 아닌 편집
    expect(code(legacy, [{ type: 'patch', kind: 'rooms', id: 'room-living', set: { name: 'x' }, unset: [] }])).toBe('OK')
    // 교차 수가 같은 선 편집(가로선을 조금 평행 이동)
    expect(code(legacy, [{ type: 'patch', kind: 'walls', id: 'h0', set: { start: { ...h0.start, y: h0.start.y + 10 }, end: { ...h0.end, y: h0.end.y + 10 } }, unset: [] }])).toBe('OK')
    // 교차를 줄이는 편집
    expect(code(legacy, [{ type: 'remove', kind: 'walls', id: 'v0' }])).toBe('OK')
    // 교차를 하나 더하는 편집
    expect(code(legacy, [{ type: 'put', kind: 'walls', entity: { id: 'cross', levelId: L, start: { x: 20_010, y: 19_950 }, end: { x: 20_010, y: 20_050 }, thickness: 10 } }])).toBe('LIMIT')
  })
})

/** 같은 시드는 같은 수열을 낸다. 실패하면 시드로 재현한다. */
function rng(seed: number) {
  let s = seed >>> 0
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)] }
}

/** 실제 편집 명령으로 무작위 변경을 만든다. 명령이 거절하면 null */
function randomEdit(scene: Scene, r: ReturnType<typeof rng>, n: number): Change[] | null {
  const origin: EditOrigin = r.next() < 0.25 ? { source: 'ai', confidence: 0.5 } : { source: 'user' }
  const pick = (kind: 'walls' | 'rooms' | 'placements' | 'openings' | 'fixtures') => r.pick(Object.keys(scene[kind]))
  try {
    switch (r.int(10)) {
      case 0: { const id = pick('rooms'); return id ? updateEntity(scene, 'rooms', id, { name: `방${r.int(5)}` }, origin) : null }
      case 1: { const id = pick('walls'); return id ? moveLine(scene, 'walls', id, { x: r.int(5) * 50 - 100, y: r.int(5) * 50 - 100 }) : null }
      case 2: {
        const id = pick('walls')
        const w = id && scene.walls[id]
        return w ? moveCorner(scene, L, w.start, { x: w.start.x + r.int(3) * 100 - 100, y: w.start.y + r.int(3) * 100 - 100 }) : null
      }
      case 3: { const id = pick('walls'); return id ? splitLine(scene, 'walls', id, 300, `s${n}`) : null }
      case 4: { const id = pick('walls'); return id ? removeEntity(scene, 'walls', id) : null }
      case 5: return place(scene, `p${n}`, r.pick(VERSIONS)!)
      case 6: { const id = pick('placements'); return id ? replaceItem(scene, id, { version: r.pick(VERSIONS)! }) : null }
      case 7: { const id = pick('placements'); return id ? removeEntity(scene, 'placements', id) : null }
      case 8: { const id = pick('fixtures'); return id ? updateEntity(scene, 'fixtures', id, { name: `설비${r.int(3)}` }, origin) : null }
      default: { const id = pick('rooms'); return id ? removeEntity(scene, 'rooms', id) : null }
    }
  } catch (error) {
    if (error instanceof SceneError) return null
    throw error
  }
}

describe('기존 명령과의 호환(기준 6)', () => {
  it('명령이 만든 묶음은 만든 장면에서 받아들여지고, 결과가 applyChanges와 같다', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const r = rng(seed)
      let scene = homeScene
      for (let step = 0; step < 60; step++) {
        const changes = randomEdit(scene, r, step)
        if (!changes) continue
        const outcome = checkBatch(scene, changes)
        if (!outcome.ok) throw new Error(`시드 ${seed} 단계 ${step}: ${outcome.rejection.code} ${outcome.rejection.reason}`)
        expect(outcome.scene, `시드 ${seed} 단계 ${step}`).toEqual(applyChanges(scene, changes))
        expect(applyChanges(scene, outcome.changes)).toEqual(outcome.scene)
        scene = outcome.scene
      }
    }
  })

  it('늦게 도착한 묶음도 받아들이거나 이유와 함께 거절하며, 받아들인 장면에 참조 오류나 길이 0이 없다', async () => {
    const { validateScene } = await import('../src/index.ts')
    const counts = { accepted: 0, rejected: 0 }
    for (let seed = 1; seed <= 30; seed++) {
      const r = rng(seed * 7919)
      let server = homeScene
      const seen: Scene[] = [server]
      // 여러 사람이 몇 단계 전의 장면을 보고 만든 묶음이 차례로 도착한다.
      for (let step = 0; step < 40; step++) {
        const edits = [0, 1, 2].map((k) => randomEdit(seen[Math.max(0, seen.length - 1 - r.int(6))]!, r, step * 3 + k))
        for (const changes of edits) {
          if (!changes || changes.length === 0) continue
          const outcome = checkBatch(server, changes)
          counts[outcome.ok ? 'accepted' : 'rejected'] += 1
          if (!outcome.ok) continue
          server = outcome.scene
          seen.push(server)
        }
        const broken = validateScene(server).filter((i) => i.code === 'MISSING_REFERENCE' || i.code === 'ZERO_LENGTH' || i.code === 'FURNITURE_VERSION_MISSING')
        expect(broken, `시드 ${seed} 단계 ${step}`).toEqual([])
      }
    }
    // 시험이 실제로 겹친 편집을 다루는지: 받아들인 것과 거절한 것이 모두 충분히 있다.
    expect(counts.accepted).toBeGreaterThan(1000)
    expect(counts.rejected).toBeGreaterThan(20)
  })

  it('무작위로 망가뜨린 입력에도 던지지 않는다', () => {
    const r = rng(42)
    const values: unknown[] = [null, undefined, 0, -1, 'x', '__proto__', [], {}, { x: 1, y: 2 }, [1], true]
    for (let i = 0; i < 2000; i++) {
      const edit = randomEdit(homeScene, r, i)
      const base = r.pick(edit?.length ? edit : [{ type: 'remove', kind: 'walls', id: 'wall-top' }])!
      const c = JSON.parse(JSON.stringify(base)) as Record<string, unknown>
      const target = r.next() < 0.5 && typeof c.entity === 'object' ? c.entity as Record<string, unknown> : c
      const keys = Object.keys(target)
      target[r.pick(keys)!] = r.pick(values)
      expect(() => checkBatch(homeScene, [c] as never)).not.toThrow()
    }
  })
})
