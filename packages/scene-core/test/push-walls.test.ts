import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  SceneError, TOLERANCE, addEntity, applyChanges, distance, distanceToSegment, emptyScene, invertChanges, levelOutlines,
  linesPushedTogether, openingSpan, parseScene, pushWalls, roomOutlines, runEdits, updateEntity, validateScene,
  type EditOrigin, type LineKind, type LineRef, type Permissions, type Point, type Scene, type Skip,
} from '../src/index.ts'

const L = 'L'
const p = (x: number, y: number): Point => ({ x, y })
const empty = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: L, name: '1층', elevation: 0, ceilingHeight: 2300 }))
type Spec = [id: string, x1: number, y1: number, x2: number, y2: number, thickness?: number]
function build(walls: Spec[], dividers: Spec[] = [], rooms: [string, number, number][] = [], origin?: EditOrigin): Scene {
  let s = empty
  for (const [id, x1, y1, x2, y2, thickness = 100] of walls) {
    s = applyChanges(s, addEntity(s, 'walls', { id, levelId: L, start: p(x1, y1), end: p(x2, y2), thickness }, origin))
  }
  for (const [id, x1, y1, x2, y2] of dividers) s = applyChanges(s, addEntity(s, 'dividers', { id, levelId: L, start: p(x1, y1), end: p(x2, y2) }, origin))
  for (const [id, x, y] of rooms) s = applyChanges(s, addEntity(s, 'rooms', { id, levelId: L, name: id, type: 'other', anchor: p(x, y) }, origin))
  return s
}
const wall = (...ids: string[]): LineRef[] => ids.map((id) => ({ kind: 'walls', id }))
const push = (s: Scene, named: LineRef[], x: number, y: number) => applyChanges(s, pushWalls(s, named, p(x, y)))
const at = (s: Scene, id: string) => {
  const { start, end } = s.walls[id] ?? s.dividers[id]!
  return [start.x, start.y, end.x, end.y]
}
const refusal = (run: () => unknown): string => {
  try { run() } catch (error) {
    expect(error).toBeInstanceOf(SceneError)
    return (error as SceneError).message
  }
  throw new Error('거절해야 합니다')
}

/** 같은 깊이의 방 둘을 하나씩 그린 집. 위와 아래의 바깥벽이 방마다 따로 있다. */
const PAIR: Spec[] = [
  ['lt', 0, 0, 5000, 0], ['m', 5000, 0, 5000, 4000], ['lb', 5000, 4000, 0, 4000], ['l', 0, 4000, 0, 0],
  ['bt', 5000, 0, 8000, 0], ['r', 8000, 0, 8000, 4000], ['bb', 8000, 4000, 5000, 4000],
]
const ROOMS: [string, number, number][] = [['living', 2500, 2000], ['bed', 6500, 2000]]
const pair = build(PAIR, [], ROOMS)

describe('pushWalls', () => {
  it('바깥으로 밀면 옆방의 벽은 남고 사이 벽이 늘어난다', () => {
    const after = push(pair, wall('lb'), 0, 500)
    expect(at(after, 'lb')).toEqual([5000, 4500, 0, 4500])
    expect(at(after, 'bb')).toEqual(at(pair, 'bb'))
    expect(at(after, 'm')).toEqual([5000, 0, 5000, 4500])
    expect(at(after, 'l')).toEqual([0, 4500, 0, 0])
    expect(validateScene(after)).toEqual([])
  })

  it('안으로 밀면 옆방이 쓰는 사이 벽은 줄지 않는다', () => {
    const after = push(pair, wall('lb'), 0, -500)
    expect(at(after, 'lb')).toEqual([5000, 3500, 0, 3500])
    expect(at(after, 'm')).toEqual(at(pair, 'm'))
    expect(at(after, 'bb')).toEqual(at(pair, 'bb'))
    expect(at(after, 'l')).toEqual([0, 3500, 0, 0])
    expect(validateScene(after)).toEqual([])
  })

  it('양쪽에 가로지르는 벽이 있어도, 하나도 없어도 민다', () => {
    const three = build([...PAIR, ['at', 0, 0, -3000, 0], ['al', -3000, 0, -3000, 4000], ['ab', -3000, 4000, 0, 4000]])
    const after = push(three, wall('lb'), 0, 700)
    for (const id of ['ab', 'bb', 'lt']) expect(at(after, id)).toEqual(at(three, id))
    expect([at(after, 'l'), at(after, 'm')]).toEqual([[0, 4700, 0, 0], [5000, 0, 5000, 4700]])
    const alone = build([['a', 0, 0, 3000, 0]])
    expect(at(push(alone, wall('a'), 0, 250), 'a')).toEqual([0, 250, 3000, 250])
  })

  it('벽과 나란한 성분은 버리고, 직각으로 움직이지 않으면 아무것도 바꾸지 않는다', () => {
    expect(at(push(pair, wall('lb'), 300, 500), 'lb')).toEqual([5000, 4500, 0, 4500])
    expect(pushWalls(pair, wall('lb'), p(300, 0))).toEqual([])
  })

  it('미는 벽의 중간에 닿은 벽은 제 선을 따라 늘거나 준다', () => {
    const s = build([
      ['t', 0, 0, 8000, 0], ['r', 8000, 0, 8000, 6000], ['b', 8000, 6000, 0, 6000], ['l', 0, 6000, 0, 0],
      ['h', 0, 3000, 8000, 3000], ['up', 3000, 0, 3000, 3000], ['down', 5000, 3000, 5000, 6000],
    ])
    const after = push(s, wall('h'), 0, 400)
    expect(at(after, 'h')).toEqual([0, 3400, 8000, 3400])
    expect(at(after, 'up')).toEqual([3000, 0, 3000, 3400])
    expect(at(after, 'down')).toEqual([5000, 3400, 5000, 6000])
    for (const id of ['t', 'r', 'b', 'l']) expect(at(after, id)).toEqual(at(s, id))
  })

  it('줄어들 벽에 다른 벽이 닿아 있으면 거기까지 남긴다', () => {
    const s = build([...PAIR, ['out', 8000, 3000, 9000, 3000]])
    const after = push(s, wall('bb'), 0, -1500)
    expect(at(after, 'r')).toEqual([8000, 0, 8000, 3000])
    expect(at(after, 'bb')).toEqual([8000, 2500, 5000, 2500])
  })

  it('다른 벽에 걸리거나 방이 남지 않거나 벽의 끝을 벗어나면 이유와 함께 거절한다', () => {
    expect(refusal(() => push(pair, wall('lb'), 0, -4000))).toMatch(/lt에 걸립니다.*최대 3,89\dmm/)
    expect(refusal(() => push(pair, wall('lb'), 0, -9000))).toMatch(/lt에 걸립니다/)
    // 알려준 만큼은 밀 수 있어야 한다.
    const most = Number(/최대 ([\d,]+)mm/.exec(refusal(() => push(pair, wall('lb'), 0, -9000)))![1]!.replace(',', ''))
    expect(validateScene(push(pair, wall('lb'), 0, -most))).toEqual([])
    const island = build([...PAIR, ['island', 1000, 4600, 3000, 4600]])
    expect(refusal(() => push(island, wall('lb'), 0, 800))).toMatch(/island에 걸립니다/)
    expect(refusal(() => push(island, wall('lb'), 0, 550))).toMatch(/island에 걸립니다/)
    expect(at(push(island, wall('lb'), 0, 400), 'lb')).toEqual([5000, 4400, 0, 4400])
    const stub = build([...PAIR, ['stub', 2000, 4000, 2000, 3600]])
    expect(refusal(() => push(stub, wall('lb'), 0, -600))).toMatch(/stub의 끝을 지나칩니다/)
    // 벽이 다른 벽의 중간에 닿아 있다가 그 벽의 끝을 벗어난다.
    const tee = build([['v', 0, 0, 0, 3000], ['h', 0, 1000, 2000, 1000]])
    expect(refusal(() => push(tee, wall('h'), 0, 2500))).toMatch(/끝을/)
    // 늘어날 벽의 앞을 다른 벽이 막는다.
    const blocked = build([...PAIR, ['block', 5000, 4300, 9000, 4300]])
    expect(refusal(() => push(blocked, wall('lb'), 0, 600))).toMatch(/m가 block에 부딪힙니다/)
    // 미는 벽보다 늘어나는 벽이 먼저 걸리면 그 거리를 알린다.
    const thick = build([...PAIR.map((w): Spec => (w[0] === 'm' ? ['m', 5000, 0, 5000, 4000, 300] : w)), ['far', 5100, 4100, 5100, 4900], ['cap', 0, 4600, 5000, 4600]])
    const said = refusal(() => push(thick, wall('lb'), 0, 900))
    const most2 = Number(/최대 ([\d,]+)mm/.exec(said)?.[1] ?? 0)
    if (most2 > 0) push(thick, wall('lb'), 0, most2)
    expect(refusal(() => push(thick, wall('lb'), 0, most2 + 10))).toMatch(/밀 수/)
  })

  it('비스듬한 벽이 늘어나다 이웃을 뚫거나 민 벽의 끝을 벗어나면 거절한다', () => {
    const slanted: Spec[] = [['t', 0, 0, 4000, 0], ['r', 4000, 0, 4000, 4000], ['b', 4000, 4000, 0, 4000], ['l', 0, 4000, 0, 0], ['x', 0, 0, 4000, 2500]]
    const s = build(slanted)
    const after = push(s, wall('r'), 2300, 0)
    expect([at(after, 'x').slice(0, 2), validateScene(after)]).toEqual([[0, 0], []])
    const said = refusal(() => push(s, wall('r'), 3000, 0))
    // 아래 벽도 함께 늘어나므로, 옛 자리와 견주면 놓친다.
    expect(said).toMatch(/b가 x에 부딪힙니다.*최대 2,(39\d|40[0-3])mm/)
    expect(refusal(() => pushWalls(s, wall('r'), p(3000, 0), undefined, { measure: false }))).toBe(said.split('. 이 방향')[0])
    expect(validateScene(push(s, wall('r'), 2390, 0))).toEqual([])
    // 물러났던 벽은 옆방의 벽과 다시 나란히 맞출 수 있다.
    const back = push(push(pair, wall('lb'), 0, 500), wall('lb'), 0, -500)
    expect(at(back, 'lb')).toEqual(at(pair, 'lb'))
    const open = build(slanted.filter(([id]) => id !== 'b' && id !== 'l'))
    expect(at(push(open, wall('r'), 2300, 0), 'x').at(-2)).toBe(6300)
    expect(refusal(() => push(open, wall('r'), 3000, 0))).toMatch(/x의 끝이 이어져 있던 벽을 벗어납니다/)
  })

  it('비스듬한 벽의 끝이 함께 미는 벽에서 옆 벽으로 옮겨 가도 민다', () => {
    const split = build([['a', 0, 4000, 3000, 4000], ['b', 3000, 4000, 6000, 4000], ['r', 6000, 4000, 6000, 0], ['t', 6000, 0, 0, 0], ['l', 0, 0, 0, 4000], ['x', 0, 0, 2500, 4000]])
    const after = push(split, linesPushedTogether(split, wall('a')), 0, 2000)
    expect([at(after, 'a'), at(after, 'b'), at(after, 'x')]).toEqual([[0, 6000, 3000, 6000], [3000, 6000, 6000, 6000], [0, 0, 3750, 6000]])
    expect(validateScene(after)).toEqual([])
    // 거꾸로 b에서 a로 옮겨 가는 쪽
    const back = push(after, linesPushedTogether(after, wall('b')), 0, -2000)
    expect([at(back, 'x'), validateScene(back)]).toEqual([[0, 0, 2500, 4000], []])
  })

  it('좌표를 맞추느라 조금 떠 있던 이음매가 닿는 것은 부딪힌 것으로 보지 않는다', () => {
    const turned = build([
      ['w0', 0, 0, 9246, 2827], ['w1', 9246, 2827, 7293, 9215], ['w2', 7293, 9215, -1953, 6388], ['w3', -1953, 6388, 0, 0],
      ['w4', 3555, 1087, 1602, 7475], ['w5', 2903, 3216, 8594, 4956],
    ])
    expect(at(push(turned, wall('w5'), 2, -6), 'w5')).toEqual([2905, 3210, 8596, 4950])
  })

  it('가로지르는 벽 없이 이어진 벽은 함께 밀어야 하고, 무엇이 빠졌는지 알려준다', () => {
    const s = build([
      ['t1', 0, 0, 2000, 0], ['t2', 2000, 0, 5000, 0], ['r', 5000, 0, 5000, 3000], ['b', 5000, 3000, 0, 3000], ['l', 0, 3000, 0, 0],
    ])
    expect(linesPushedTogether(s, wall('t1'))).toEqual(wall('t1', 't2'))
    expect(linesPushedTogether(pair, wall('lb'))).toEqual(wall('lb'))
    expect(refusal(() => push(s, wall('t1'), 0, -300))).toMatch(/t2도 함께/)
    const after = push(s, wall('t1', 't2'), 0, -300)
    expect([at(after, 't1'), at(after, 't2')]).toEqual([[0, -300, 2000, -300], [2000, -300, 5000, -300]])
    expect(validateScene(after)).toEqual([])
  })

  it('두께가 다른 벽도 이어진 채로 움직인다', () => {
    const s = build(PAIR.map(([id, a, b, c, d], i) => [id, a, b, c, d, [100, 250, 150, 90, 200, 120, 300][i]!]), [], ROOMS)
    for (const y of [500, 30, -30, -500]) expect(validateScene(push(s, wall('lb'), 0, y))).toEqual([])
  })

  it('경계선도 민다. 경계선은 벽을 늘이지 않는다', () => {
    const s = build(
      [['t', 0, 0, 6000, 0], ['r', 6000, 0, 6000, 3000], ['b', 6000, 3000, 0, 3000], ['l', 0, 3000, 0, 0], ['x', 1000, 0, 1000, 1000]],
      [['d', 3000, 0, 3000, 3000], ['e', 3000, 1500, 6000, 1500]],
    )
    const after = push(s, [{ kind: 'dividers', id: 'd' }], 500, 0)
    expect(at(after, 'd')).toEqual([3500, 0, 3500, 3000])
    expect(at(after, 'e')).toEqual([3500, 1500, 6000, 1500])
    for (const id of ['t', 'r', 'b', 'l']) expect(at(after, id)).toEqual(at(s, id))
    expect(refusal(() => push(s, [{ kind: 'dividers', id: 'd' }], -2500, 0))).toMatch(/x에 걸립니다/)
    const held = build([['t', 0, 0, 6000, 0], ['b', 0, 3000, 6000, 3000], ['w', 3000, 1500, 6000, 1500]], [['d', 3000, 0, 3000, 3000]])
    expect(refusal(() => push(held, [{ kind: 'dividers', id: 'd' }], -500, 0))).toMatch(/w의 끝이 떨어집니다/)
    // 벽과 경계선이 한 줄로 방의 한 면을 이룬 경우
    const open = build([['t', 0, 0, 6000, 0], ['b', 0, 3000, 6000, 3000], ['w', 3000, 0, 3000, 1500]], [['d', 3000, 1500, 3000, 3000]])
    expect(linesPushedTogether(open, wall('w'))).toEqual([...wall('w'), { kind: 'dividers', id: 'd' }])
    expect(at(push(open, linesPushedTogether(open, wall('w')), 200, 0), 'd')).toEqual([3200, 1500, 3200, 3000])
  })

  it('경계선만으로는 이어진 벽을 떼어 놓지 않는다', () => {
    const s = build([['a', 0, 0, 3000, 0], ['b', 3000, 0, 6000, 0]], [['d', 3000, 0, 3000, 2000]])
    expect(linesPushedTogether(s, wall('a'))).toEqual(wall('a', 'b'))
  })

  it('미는 벽과 늘어나는 벽의 문·창은 벽 위의 제자리에 남는다', () => {
    let s = pair
    for (const [id, wallId, x, y] of [['w1', 'lb', 1500, 4000], ['d1', 'm', 5000, 1000], ['w2', 'bb', 6500, 4000]] as const) {
      s = applyChanges(s, addEntity(s, 'openings', { id, position: { wallId, x, y }, kind: 'window', width: 801, height: 1000, sillHeight: 900 }))
    }
    for (const y of [600, -600]) {
      const after = push(s, wall('lb'), 0, y)
      const center = (id: string) => openingSpan(after.walls[after.openings[id]!.position.wallId]!, after.openings[id]!).center
      expect([center('w1'), center('d1'), center('w2')]).toEqual([p(1500, 4000 + y), p(5000, 1000), p(6500, 4000)])
      expect(validateScene(after)).toEqual([])
    }
  })

  it('방이 같은 자리를 계속 가리키고, 한 번에 되돌려진다', () => {
    const changes = pushWalls(pair, wall('m'), p(-3000, 0))
    const after = applyChanges(pair, changes)
    expect(validateScene(after)).toEqual([])
    expect(roomOutlines(after, L).regions.get('living')!.outlineIds).toContain('l')
    expect(applyChanges(after, invertChanges(pair, changes))).toEqual(pair)
  })
})

describe('pushWalls의 권한', () => {
  const ends = (...ids: string[]) => ids.flatMap((id) => [{ kind: 'walls' as const, id, field: 'start' }, { kind: 'walls' as const, id, field: 'end' }])
  const agent = (s: Scene, named: LineRef[], delta: Point, allow: Permissions = {}) => {
    const done = runEdits(s, { actor: { type: 'agent', name: 'a' }, label: '', allow }, [(e) => e.pushWalls(named, delta)])
    if (!done.ok) throw new Error(done.reason)
    return done
  }

  it('사용자의 벽은 시켜야 밀고, 따라 늘어난 벽은 사용자 값으로 남으며 결과에 나온다', () => {
    const no = agent(pair, wall('lb'), p(0, 500))
    expect(no.batch.changes).toEqual([])
    expect(no.result.skipped).toEqual([{ action: 'move', kind: 'walls', id: 'lb', reason: 'PROTECTED', edit: 0, needs: { overwrite: ends('lb'), remove: [] } }])
    const yes = agent(pair, wall('lb'), p(0, 500), { overwrite: ends('lb') })
    expect(at(yes.scene, 'lb')).toEqual([5000, 4500, 0, 4500])
    const shared = yes.result.applied.find((a) => a.id === 'm')!
    expect(shared.fields).toEqual([{ field: 'end', from: p(5000, 4000), to: p(5000, 4500), wasUserValue: true, followed: true }])
    expect(yes.scene.walls.m!.provenance).toBeUndefined()
    expect(yes.result.applied.find((a) => a.id === 'lb')!.fields.every((f) => !f.followed && f.wasUserValue)).toBe(true)
  })

  it('시키지 않은 벽이 통째로 움직여야 하면 그 벽도 허용이 필요하다고 알린다', () => {
    const line: Spec[] = [['t1', 0, 0, 2000, 0], ['t2', 2000, 0, 5000, 0], ['r', 5000, 0, 5000, 3000], ['b', 5000, 3000, 0, 3000], ['l', 0, 3000, 0, 0]]
    for (const origin of [undefined, { source: 'ai' } as const]) {
      const s = build(line, [], [], origin)
      const { result, batch } = agent(s, wall('t1'), p(0, -300))
      expect(batch.changes).toEqual([])
      const skip: Skip = result.skipped[0]!
      expect(skip.reason).toBe('MOVES_TOGETHER')
      expect(skip.needs!.overwrite.filter((n) => n.id === 't2')).toEqual(ends('t2'))
      const again = agent(s, wall('t1'), p(0, -300), skip.needs)
      expect(at(again.scene, 't2')).toEqual([2000, -300, 5000, -300])
    }
  })
})

/** 재현되는 무작위 수 */
function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 네모를 거듭 나눈 집. 벽은 방마다 따로 그린 것처럼 잘게 나뉘기도 하고, 전체를 돌려 놓기도 한다. */
function randomHouse(seed: number, degrees: number, diagonal = false) {
  const next = random(seed)
  const int = (a: number, b: number) => Math.round(a + next() * (b - a))
  const boxes: [number, number, number, number][] = [[0, 0, int(6000, 14000), int(6000, 12000)]]
  const spans: [number, number, number, number][] = []
  for (let i = 0; i < int(1, 5); i++) {
    const [box] = boxes.splice(int(0, boxes.length - 1), 1) as [[number, number, number, number]]
    const [x, y, X, Y] = box
    if (X - x > Y - y) {
      const m = int(x + 1200, X - 1200)
      if (X - x < 2600) { boxes.push(box); continue }
      spans.push([m, y, m, Y])
      boxes.push([x, y, m, Y], [m, y, X, Y])
    } else {
      const m = int(y + 1200, Y - 1200)
      if (Y - y < 2600) { boxes.push(box); continue }
      spans.push([x, m, X, m])
      boxes.push([x, y, X, m], [x, m, X, Y])
    }
  }
  const [X, Y] = [Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))]
  spans.push([0, 0, X, 0], [X, 0, X, Y], [X, Y, 0, Y], [0, Y, 0, 0])
  // 다른 벽이 닿는 자리에서 나누면, 방을 하나씩 그린 집과 같다.
  const all = [...spans]
  const pieces = spans.flatMap((s) => {
    const [x1, y1, x2, y2] = s
    const vertical = x1 === x2
    const cuts = all.flatMap((o) => [[o[0], o[1]], [o[2], o[3]]] as const)
      .filter(([a, b]) => (vertical ? a === x1 && (b - y1) * (b - y2) < 0 : b === y1 && (a - x1) * (a - x2) < 0))
      .filter(() => next() < 0.6)
    const t = (c: readonly number[]) => Math.abs(vertical ? c[1]! - y1 : c[0]! - x1)
    const points = [[x1, y1], ...cuts.toSorted((a, b) => t(a) - t(b)), [x2, y2]].filter((c, i, list) => i === 0 || t(c) !== t(list[i - 1]!))
    return points.slice(1).map((q, i) => [...points[i]!, ...q] as [number, number, number, number])
  })
  // 방의 모서리에서 맞은편 벽으로, 또는 마주 보는 두 벽 사이로 비스듬한 벽을 둔다.
  if (diagonal) {
    for (const [x, y, X, Y] of boxes) {
      const [m, n] = [int(y + 400, Y - 400), int(x + 400, X - 400)]
      pieces.unshift(([[x, y, X, m], [x, Y, n, y], [n, y, int(x + 400, X - 400), Y]] as [number, number, number, number][])[int(0, 2)]!)
    }
  }
  const a = (degrees * Math.PI) / 180
  const turn = (x: number, y: number): [number, number] => [Math.round(x * Math.cos(a) - y * Math.sin(a)), Math.round(x * Math.sin(a) + y * Math.cos(a))]
  const walls: Spec[] = []
  const dividers: Spec[] = []
  pieces.forEach(([x1, y1, x2, y2], i) => {
    const spec: Spec = [`w${i}`, ...turn(x1, y1), ...turn(x2, y2), [60, 100, 101, 150, 200][int(0, 4)]!]
    if (i < pieces.length - 12 && next() < 0.2) dividers.push(spec)
    else walls.push(spec)
  })
  const rooms = boxes.map(([x, y, x2, y2], i): [string, number, number] => [`r${i}`, ...turn((x + x2) / 2, (y + y2) / 2)])
  return { scene: build(walls, dividers, rooms), next, int }
}
const lineOf = (s: Scene, kind: LineKind, id: string) => s[kind][id]!
/** p가 line을 늘인 직선에서 떨어진 거리 */
const offLine = (q: Point, { start, end }: { start: Point; end: Point }) =>
  Math.abs((end.x - start.x) * (q.y - start.y) - (end.y - start.y) * (q.x - start.x)) / distance(start, end)

describe.each([['수평·수직', 0], ['기울어진', 17], ['거의 수평인', 0.4]])('무작위 %s 집', (_, degrees) => {
  it('벽이 기울거나 떨어지지 않고, 방이 하나도 사라지지 않는다', () => {
    let done = 0
    let refused = 0
    for (let seed = 1; seed <= 400; seed++) {
      const { scene, next, int } = randomHouse(seed, degrees)
      // 돌리면서 좌표를 맞추다가 처음부터 어긋난 집은 비교할 수 없다.
      if (validateScene(scene).length > 0) continue
      const lines = (['walls', 'dividers'] as const).flatMap((kind) => Object.keys(scene[kind]).map((id) => ({ kind, id })))
      const one = lines[int(0, lines.length - 1)]!
      const named = linesPushedTogether(scene, [one])
      const { start, end } = lineOf(scene, one.kind, one.id)
      const size = (next() < 0.5 ? -1 : 1) * [int(1, 60), int(60, 900), int(900, 5000)][int(0, 2)]!
      const u = { x: (end.x - start.x) / distance(start, end), y: (end.y - start.y) / distance(start, end) }
      const delta = p(Math.round(-u.y * size), Math.round(u.x * size))
      let after: Scene
      try {
        after = applyChanges(scene, pushWalls(scene, named, delta))
      } catch (error) {
        if (!(error instanceof SceneError)) throw error
        refused += 1
        // 벽은 만나는 벽을 늘여 이어 두므로, 떨어진다는 이유로 거절할 일이 없다.
        if (one.kind === 'walls') expect(error.message, `seed ${seed} ${one.id}`).not.toMatch(/떨어집니다/)
        // 알려준 만큼은 실제로 밀 수 있어야 한다.
        const most = Number(/최대 ([\d,]+)mm/.exec(error.message)?.[1]?.replace(',', '') ?? 0)
        if (most > 0) pushWalls(scene, named, p(Math.round(-u.y * most * Math.sign(size)), Math.round(u.x * most * Math.sign(size))))
        else expect(error.message).toMatch(/더 밀 수 없습니다/)
        continue
      }
      done += 1
      const why = `seed ${seed} ${one.id} ${JSON.stringify(delta)}`
      parseScene(JSON.parse(JSON.stringify(after)))
      for (const { kind, id } of lines) {
        const [old, now] = [lineOf(scene, kind, id), lineOf(after, kind, id)]
        const isNamed = named.some((n) => n.id === id)
        const back = (q: Point) => (isNamed ? p(q.x - delta.x, q.y - delta.y) : q)
        // 짧은 벽은 반올림 때문에 늘인 직선이 크게 흔들리므로, 움직인 벽이 옛 벽의 양 끝을 지나는지도 함께 본다.
        const off = Math.max(...[now.start, now.end].map((q) => offLine(back(q), old)))
        const reach = 1 + Math.max(distance(now.start, old.start), distance(now.end, old.end)) / distance(old.start, old.end)
        expect(off, `${why} ${id}`).toBeLessThanOrEqual(degrees === 0 ? 0 : 1.5 * reach + 1)
        expect((now.end.x - now.start.x) * (old.end.x - old.start.x)
          + (now.end.y - now.start.y) * (old.end.y - old.start.y), `${why} ${id}`).toBeGreaterThan(0)
      }
      // 경계선은 벽을 줄이지 않으므로, 경계선에 닿아 있던 벽이 경계선 너머로 나와 열린 끝이 될 수 있다.
      const isDivider = named.every((n) => n.kind === 'dividers')
      const issues = (s: Scene) => validateScene(s).filter((i) => i.code !== 'OPEN_END' || !isDivider)
      expect(issues(after), why).toEqual(issues(scene))
      expect(levelOutlines(after, L).faces.length, why).toBe(levelOutlines(scene, L).faces.length)
      expect(roomOutlines(after, L).unassigned.length, why).toBe(roomOutlines(scene, L).unassigned.length)
    }
    expect(done).toBeGreaterThan(150)
    expect(refused).toBeGreaterThan(20)
  })
})

it.each([0, 17])('비스듬한 벽이 있는 무작위 집(%s도)에서 벽을 밀면 새로 엇갈리거나 열리는 곳이 없다', (degrees) => {
  type Seg = { id: string; start: Point; end: Point }
  const clear = (a: Seg, b: Seg) => [a.start, a.end].every((q) => distanceToSegment(q, b) > 4) && [b.start, b.end].every((q) => distanceToSegment(q, a) > 4)
  const crossing = (a: Seg, b: Seg) => {
    const side = (o: Seg, q: Point) => Math.sign((o.end.x - o.start.x) * (q.y - o.start.y) - (o.end.y - o.start.y) * (q.x - o.start.x))
    return clear(a, b) && side(a, b.start) !== side(a, b.end) && side(b, a.start) !== side(b, a.end)
  }
  let [done, refused] = [0, 0]
  for (let seed = 1; seed <= 500; seed++) {
    const { scene, next, int } = randomHouse(seed, degrees, true)
    if (validateScene(scene).length > 0) continue
    const ids = Object.keys(scene.walls)
    const id = ids[int(0, ids.length - 1)]!
    const { start, end } = scene.walls[id]!
    const size = (next() < 0.5 ? -1 : 1) * [int(60, 900), int(900, 5000)][int(0, 1)]!
    const delta = p(Math.round(-(end.y - start.y) / distance(start, end) * size), Math.round((end.x - start.x) / distance(start, end) * size))
    const named = linesPushedTogether(scene, wall(id))
    let after: Scene
    try { after = applyChanges(scene, pushWalls(scene, named, delta)) } catch (error) {
      if (!(error instanceof SceneError)) throw error
      refused += 1
      const most = Number(/최대 ([\d,]+)mm/.exec(error.message)?.[1]?.replace(',', '') ?? 0)
      const scale = most / Math.abs(size)
      if (most > 0) pushWalls(scene, named, p(Math.round(delta.x * scale), Math.round(delta.y * scale)))
      continue
    }
    done += 1
    const why = `seed ${seed} ${id} ${size}`
    expect(validateScene(after).filter((i) => i.code === 'OPEN_END'), why).toEqual([])
    const lines = (s: Scene): Seg[] => [...Object.values(s.walls), ...Object.values(s.dividers)]
    const [old, now] = [lines(scene), lines(after)]
    // 전부터 이어져 있던 벽은, 다른 벽이 붙들고 있어 줄지 못하면 민 벽 너머로 남을 수 있다.
    old.forEach((a, i) => old.forEach((b, k) => {
      if (i < k && clear(a, b) && !crossing(a, b)) expect(crossing(now[i]!, now[k]!), `${why}: ${a.id}와 ${b.id}`).toBe(false)
    }))
  }
  expect([done > 100, refused > 30], `${done} ${refused}`).toEqual([true, true])
})

it.each([0, 17, 45])('무작위 집(%s도)에서 미는 벽을 한 직선 위의 두 벽으로 나눠도 밀리는지와 최대 거리가 같다', (degrees) => {
  const tried = { 밀림: 0, 거절: 0, 꺾임: 0 }
  for (let seed = 1; seed <= 1200; seed++) {
    const { scene, next, int } = randomHouse(seed, degrees, seed % 3 > 0)
    const ids = Object.keys(scene.walls)
    const id = ids[int(0, ids.length - 1)]!
    const whole = scene.walls[id]!
    const { start, end } = whole
    // 비스듬한 벽 자신을 밀면 양 끝이 이웃을 따라 비껴 가서, 나눈 자리가 벽의 끝을 벗어나는 만큼 먼저 막힌다. 그런 차이는 맞다.
    const turned = Math.atan2(end.y - start.y, end.x - start.x) - (degrees * Math.PI) / 180
    if (Math.abs(Math.sin(2 * turned)) > 0.02) continue
    const t = 0.1 + next() * 0.8
    const cut = p(Math.round(start.x + (end.x - start.x) * t), Math.round(start.y + (end.y - start.y) * t))
    // 이음매에 놓인 자리는 뺀다. 나눈 자리를 정수로 맞추느라, 기울어진 집에서 닿아 있던 끝이 1mm 넘게 뜨는 경우도 뺀다.
    const others = [...Object.values(scene.walls), ...Object.values(scene.dividers)].filter((l) => l.id !== id)
    const parts = [{ start, end: cut }, { start: cut, end }]
    if (others.some((l) => distanceToSegment(cut, l) < 10 || [l.start, l.end].some((q) =>
      distanceToSegment(q, whole) <= TOLERANCE !== parts.some((part) => distanceToSegment(q, part) <= TOLERANCE)))) continue
    const split: Scene = { ...scene, openings: {}, walls: { ...scene.walls, [id]: { ...whole, end: cut }, half: { ...whole, id: 'half', start: cut } } }
    // 나눈 자리를 정수로 맞추면서 1mm 넘게 꺾이면 한 직선으로 보지 않아 함께 밀지 않는다.
    if (!linesPushedTogether(split, wall(id)).some((l) => l.id === 'half')) { tried.꺾임 += 1; continue }
    const size = (next() < 0.5 ? -1 : 1) * [int(1, 900), int(900, 5000)][int(0, 1)]!
    const delta = p(Math.round(-(end.y - start.y) / distance(start, end) * size), Math.round((end.x - start.x) / distance(start, end) * size))
    const result = (s: Scene) => {
      try { pushWalls(s, linesPushedTogether(s, wall(id)), delta); return '밀림' } catch (error) {
        if (!(error instanceof SceneError)) throw error
        return Number(/최대 ([\d,]+)mm/.exec(error.message)?.[1]?.replace(',', '') ?? 0)
      }
    }
    const [one, two] = [result({ ...scene, openings: {} }), result(split)]
    const why = `seed ${seed} ${id} ${size}: 하나 ${one}, 둘 ${two}`
    tried[one === '밀림' ? '밀림' : '거절'] += 1
    // 좌표를 맞추느라 몇 mm는 다를 수 있다.
    if (typeof one === 'string' || typeof two === 'string') expect(two, why).toBe(one)
    else expect(Math.abs(one - two), why).toBeLessThanOrEqual(6)
  }
  expect(Math.min(tried.밀림, tried.거절), JSON.stringify(tried)).toBeGreaterThan(50)
  expect(tried.꺾임).toBeLessThan(10)
})

it('좌표를 맞추느라 살짝 꺾인 벽에 닿아 있던 끝을 다시 붙인다', () => {
  // 다시 붙이지 않으면 떨어진다는 이유로 거절되던 집들이다.
  for (const [degrees, seed, id, size] of [[17, 3049, 'w2', -2628], [17, 4384, 'w6', 4263], [17, 5865, 'w2', 4684], [0.4, 1035, 'w10', -223], [0.4, 3467, 'w4', -54]] as const) {
    const { scene } = randomHouse(seed, degrees)
    const { start, end } = scene.walls[id]!
    const length = distance(start, end)
    const delta = [Math.round((-(end.y - start.y) / length) * size), Math.round(((end.x - start.x) / length) * size)] as const
    const after = push(scene, linesPushedTogether(scene, wall(id)), ...delta)
    expect(validateScene(after), `${degrees} ${seed}`).toEqual(validateScene(scene))
  }
})

describe('예시 집', () => {
  it('어느 벽을 밀어도 다른 벽이 기울지 않거나 이유와 함께 거절한다', () => {
    let done = 0
    for (const id of Object.keys(homeScene.walls)) {
      const { start, end } = homeScene.walls[id]!
      for (const size of [-700, -120, 40, 300]) {
        const delta = start.x === end.x ? p(size, 0) : p(0, size)
        let after: Scene
        try { after = applyChanges(homeScene, pushWalls(homeScene, linesPushedTogether(homeScene, wall(id)), delta)) } catch (error) {
          expect(error).toBeInstanceOf(SceneError)
          continue
        }
        done += 1
        for (const w of Object.values(after.walls)) expect(w.start.x === w.end.x || w.start.y === w.end.y, `${id} ${size} ${w.id}`).toBe(true)
        expect(validateScene(after).filter((i) => ['OPEN_END', 'ROOM_NOT_ENCLOSED', 'ROOMS_SHARE_REGION'].includes(i.code)), `${id} ${size}`).toEqual([])
      }
    }
    expect(done).toBeGreaterThan(40)
  })

  it('닿아 있던 끝은 모두 어떤 선에 닿아 있다', () => {
    const after = push(homeScene, wall('wall-bedroom-bath'), 300, 0)
    const all = Object.values(after.walls)
    for (const w of all) for (const q of [w.start, w.end]) expect(all.some((o) => o !== w && distanceToSegment(q, o) <= TOLERANCE)).toBe(true)
  })

  it('이름 같은 다른 값은 건드리지 않는다', () => {
    const s = applyChanges(homeScene, updateEntity(homeScene, 'walls', 'wall-middle', { thickness: 150 }))
    const after = push(s, wall('wall-middle'), 0, 100)
    expect({ ...after.walls['wall-middle'], start: 0, end: 0, provenance: 0 }).toEqual({ ...s.walls['wall-middle'], start: 0, end: 0, provenance: 0 })
  })
})
