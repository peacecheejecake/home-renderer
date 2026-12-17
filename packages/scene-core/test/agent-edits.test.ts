import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  SCENE_LIMITS, TOLERANCE, addEntity, applyChanges, detectRooms, distanceToSegment, drawLine, emptyScene, findEntity,
  findSizeProblem, invertChanges, isUserOwned, joinOpenEnds, kinds, moveCorner, moveLine, parseScene, removeEntity, runEdits,
  settleRooms, splitWall, updateEntity, validateScene,
  type BatchResult, type Change, type Edit, type EditOrigin, type Kind, type NewEntity, type Permissions, type Point,
  type Scene,
} from '../src/index.ts'

const p = (x: number, y: number): Point => ({ x, y })
const L = 'L'
const agent = { type: 'agent', name: 'Claude Code' } as const
const ai: EditOrigin = { source: 'ai' }

const apply = (scene: Scene, make: (s: Scene) => Change[]) => applyChanges(scene, make(scene))
function run(scene: Scene, edits: Edit[], allow?: Permissions) {
  const done = runEdits(scene, { actor: agent, label: '시험', ...(allow && { allow }) }, edits)
  if (!done.ok) throw new Error(`${done.index}: ${done.reason}`)
  return done
}
function fail(scene: Scene, edits: Edit[], allow?: Permissions) {
  const done = runEdits(scene, { actor: agent, label: '시험', ...(allow && { allow }) }, edits)
  if (done.ok) throw new Error('실패해야 합니다')
  return done
}
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const own = (kind: Kind, id: string, ...fields: string[]) => fields.map((field) => ({ kind, id, field }))
const item = (result: BatchResult, id: string) => result.applied.find((a) => a.id === id)
const fieldOf = (result: BatchResult, id: string, field: string) => item(result, id)?.fields.find((f) => f.field === field)

const empty = apply(emptyScene(), (s) => addEntity(s, 'levels', { id: L, name: '1층', elevation: 0, ceilingHeight: 2300 }))
const wall = (id: string, start: Point, end: Point) => ({ id, levelId: L, start, end, thickness: 100 })
/** 왼쪽 방, 오른쪽 방, 가운데 벽 m으로 된 집. origin이 벽을 그린 사람이다. */
function house(origin?: EditOrigin): Scene {
  let s = empty
  for (const w of [
    wall('t', p(0, 0), p(6000, 0)), wall('r', p(6000, 0), p(6000, 3000)), wall('b', p(6000, 3000), p(0, 3000)),
    wall('l', p(0, 3000), p(0, 0)), wall('m', p(3000, 0), p(3000, 3000)),
  ]) s = apply(s, (x) => addEntity(x, 'walls', w, origin))
  s = apply(s, (x) => addEntity(x, 'openings', {
    id: 'door', position: { wallId: 'm', ...p(3000, 1500) }, kind: 'door', width: 800, height: 2100, sillHeight: 0,
  }, origin))
  for (const [id, x] of [['left', 1500], ['right', 4500]] as const) {
    s = apply(s, (y) => addEntity(y, 'rooms', { id, levelId: L, name: id, type: 'other', anchor: p(x, 1500) }, origin))
  }
  return apply(s, (x) => addEntity(x, 'photos', { id: 'photo', roomId: 'left', imageId: 'img', width: 10, height: 10 }, origin))
}
const mine = house()
const drawnByAi = house(ai)

describe('명령의 출처', () => {
  it('출처를 주지 않으면 사용자 편집이다', () => {
    const changes = [
      ...moveLine(drawnByAi, 'walls', 'm', p(500, 0)), ...splitWall(drawnByAi, 't', 1000, 'n'),
      ...removeEntity(drawnByAi, 'walls', 'm'), ...moveCorner(drawnByAi, L, p(0, 0), p(-500, 0)),
    ]
    expect(changes.some((c) => 'origin' in c && c.origin)).toBe(false)
    const moved = apply(drawnByAi, (s) => moveLine(s, 'walls', 'm', p(500, 0)))
    expect(isUserOwned(moved.walls.m!, 'start')).toBe(true)
  })

  it('모든 명령이 ai 출처를 값마다 남기고, 변경을 JSON으로 옮길 수 있다', () => {
    const check = (changes: Change[], scene = drawnByAi) => {
      expect(changes.length).toBeGreaterThan(0)
      const after = applyChanges(scene, changes)
      expect(after).not.toBe(scene)
      expect(applyChanges(scene, json(changes))).toEqual(after)
      parseScene(json(after))
      for (const kind of kinds) {
        for (const e of Object.values(after[kind])) {
          if (kind === 'levels') continue
          for (const field of Object.keys(e)) if (field !== 'id' && field !== 'provenance') expect(isUserOwned(e, field), `${e.id}.${field}`).toBe(false)
        }
      }
    }
    check(moveLine(drawnByAi, 'walls', 'm', p(500, 0), ai))
    check(moveCorner(drawnByAi, L, p(0, 0), p(-500, 0), undefined, ai))
    check(splitWall(drawnByAi, 'm', 2500, 'n', ai))
    check(removeEntity(drawnByAi, 'walls', 'm', ai))
    const bare = apply(drawnByAi, (s) => removeEntity(s, 'rooms', 'left'))
    check(detectRooms(bare, L, ai), bare)
    check(drawLine(drawnByAi, 'walls', wall('n', p(1000, 0), p(1000, 3000)), ai))
    check(settleRooms(drawnByAi, L, drawLine(drawnByAi, 'walls', wall('n', p(1500, 0), p(1500, 3000)), ai), ai))
    const open = apply(drawnByAi, (s) => [
      ...addEntity(s, 'walls', wall('o', p(1500, 1000), p(1500, 2000)), ai), ...addEntity(s, 'walls', wall('n', p(0, 2030), p(3000, 2030)), ai)])
    check(joinOpenEnds(open, 'n', ai), open)
  })

  it('에이전트가 넣은 출처 기록은 믿지 않는다', () => {
    const { scene } = run(mine, [(e) => e.add('rooms', {
      id: 'x', levelId: L, name: 'x', type: 'other', anchor: p(1, 1), provenance: { name: { source: 'user' } },
    })])
    expect(scene.rooms.x!.provenance!.name).toEqual({ source: 'ai' })
  })
})

describe('사용자 값 보호', () => {
  it('시키지 않은 값은 건너뛰고, 시킨 값은 사용자 값으로 남기고, 나머지는 ai로 기록한다', () => {
    const base = apply(mine, (s) => updateEntity(s, 'rooms', 'left', { type: 'bedroom' }, ai))
    expect(base.rooms.left!.type).toBe('other')
    const { scene, result } = run(mine, [
      (e) => e.update('rooms', 'left', { name: '안방', type: 'bedroom', floorColor: '#aabbcc' }),
    ], { overwrite: own('rooms', 'left', 'name') })
    expect(scene.rooms.left).toMatchObject({ name: '안방', type: 'other', floorColor: '#aabbcc' })
    expect(scene.rooms.left!.provenance).toEqual({ floorColor: { source: 'ai' } })
    expect(fieldOf(result, 'left', 'name')).toEqual({ field: 'name', from: 'left', to: '안방', wasUserValue: true, followed: false })
    expect(result.skipped).toEqual([{
      action: 'update', kind: 'rooms', id: 'left', reason: 'PROTECTED', edit: 0, needs: { overwrite: own('rooms', 'left', 'type'), remove: [] },
    }])
  })

  it('ai가 정한 값이나 새 요소의 값도 시킨 것이면 사용자 값이 되고, 이후 자동 작업이 덮지 않는다', () => {
    const { scene } = run(drawnByAi, [
      (e) => e.update('rooms', 'left', { name: '안방' }),
      (e) => e.add('rooms', { id: 'x', levelId: L, name: '창고', type: 'other', anchor: p(9000, 1) }),
    ], { overwrite: [...own('rooms', 'left', 'name'), ...own('rooms', 'x', 'name')] })
    expect([isUserOwned(scene.rooms.left!, 'name'), isUserOwned(scene.rooms.x!, 'name'), isUserOwned(scene.rooms.x!, 'type')]).toEqual([true, true, false])
    expect(run(scene, [(e) => e.update('rooms', 'left', { name: '다른 이름' })]).scene).toEqual(scene)
  })

  it('사용자가 비운 값도 지키고, 시켜서 비운 값은 사용자가 비운 것으로 남는다', () => {
    const cleared = apply(apply(mine, (s) => updateEntity(s, 'walls', 'm', { height: 2000 })), (s) => updateEntity(s, 'walls', 'm', { height: undefined }, {
      source: 'ai', allow: { overwrite: own('walls', 'm', 'height') } }))
    expect(cleared.walls.m).toMatchObject({ provenance: { height: { source: 'user' } } })
    expect(run(cleared, [(e) => e.update('walls', 'm', { height: 1000 })]).scene).toEqual(cleared)
  })

  it('"전부"를 뜻하는 허용은 받지 않는다', () => {
    for (const bad of [own('rooms', 'left', '*'), own('*' as Kind, 'left', 'name'), own('rooms', 'left', 'provenance'), own('rooms', 'left', 'constructor')]) {
      expect(fail(mine, [], { overwrite: bad })).toMatchObject({ index: null, code: 'INVALID' })
    }
    const { scene, result } = run(mine, [(e) => e.update('rooms', 'left', { name: 'x' })], { overwrite: own('rooms', '*', 'name') })
    expect(scene).toEqual(mine)
    expect(result.skipped).toHaveLength(1)
  })
})

describe('이어진 선의 이동', () => {
  const ends = { overwrite: own('walls', 'r', 'start', 'end') }

  it('시키지 않은 사용자 벽은 전혀 움직이지 않고, 필요한 허용을 알려준다', () => {
    const half = { overwrite: own('walls', 'r', 'start') }
    for (const allow of [undefined, half]) {
      const { scene, batch, result } = run(mine, [(e) => e.moveLine('walls', 'r', p(500, 0))], allow)
      expect(batch.changes).toEqual([])
      expect(scene).toEqual(mine)
      expect(result.skipped[0]).toMatchObject({ action: 'move', id: 'r', needs: { overwrite: own('walls', 'r', ...(allow ? ['end'] : ['start', 'end'])) } })
    }
  })

  it('시킨 벽을 따라 이어진 벽이 움직이고, 사용자 값은 사용자 값으로 남고, 결과에 적힌다', () => {
    const { scene, result } = run(mine, [(e) => e.moveLine('walls', 'r', p(500, 0))], ends)
    expect([scene.walls.r!.start, scene.walls.t!.end, scene.walls.b!.start]).toEqual([p(6500, 0), p(6500, 0), p(6500, 3000)])
    expect(fieldOf(result, 'r', 'start')).toMatchObject({ from: p(6000, 0), to: p(6500, 0), followed: false })
    expect(fieldOf(result, 't', 'end')).toMatchObject({ from: p(6000, 0), to: p(6500, 0), followed: true, wasUserValue: true })
    for (const [id, end] of [['r', 'start'], ['t', 'end'], ['b', 'start']] as const) expect(isUserOwned(scene.walls[id]!, end)).toBe(true)
    expect(result.issues.appeared).toEqual([])
  })

  it('ai가 놓은 벽이 따라 움직이면 ai 값으로 남는다', () => {
    const { scene } = run(drawnByAi, [(e) => e.moveLine('walls', 'r', p(500, 0))], ends)
    expect(isUserOwned(scene.walls.r!, 'start')).toBe(true)
    expect(isUserOwned(scene.walls.t!, 'end')).toBe(false)
  })

  it('좌표를 고치지 않고 벽을 따라간 문도 결과에 실제 자리로 적는다', () => {
    const { result, batch } = run(mine, [(e) => e.moveLine('walls', 'm', p(400, 0))], { overwrite: own('walls', 'm', 'start', 'end') })
    expect(batch.changes.some((c) => c.kind === 'openings')).toBe(false)
    expect(fieldOf(result, 'door', 'position')).toEqual({
      field: 'position', from: { wallId: 'm', ...p(3000, 1500) }, to: { wallId: 'm', ...p(3400, 1500) }, wasUserValue: true, followed: true,
    })
  })

  it('한 점에서 만나는 벽의 모서리를 옮기려면 모두 시켜야 한다', () => {
    const move: Edit = (e) => e.moveCorner(L, p(0, 0), p(-300, -300))
    const all = [...own('walls', 't', 'start'), ...own('walls', 'l', 'end')]
    expect(run(mine, [move], { overwrite: all.slice(0, 1) }).result.skipped[0]!.needs!.overwrite).toEqual(all.slice(1))
    const { scene } = run(mine, [move], { overwrite: all })
    expect([scene.walls.t!.start, scene.walls.l!.end]).toEqual([p(-300, -300), p(-300, -300)])
  })

  it('선이 떨어지거나 없어질 만큼 옮기면 잘못된 편집으로 거절한다. 사용자는 전처럼 옮길 수 있다', () => {
    const allow = { overwrite: own('walls', 'm', 'start', 'end') }
    expect(fail(mine, [(e) => e.moveLine('walls', 'm', p(9000, 0))], allow)).toMatchObject({ index: 0, code: 'INVALID' })
    expect(moveLine(mine, 'walls', 'm', p(9000, 0)).length).toBeGreaterThan(0)
    expect(fail(mine, [(e) => e.moveCorner(L, p(0, 0), p(5999, 0))], { overwrite: [...own('walls', 't', 'start'), ...own('walls', 'l', 'end')] }).code).toBe('INVALID')
    expect(fail(mine, [(e) => e.moveCorner(L, p(5, 5), p(0, 0))]).code).toBe('NOT_FOUND')
    expect(fail(mine, [(e) => e.moveLine('walls', 'm', p(NaN, 0))], allow).code).toBe('INVALID')
  })

  it('중간끼리 교차해 이어진 벽도 떼어 놓지 않는다', () => {
    let s = empty
    for (const w of [wall('a', p(0, 0), p(4000, 0)), wall('c', p(4000, 4000), p(0, 4000)), wall('d', p(0, 4000), p(0, 0)), wall('b', p(3900, -100), p(3900, 4100))]) {
      s = apply(s, (x) => addEntity(x, 'walls', w, ai))
    }
    expect(fail(s, [(e) => e.moveLine('walls', 'b', p(500, 0))])).toMatchObject({ index: 0, code: 'INVALID', reason: expect.stringContaining('떨어집니다') as string })
    expect(run(s, [(e) => e.moveLine('walls', 'b', p(-500, 0))]).scene.walls.b!.start).toEqual(p(3400, -100))
    // 교차하던 벽을 나누면 나뉜 벽 중 하나가 계속 만난다.
    expect(run(s, [(e) => e.splitWall('b', 2000, 'n')]).scene.walls.n).toBeDefined()
  })

  it('벽 끝이 닿아 있는 경계선을 벽에서 떼어 놓지 않는다', () => {
    const s = apply(drawnByAi, (x) => [
      ...addEntity(x, 'dividers', { id: 'd', levelId: L, start: p(0, 1000), end: p(3000, 1000) }, ai),
      ...addEntity(x, 'walls', wall('s', p(1500, 1000), p(1500, 3000)), ai)])
    expect(fail(s, [(e) => e.moveLine('dividers', 'd', p(0, -300))])).toMatchObject({ code: 'INVALID', reason: expect.stringContaining('떨어집니다') as string })
  })

  it('한 필드를 시켜서도 바꾸고 따라서도 움직였으면 시킨 것으로 적고, 문이 실제로 옮겨진 자리를 함께 적는다', () => {
    const { result } = run(mine, [
      (e) => e.moveLine('walls', 'r', p(500, 0)), (e) => e.moveCorner(L, p(6500, 0), p(6500, -200)),
      (e) => e.update('openings', 'door', { width: 700 }), (e) => e.moveLine('walls', 'm', p(400, 0)),
    ], { overwrite: [...own('walls', 'r', 'start', 'end'), ...own('walls', 't', 'end'), ...own('openings', 'door', 'width'), ...own('walls', 'm', 'start', 'end')] })
    expect(fieldOf(result, 't', 'end')).toMatchObject({ to: p(6500, -200), followed: false })
    expect(fieldOf(result, 'b', 'start')).toMatchObject({ followed: true })
    const reversed = run(mine, [(e) => e.moveCorner(L, p(6000, 0), p(6000, -200)), (e) => e.moveLine('walls', 'r', p(500, 0))],
      { overwrite: [...own('walls', 'r', 'start', 'end'), ...own('walls', 't', 'end')] })
    expect(fieldOf(reversed.result, 't', 'end')).toMatchObject({ to: p(6500, -200), followed: false })
    expect(item(result, 'door')!.fields.map((f) => [f.field, f.followed])).toEqual([['width', false], ['position', true]])
  })

  it('벽의 양 끝을 길이만큼 길이 방향으로 옮겨도 중간 상태 때문에 거절하지 않는다', () => {
    const alone = apply(empty, (s) => addEntity(s, 'walls', wall('a', p(0, 0), p(1000, 0))))
    const { scene } = run(alone, [(e) => e.moveLine('walls', 'a', p(1000, 0))], { overwrite: own('walls', 'a', 'start', 'end') })
    expect([scene.walls.a!.start, scene.walls.a!.end]).toEqual([p(1000, 0), p(2000, 0)])
  })

  it('벽 나누기는 벽의 끝을 시켜야 하고, 새 벽은 나머지 출처를 이어받고, 문은 따라간다', () => {
    const split: Edit = (e) => e.splitWall('m', 1000, 'n')
    expect(run(mine, [split])).toMatchObject({ scene: mine, result: { skipped: [{ action: 'split', needs: { overwrite: own('walls', 'm', 'end') } }] } })
    const { scene } = run(mine, [split], { overwrite: own('walls', 'm', 'end') })
    expect(scene.openings.door!.position.wallId).toBe('n')
    expect(isUserOwned(scene.openings.door!, 'position')).toBe(true)
    expect(isUserOwned(scene.walls.n!, 'thickness')).toBe(true)
    const byAi = run(drawnByAi, [split]).scene
    expect([byAi.walls.n!.provenance!.start, byAi.walls.n!.provenance!.thickness]).toEqual([{ source: 'ai' }, { source: 'ai' }])
  })

  it('열린 끝을 이으면 교차하던 벽이 떨어질 때는 잇지 않고 벽만 그린다', () => {
    const s = apply(drawnByAi, (x) => [
      ...addEntity(x, 'walls', wall('o', p(1000, 500), p(1000, 2040)), ai), ...addEntity(x, 'walls', wall('x', p(500, 2020), p(1500, 2020)), ai)])
    const { scene } = run(s, [(e) => e.draw('walls', wall('n', p(0, 2000), p(3000, 2000)))])
    expect([scene.walls.n !== undefined, scene.walls.o!.end]).toEqual([true, p(1000, 2040)])
  })

  it('새 벽에 닿은 사용자 벽의 열린 끝은 시켰을 때만 잇는다', () => {
    const open = apply(mine, (s) => addEntity(s, 'walls', wall('o', p(1000, 500), p(1000, 1970))))
    const draw: Edit = (e) => e.draw('walls', wall('n', p(0, 2000), p(3000, 2000)))
    const left = run(open, [draw])
    expect(left.scene.walls.o!.end).toEqual(p(1000, 1970))
    expect(left.result.skipped).toMatchObject([{ action: 'join', id: 'o', needs: { overwrite: own('walls', 'o', 'end') } }])
    expect(run(open, [draw], { overwrite: own('walls', 'o', 'end') }).scene.walls.o!.end).toEqual(p(1000, 2000))
  })
})

describe('선이 방의 기준점을 덮을 때', () => {
  const room = (id: string, x: number, y: number) => ({ id, levelId: L, name: id, type: 'other' as const, anchor: p(x, y) })
  /** 6000x4000 방을 x=2000에서 나눈다. 오른쪽이 넓다. */
  const split = (...rooms: ReturnType<typeof room>[]) => {
    let s = empty
    for (const w of [wall('t', p(0, 0), p(6000, 0)), wall('e', p(6000, 0), p(6000, 4000)), wall('b', p(6000, 4000), p(0, 4000)), wall('l', p(0, 4000), p(0, 0))]) {
      s = apply(s, (x) => addEntity(x, 'walls', w))
    }
    for (const one of rooms) s = apply(s, (x) => addEntity(x, 'rooms', one))
    const draw = (x: Scene, origin?: EditOrigin) => settleRooms(x, L, drawLine(x, 'walls', wall('m', p(2000, 0), p(2000, 4000)), origin), origin)
    const after = apply(s, (x) => draw(x))
    expect(Object.values(apply(s, (x) => draw(x, ai)).rooms).map((r) => r.anchor)).toEqual(Object.values(after.rooms).map((r) => r.anchor))
    return Object.fromEntries(Object.values(after.rooms).map((r) => [r.id in s.rooms ? r.id : '새 방', r.anchor.x > 2000 ? '오른쪽' : '왼쪽']))
  }

  it('넓은 쪽으로 옮기고, 남은 쪽에 새 방을 만든다', () => {
    expect(split(room('r', 2000, 1000))).toEqual({ r: '오른쪽', '새 방': '왼쪽' })
  })
  it('덮인 방이 둘이면 서로 다른 쪽으로 옮긴다', () => {
    expect(split(room('r', 2000, 1000), room('q', 2000, 3000))).toEqual({ r: '오른쪽', q: '왼쪽' })
  })
  it('덮이지 않은 방이 있는 쪽은 넓어도 고르지 않는다', () => {
    expect(split(room('r', 2000, 1000), room('q', 4000, 3000))).toEqual({ r: '왼쪽', q: '오른쪽' })
  })
})

describe('삭제', () => {
  it('함께 지워지는 사용자 요소까지 허용해야 지우고, 빠진 것을 알려준다', () => {
    const remove: Edit = (e) => e.remove('walls', 'm')
    const needs = (allow?: Permissions) => run(mine, [remove], allow).result.skipped[0]?.needs?.remove
    expect(needs()).toEqual([{ kind: 'openings', id: 'door' }, { kind: 'walls', id: 'm' }])
    expect(needs({ remove: [{ kind: 'walls', id: 'm' }] })).toEqual([{ kind: 'openings', id: 'door' }])
    const done = run(mine, [remove], { remove: needs()! })
    expect([done.scene.walls.m, done.scene.openings.door]).toEqual([undefined, undefined])
    expect(item(done.result, 'door')).toMatchObject({ type: 'removed' })
    expect(run(mine, [(e) => e.remove('rooms', 'left')], { remove: [{ kind: 'rooms', id: 'left' }] }).result.skipped[0]!.needs!.remove)
      .toEqual([{ kind: 'photos', id: 'photo' }])
    expect(run(mine, [(e) => e.remove('levels', L)]).result.skipped[0]!.needs!.remove).toHaveLength(10)
  })

  it('ai가 만든 것은 허용 없이 지우지만, 사용자가 한 필드라도 고쳤으면 지킨다', () => {
    const remove: Edit = (e) => e.remove('walls', 'm')
    expect(run(drawnByAi, [remove]).scene.walls.m).toBeUndefined()
    const edited = apply(drawnByAi, (s) => updateEntity(s, 'openings', 'door', { width: 900 }))
    expect(run(edited, [remove]).scene).toEqual(edited)
  })

  it('벽이 대신할 사용자의 경계선도 허용해야 지우고, 남는 구간은 사용자 것으로 남는다', () => {
    const divided = apply(mine, (s) => addEntity(s, 'dividers', { id: 'd', levelId: L, start: p(0, 1000), end: p(3000, 1000) }))
    const draw: Edit = (e) => e.draw('walls', wall('n', p(0, 1000), p(1000, 1000)))
    expect(run(divided, [draw])).toMatchObject({ scene: divided, result: { skipped: [{ action: 'draw', needs: { remove: [{ kind: 'dividers', id: 'd' }] } }] } })
    const { scene } = run(divided, [draw], { remove: [{ kind: 'dividers', id: 'd' }] })
    const [rest] = Object.values(scene.dividers)
    expect([rest!.start, rest!.provenance]).toEqual([p(1000, 1000), undefined])
    const byAi = apply(mine, (s) => addEntity(s, 'dividers', { id: 'd', levelId: L, start: p(0, 1000), end: p(3000, 1000) }, { source: 'document' }))
    expect(Object.values(run(byAi, [draw]).scene.dividers)[0]!.provenance!.start).toEqual({ source: 'document' })
  })
})

describe('묶음', () => {
  it('빈 집에서 방 두 개와 문을 만들고, 뒤 편집이 앞 편집의 요소를 가리킨다', () => {
    const { scene, batch, result } = run(empty, [
      ...[['a', p(0, 0), p(4000, 0)], ['b', p(4000, 0), p(4000, 3000)], ['c', p(4000, 3000), p(0, 3000)], ['d', p(0, 3000), p(0, 0)],
        ['e', p(2000, 0), p(2000, 3000)]].map(([id, start, end]): Edit => (e) => e.draw('walls', wall(id as string, start as Point, end as Point))),
      (e) => e.add('openings', { id: 'x', position: { wallId: 'e', ...p(2000, 1500) }, kind: 'door', width: 800, height: 2100, sillHeight: 0 }),
      (e) => e.update('rooms', Object.keys(e.scene.rooms)[0]!, { name: '침실' }),
    ])
    expect(Object.values(scene.rooms)).toHaveLength(2)
    expect(validateScene(scene)).toEqual([])
    expect(batch).toMatchObject({ actor: agent, label: '시험' })
    expect(batch.id).not.toBe('')
    expect(result.applied.every((a) => a.type === 'added')).toBe(true)
    expect(json(batch)).toEqual(batch)
    expect(applyChanges(empty, json(batch.changes))).toEqual(scene)
  })

  it('하나라도 잘못되면 몇 번째가 왜 잘못됐는지만 돌려준다', () => {
    const before = json(mine)
    const ok: Edit = (e) => e.add('rooms', { levelId: L, name: 'x', type: 'other', anchor: p(1, 1) })
    expect(fail(mine, [ok, ok, (e) => e.remove('walls', '없음')])).toMatchObject({ ok: false, index: 2, code: 'NOT_FOUND' })
    expect(fail(mine, [ok, (e) => e.add('rooms', { levelId: L, name: 'x', type: 'other', anchor: p(0.5, 1) })])).toMatchObject({ index: 1, code: 'INVALID' })
    expect(fail(mine, [(e) => e.add('rooms', { id: 'm', levelId: L, name: 'x', type: 'other', anchor: p(1, 1) })])).toMatchObject({ index: 0, code: 'EXISTS' })
    expect(fail(mine, [(e) => e.update('walls', 'm', { levelId: L })]).code).toBe('INVALID')
    expect(fail(mine, [(e) => e.add('walls' as 'rooms', wall('z', p(0, 0), p(9, 9)) as unknown as NewEntity<'rooms'>)]).code).toBe('INVALID')
    expect(runEdits(mine, { actor: { type: 'agent', name: ' ' }, label: '' }, [])).toMatchObject({ ok: false, index: null })
    expect(mine).toEqual(before)
  })

  it('건너뛴 벽을 뒤 편집이 가리켜 실패하면 건너뛴 이유도 돌려준다', () => {
    const divided = apply(mine, (s) => addEntity(s, 'dividers', { id: 'd', levelId: L, start: p(0, 1000), end: p(3000, 1000) }))
    const result = fail(divided, [(e) => e.draw('walls', wall('n', p(0, 1000), p(3000, 1000))), (e) => e.remove('walls', 'n')])
    expect(result).toMatchObject({ index: 1, code: 'NOT_FOUND', skipped: [{ edit: 0, action: 'draw' }] })
  })

  it('없는 요소를 가리키게 고치거나, async 편집이거나, 끝난 뒤의 편집이면 거절한다', async () => {
    expect(fail(drawnByAi, [(e) => e.update('openings', 'door', { position: { wallId: '없음', ...p(0, 0) } })]).code).toBe('NOT_FOUND')
    expect(fail(drawnByAi, [() => {}, async (e) => { await Promise.resolve(); e.remove('walls', 'm') }]))
      .toMatchObject({ index: 1, code: 'INVALID', reason: expect.stringContaining('async') as string })
    await Promise.resolve()
    let late: Parameters<Edit>[0] | undefined
    run(drawnByAi, [(e) => { late = e }])
    expect(() => late!.remove('walls', 'm')).toThrow('끝난 묶음')
  })

  it('프로그램 오류는 편집 오류로 감추지 않는다', () => {
    expect(() => run(mine, [() => { throw new TypeError('버그') }])).toThrow(TypeError)
  })

  it('문제를 새로 생긴 것, 해결된 것, 그대로인 것으로 나눈다', () => {
    const base = apply(mine, (s) => [
      ...addEntity(s, 'walls', wall('o1', p(8000, 0), p(8000, 1000))), ...addEntity(s, 'walls', wall('o2', p(9000, 0), p(9000, 1000)))])
    const { issues } = run(base, [
      (e) => e.remove('walls', 'o1'),
      (e) => e.add('openings', { id: 'w', position: { wallId: 'm', ...p(3000, 1600) }, kind: 'window', width: 800, height: 1000, sillHeight: 900 }),
    ], { remove: [{ kind: 'walls', id: 'o1' }] }).result
    expect(issues.appeared.map((i) => i.code)).toEqual(['OPENINGS_OVERLAP'])
    expect(issues.resolved.map((i) => i.targets[0]!.id)).toEqual(['o1', 'o1'])
    expect(issues.remaining.map((i) => i.targets[0]!.id)).toEqual(['o2', 'o2'])
  })

  it('사용자의 묶음은 보호 없이 사용자 값으로 기록한다', () => {
    const done = runEdits(drawnByAi, { actor: { type: 'user' }, label: '옮기기' }, [(e) => e.moveLine('walls', 'm', p(300, 0))])
    if (!done.ok) throw new Error(done.reason)
    expect(isUserOwned(done.scene.walls.m!, 'start')).toBe(true)
  })
})

describe('장면이 바뀐 뒤 다시 실행하기', () => {
  /** 같은 편집과 허용 목록을 바뀐 장면에서 다시 실행한다. */
  const again = (edits: Edit[], change: (s: Scene) => Change[], allow?: Permissions) => {
    run(drawnByAi, edits, allow)
    const now = apply(drawnByAi, change)
    return { now, ...run(now, edits, allow) }
  }
  const codes = (scene: Scene) => validateScene(scene).map((i) => i.code)

  it('그사이 사용자가 고친 값을 건너뛰고 알린다', () => {
    const { scene, result } = again([(e) => e.update('rooms', 'left', { name: 'ai 이름', type: 'bedroom' })],
      (s) => updateEntity(s, 'rooms', 'left', { name: '내 방' }))
    expect(scene.rooms.left).toMatchObject({ name: '내 방', type: 'bedroom' })
    expect(result.skipped).toMatchObject([{ reason: 'PROTECTED', needs: { overwrite: own('rooms', 'left', 'name') } }])
  })

  it('그사이 사용자 값이 된 벽은 옮기지 않고, 새로 이은 벽은 함께 움직인다', () => {
    const edits: Edit[] = [(e) => e.moveLine('walls', 'r', p(500, 0))]
    const moved = again(edits, (s) => moveLine(s, 'walls', 'r', p(100, 0)))
    expect(moved.scene).toEqual(moved.now)
    const joined = again(edits, (s) => addEntity(s, 'walls', wall('n', p(6000, 1500), p(8000, 1500))))
    expect(joined.scene.walls.n!.start).toEqual(p(6500, 1500))
  })

  it('그사이 사용자가 손댄 요소와 거기 딸린 요소는 지우지 않는다', () => {
    const edits: Edit[] = [(e) => e.remove('walls', 'm')]
    for (const change of [
      (s: Scene) => updateEntity(s, 'walls', 'm', { thickness: 200 }),
      (s: Scene) => addEntity(s, 'openings', { id: 'w', position: { wallId: 'm', ...p(3000, 500) }, kind: 'window', width: 400, height: 1000, sillHeight: 900 }),
    ]) {
      const { now, scene } = again(edits, change)
      expect(scene).toEqual(now)
    }
  })

  it('그사이 놓은 문은 나뉜 벽을 따라가고, 먼저 그은 벽이나 찾은 방은 겹쳐 만들지 않는다', () => {
    const split = again([(e) => e.splitWall('b', 3500, 'n')],
      (s) => addEntity(s, 'openings', { id: 'w', position: { wallId: 'b', ...p(1000, 3000) }, kind: 'window', width: 400, height: 1000, sillHeight: 900 }))
    expect([split.scene.openings.w!.position.wallId, codes(split.scene)]).toEqual(['n', []])
    const line = wall('mine', p(0, 1000), p(3000, 1000))
    const drawn = again([(e) => e.draw('walls', { ...line, id: 'n' })], (s) => drawLine(s, 'walls', line))
    expect(drawn.scene).toEqual(drawn.now)
    expect(drawn.result.skipped).toMatchObject([{ reason: 'ALREADY_DRAWN', id: 'n' }])
    const rooms = again([(e) => e.remove('rooms', 'left'), (e) => e.detectRooms(L)], (s) => updateEntity(s, 'rooms', 'right', { name: '내 방' }))
    expect(codes(rooms.scene)).toEqual([])
  })

  it('그사이 지워진 요소는 몇 번째 편집이 무엇을 찾지 못했는지 알린다', () => {
    const now = apply(drawnByAi, (s) => removeEntity(s, 'rooms', 'left'))
    for (const edit of [(e) => e.remove('rooms', 'left'), (e) => e.update('rooms', 'left', { name: 'x' })] as Edit[]) {
      expect(fail(now, [edit])).toMatchObject({ index: 0, code: 'NOT_FOUND', reason: 'rooms에 left가 없습니다' })
    }
  })

  it('편집이 정한 id는 다시 실행해도 같고, 이미 적용된 요청은 EXISTS로 알 수 있다', () => {
    const blocked = apply(mine, (s) => addEntity(s, 'walls', wall('o', p(1000, 1000), p(2000, 1000)), ai))
    const draw: Edit[] = [(e) => e.draw('walls', wall('n', p(0, 1000), p(3000, 1000)))]
    const [first, second] = [run(blocked, draw), run(blocked, draw)]
    const added = (scene: Scene) => Object.keys(scene.walls).filter((id) => !blocked.walls[id])
    expect(added(first.scene)).toEqual(['n', 'n-2'])
    expect(added(second.scene)).toEqual(['n', 'n-2'])
    expect(fail(first.scene, draw)).toMatchObject({ index: 0, code: 'EXISTS' })
    const split: Edit[] = [(e) => e.splitWall('m', 1000, 'half')]
    expect(fail(run(drawnByAi, split).scene, split).code).toBe('EXISTS')
  })
})

describe('크기 한도', () => {
  const lines = (n: number, make: (i: number) => [Point, Point], thickness = 100): Scene => ({
    ...empty, walls: Object.fromEntries(Array.from({ length: n }, (_, i) => {
      const [start, end] = make(i)
      return [`w${i}`, { ...wall(`w${i}`, start, end), thickness }]
    })),
  })
  const chords = lines(100, (i) => {
    const at = (k: number) => p(Math.round(10000 * Math.cos(k)), Math.round(10000 * Math.sin(k)))
    return [at(i * 0.06), at(i * 0.06 + 2.5 + (i % 7) * 0.1)]
  })

  it('예시 집과 시험용 집은 한도 안이다', () => {
    for (const scene of [homeScene, mine, emptyScene()]) expect(findSizeProblem(scene)).toBeNull()
  })

  it('서로 얽힌 선 100개와 서로 파묻힌 두꺼운 벽을 영역 계산 없이 거절한다', () => {
    const buried = lines(60, (i) => [p(i * 60, 0), p(i * 60 + 7, 5000)], 3000)
    for (const scene of [chords, buried]) {
      const start = Date.now()
      expect(findSizeProblem(scene)).toMatchObject({ limit: 'contacts', max: SCENE_LIMITS.contacts })
      expect(fail(scene, [])).toMatchObject({ index: null, code: 'LIMIT' })
      expect(Date.now() - start).toBeLessThan(1000)
    }
    const openings = Object.fromEntries(Array.from({ length: SCENE_LIMITS.openings + 1 }, (_, i) => [`x${i}`, { ...mine.openings.door!, id: `x${i}` }]))
    expect(findSizeProblem({ ...mine, openings })?.limit).toBe('openings')
    expect(findSizeProblem(lines(SCENE_LIMITS.lines + 1, (i) => [p(i * 1000, 0), p(i * 1000, 500)]))?.limit).toBe('lines')
  })

  it('한 묶음의 명령 수를 제한하고, 사용자의 편집에는 어떤 한도도 두지 않는다', () => {
    const rename: Edit = (e) => { for (let i = 0; i < 100; i++) e.update('rooms', 'left', { name: `${i}` }) }
    expect(run(drawnByAi, [rename, rename]).batch.changes).toHaveLength(SCENE_LIMITS.edits)
    expect(fail(drawnByAi, [rename, rename, rename])).toMatchObject({ index: 2, code: 'LIMIT' })
    const big = lines(SCENE_LIMITS.lines + 1, (i) => [p(i * 1000, 0), p(i * 1000, 500)])
    expect(runEdits(big, { actor: { type: 'user' }, label: '' }, [(e) => { for (let i = 0; i <= SCENE_LIMITS.edits; i++) e.update('walls', 'w2', { thickness: 100 + i }) }, (e) => e.remove('walls', 'w1')]).ok).toBe(true)
    expect(moveLine(big, 'walls', 'w1', p(10, 0))).toHaveLength(1)
    expect(fail(big, []).code).toBe('LIMIT')
  })

  it('에이전트가 한도를 넘게 만드는 편집은 그 편집에서 거절한다', () => {
    const start = Date.now()
    const grid = lines(34, (i) => i < 17 ? [p(i * 1000, 0), p(i * 1000, 16000)] : [p(0, (i - 17) * 1000), p(16000, (i - 17) * 1000)])
    const cross = (id: string, y: number): Edit => (e) => e.draw('walls', wall(id, p(-500, y), p(17000, y + 300)))
    expect(fail(grid, [cross('a', 20000), cross('b', 300)])).toMatchObject({ index: 1, code: 'LIMIT' })
    const comb = lines(380, (i) => [p(i * 300, 0), p(i * 300, 1000)])
    expect(fail(comb, [(e) => e.draw('walls', wall('long', p(0, 500), p(120000, 500)))])).toMatchObject({ index: 0, code: 'LIMIT' })
    expect(fail(comb, [(e) => { e.update('walls', 'w0', { thickness: 400000 }); e.detectRooms(L) }], { overwrite: own('walls', 'w0', 'thickness') }).code).toBe('LIMIT')
    // 명령을 직접 부를 때도 영역을 계산하기 전에 본다.
    const slide = { ...grid, walls: { ...grid.walls, s: { ...wall('s', p(-500, 20000), p(17000, 20000)), provenance: { start: { source: 'ai' as const }, end: { source: 'ai' as const } } } } }
    expect(findSizeProblem(slide)).toBeNull()
    expect(() => moveLine(slide, 'walls', 's', p(0, -19500), ai)).toThrow('너무 큽니다')
    expect(() => settleRooms(grid, L, addEntity(grid, 'walls', wall('a', p(-500, 300), p(17000, 600)), ai), ai)).toThrow('너무 큽니다')
    const some = { ...mine, openings: Object.fromEntries(Array.from({ length: SCENE_LIMITS.openings - 50 }, (_, i) =>
      [`x${i}`, { ...mine.openings.door!, id: `x${i}` }])) }
    const doors = Array.from({ length: 100 }, (_, i): Edit => (e) => e.add('openings', {
      position: { wallId: 'm', ...p(3000, i) }, kind: 'door', width: 100, height: 2000, sillHeight: 0 }))
    expect(fail(some, doors)).toMatchObject({ index: 50, code: 'LIMIT' })
    expect(Date.now() - start).toBeLessThan(10_000)
  })

  it('나눈 벽에 닿아 있던 벽은 새 벽에 이어진다', () => {
    const base = apply(empty, (s) => [
      ...addEntity(s, 'walls', wall('a', p(0, 0), p(5001, 777)), ai), ...addEntity(s, 'walls', wall('b', p(4000, 621), p(4000, 3000)), ai)])
    const { scene } = run(base, [(e) => e.splitWall('a', 2503, 'n')])
    expect(distanceToSegment(scene.walls.b!.start, scene.walls.n!)).toBeLessThanOrEqual(TOLERANCE)
    expect(scene.walls.n!.end).toEqual(p(5001, 777))
  })
})

describe('무작위 편집에서의 보호', () => {
  const random = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  type Random = ReturnType<typeof random>
  const int = (r: Random, low: number, high: number) => low + Math.floor(r() * (high - low + 1))
  const pick = <T>(r: Random, list: readonly T[]): T => list[Math.floor(r() * list.length)]!
  const all = (scene: Scene, ...only: Kind[]) =>
    (only.length > 0 ? only : kinds).flatMap((kind) => Object.values(scene[kind]).map((e) => ({ kind, id: e.id, entity: e })))

  const asDivider = ({ thickness: _, ...line }: ReturnType<typeof wall>) => line

  /** 칸마다 벽이 있거나 기울어진 격자 모양의 집. 요소마다 만든 사람이 다르다. */
  function randomScene(r: Random): Scene {
    const who = (): EditOrigin | undefined => pick(r, [undefined, ai, { source: 'document' as const }])
    const [xs, ys] = [[0, 2500, 5200, 8000], [0, 2200, 5000]]
    const at = xs.map((x) => ys.map((y) => r() < 0.3 ? p(x + int(r, -300, 300), y + int(r, -300, 300)) : p(x, y)))
    let s = empty
    let n = 0
    const put = (make: (s: Scene) => Change[]) => { s = apply(s, make) }
    xs.forEach((_, i) => ys.forEach((_, j) => {
      for (const to of [at[i + 1]?.[j], at[i]![j + 1]]) {
        if (!to || r() >= 0.85) continue
        const line = wall(`l${n++}`, at[i]![j]!, to)
        put((x) => r() < 0.8 ? addEntity(x, 'walls', line, who()) : addEntity(x, 'dividers', asDivider(line), who()))
      }
    }))
    for (const w of Object.values(s.walls)) {
      if (r() < 0.4) put((x) => addEntity(x, 'openings', {
        id: `o${w.id}`, kind: 'door', width: 600, height: 2000, sillHeight: 0,
        position: { wallId: w.id, x: Math.round((w.start.x + w.end.x) / 2), y: Math.round((w.start.y + w.end.y) / 2) },
      }, who()))
      // 벽 중간에서 뻗은 벽
      if (r() < 0.2) put((x) => addEntity(x, 'walls', wall(`s${w.id}`, p(Math.round((w.start.x * 3 + w.end.x) / 4), Math.round((w.start.y * 3 + w.end.y) / 4)), p(int(r, 0, 8000), int(r, 0, 5000))), who()))
    }
    put((x) => detectRooms(x, L, who()))
    for (const room of Object.values(s.rooms)) {
      if (r() < 0.3) put((x) => addEntity(x, 'photos', { id: `p${room.id}`, roomId: room.id, imageId: 'i', width: 1, height: 1 }, who()))
      if (r() < 0.5) put((x) => updateEntity(x, 'rooms', room.id, { name: '내 방' }))
    }
    return s
  }

  function randomEdit(r: Random, scene: Scene): Edit {
    const lines = all(scene, 'walls', 'dividers')
    const line = pick(r, lines)
    const delta = p(int(r, -900, 900), int(r, -900, 900))
    const other = pick(r, all(scene))
    return pick<Edit>(r, [
      (e) => e.moveLine(line.kind as 'walls', line.id, delta),
      (e) => e.moveLine(line.kind as 'walls', line.id, delta),
      (e) => {
        const { start } = findEntity(e.scene, line.kind as 'walls', line.id) ?? { start: p(0, 0) }
        e.moveCorner(L, start, p(start.x + delta.x, start.y + delta.y))
      },
      (e) => e.splitWall(pick(r, Object.keys(scene.walls)), int(r, 200, 2500)),
      (e) => {
        const line = wall(`d${int(r, 0, 99999)}`, p(int(r, 0, 8000), int(r, 0, 5000)), p(int(r, 0, 8000), int(r, 0, 5000)))
        if (r() < 0.7) e.draw('walls', line)
        else e.draw('dividers', asDivider(line))
      },
      (e) => e.remove(other.kind, other.id),
      (e) => e.update('rooms', pick(r, Object.keys(scene.rooms)), { name: 'ai 방', floorColor: '#123456' }),
      (e) => e.update('openings', pick(r, Object.keys(scene.openings)), { width: int(r, 300, 900), swing: { hinge: 'start', side: 'left' } }),
      (e) => e.update('walls', pick(r, Object.keys(scene.walls)), { thickness: int(r, 50, 200), height: undefined }),
      (e) => e.detectRooms(L),
    ])
  }

  const randomAllow = (r: Random, scene: Scene): Permissions => ({
    overwrite: all(scene).flatMap(({ kind, id, entity }) =>
      Object.keys(entity).filter((f) => f !== 'id' && f !== 'provenance' && r() < 0.5).map((field) => ({ kind, id, field }))),
    remove: all(scene).filter(() => r() < 0.5).map(({ kind, id }) => ({ kind, id })),
  })

  const crosses = (a: Scene['walls'][string], b: Scene['walls'][string]) => {
    const turn = (o: Point, q: Point, s: Point) => Math.sign((q.x - o.x) * (s.y - o.y) - (q.y - o.y) * (s.x - o.x))
    return turn(a.start, a.end, b.start) !== turn(a.start, a.end, b.end) && turn(b.start, b.end, a.start) !== turn(b.start, b.end, a.end)
  }
  const touches = (scene: Scene) => {
    const lines = all(scene, 'walls').map((l) => l.entity as Scene['walls'][string])
    return lines.flatMap((a) => [
      ...(['start', 'end'] as const).flatMap((end) =>
        lines.filter((b) => b.id !== a.id && distanceToSegment(a[end], b) <= TOLERANCE).map((b) => ({ a: a.id, end, b: b.id }))),
      ...lines.filter((b) => a.id < b.id && crosses(a, b)).map((b) => ({ a: a.id, end: '교차', b: b.id })),
    ])
  }

  /** 요구사항에서 바로 옮긴 규칙. before는 적용하기 직전의 장면이다. */
  function checkProtected(before: Scene, after: Scene, allow: Permissions, result: BatchResult, splits: boolean) {
    const may = (kind: Kind, id: string, field: string) => allow.overwrite!.some((o) => o.kind === kind && o.id === id && o.field === field)
    for (const { kind, id, entity } of all(before)) {
      const now = findEntity(after, kind, id)
      const fields = Object.keys({ ...entity, ...entity.provenance }).filter((f) => f !== 'id' && f !== 'provenance')
      if (!now) {
        if (fields.some((f) => isUserOwned(entity, f))) expect(allow.remove, `${kind} ${id}`).toContainEqual({ kind, id })
        continue
      }
      for (const field of fields) {
        const [from, to] = [entity, now].map((e) => JSON.stringify((e as unknown as Record<string, unknown>)[field]))
        if (isUserOwned(entity, field)) expect(isUserOwned(now, field), `${id}.${field}은 사용자 값으로 남아야 한다`).toBe(true)
        if (from === to) continue
        const applied = fieldOf(result, id, field)
        expect(applied, `${id}.${field}이 결과에 없다`).toBeDefined()
        if (isUserOwned(entity, field) && !may(kind, id, field)) {
          expect(applied!.followed, `${id}.${field}`).toBe(true)
          expect(['start', 'end', 'position', 'anchor']).toContain(field)
        }
        if (!isUserOwned(entity, field) && !may(kind, id, field)) expect(isUserOwned(now, field)).toBe(false)
      }
    }
    for (const { kind, id } of all(after)) {
      const entity = findEntity(after, kind, id)!
      if (!findEntity(before, kind, id)) expect(item(result, id)?.type).toBe('added')
      if ('levelId' in entity) expect(after.levels[entity.levelId]).toBeDefined()
      if ('sillHeight' in entity) expect(after.walls[entity.position.wallId]).toBeDefined()
      if ('roomId' in entity) expect(after.rooms[entity.roomId]).toBeDefined()
    }
    // 나뉜 벽은 이어받은 벽과 닿으므로 여기서는 나누지 않은 경우만 본다.
    if (splits) return
    const now = new Set(touches(after).map((t) => JSON.stringify(t)))
    const joined = (t: { a: string; b: string }) => [...now].some((n) => {
      const m = JSON.parse(n) as { a: string; b: string }
      return (m.a === t.a && m.b === t.b) || (m.a === t.b && m.b === t.a)
    })
    for (const t of touches(before)) {
      if (!after.walls[t.a] || !after.walls[t.b]) continue
      // 교차하던 벽은 끝이 닿은 채로 남아도 이어진 것이다.
      expect(t.end === '교차' ? joined(t) : now.has(JSON.stringify(t)), JSON.stringify(t)).toBe(true)
    }
  }

  it('사용자 값, 사용자 요소, 이음매를 지키고 되돌리면 원래대로다', () => {
    const count = { applied: 0, failed: 0, moved: 0, late: 0 }
    for (let seed = 1; seed <= 600; seed++) {
      const r = random(seed * 7919)
      const scene = randomScene(r)
      const allow = randomAllow(r, scene)
      const edits = Array.from({ length: int(r, 1, 4) }, () => randomEdit(r, scene))
      runEdits(scene, { actor: agent, label: '', allow }, edits)
      // 미리보기와 적용 사이에 사용자가 고치고, 같은 편집을 다시 실행한다.
      let now = scene
      if (r() < 0.7) {
        const edited = runEdits(scene, { actor: { type: 'user' }, label: '' }, [randomEdit(r, scene)])
        if (edited.ok) now = edited.scene
      }
      const before = json(now)
      const done = runEdits(now, { actor: agent, label: '', allow }, edits)
      expect(now).toEqual(before)
      if (!done.ok) {
        count.failed++
        continue
      }
      count.applied++
      if (now !== scene) count.late++
      if (done.result.applied.some((a) => a.fields.some((f) => f.followed))) count.moved++
      checkProtected(now, done.scene, allow, done.result, Object.keys(done.scene.walls).some((id) => !now.walls[id]))
      const changes = json(done.batch.changes)
      expect(applyChanges(now, changes)).toEqual(done.scene)
      expect(applyChanges(done.scene, invertChanges(now, changes))).toEqual(now)
      parseScene(json(done.scene))
    }
    // 시험이 실제로 여러 경우를 지나갔는지 본다.
    for (const n of Object.values(count)) expect(n, JSON.stringify(count)).toBeGreaterThan(40)
  }, 120_000)
})
