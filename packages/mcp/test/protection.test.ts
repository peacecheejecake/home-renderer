import { SceneError, kinds, runEdits, type Edit, type Scene } from '@home-renderer/scene-core'
import { beforeAll, expect, it } from 'vitest'
import { homeScene } from '../../scene-core/fixtures/home.ts'
import { compile, execute, newContext } from '../src/edits.ts'
import type { ToolEdit } from '../src/input.ts'
import { rid, agent, clone, type Json } from './helpers.ts'

/**
 * 편집 여러 개를 한 요청에 무작위로 섞어, 허용하지 않은 사용자 값이 바뀌지 않는지 본다.
 * 편집 사이마다 장면을 견주므로, 앞 편집이 새로 만든 요소를 뒤 편집이 바꾸는 것까지 본다.
 * 무엇이 허용되는지는 scene-core의 판단이나 결과 보고를 쓰지 않고, 보낸 목록과 좌표만으로 따로 판단한다.
 */

const actor = { type: 'agent', name: '시험' } as const
const SIDES = ['left', 'right', 'up', 'down'] as const
interface Allow { overwrite: { kind: string; id: string; field: string }[]; remove: { kind: string; id: string }[] }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/** 비어 있는 값은 사용자가 일부러 비웠다는 기록이 있을 때만 사용자의 것이다. */
const isUsers = (entity: Json, field: string) => (entity.provenance?.[field]?.source ?? (field in entity ? 'user' : '')) === 'user'
const linesOf = (scene: Json): Json[] => [...Object.values(scene.walls), ...Object.values(scene.dividers)]
const gap = (a: Json, b: Json) => Math.hypot(a.x - b.x, a.y - b.y)
/** 점과 선분 사이의 거리 */
function away(p: Json, { start: a, end: b }: Json) {
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (gap(a, b) ** 2 || 1)))
  return gap(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) })
}
/** 점이 선분을 늘인 직선에서 벗어난 거리 */
const offLine = (p: Json, { start: a, end: b }: Json) => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / gap(a, b)

/** 허용 없이 바뀐 사용자 값 */
function violations(before: Json, after: Json, allow: Allow): string[] {
  const found: string[] = []
  const old = linesOf(before)
  const moved = linesOf(after).filter((l) => { const o = old.find((x) => x.id === l.id); return !o || !same([o.start, o.end], [l.start, l.end]) })
  const changed = old.filter((o) => { const l = linesOf(after).find((x) => x.id === o.id); return !l || !same([o.start, o.end], [l.start, l.end]) })
  const lineChanged = moved.length > 0 || linesOf(after).length !== old.length
  for (const kind of kinds) {
    for (const [id, was] of Object.entries(before[kind]) as [string, Json][]) {
      const now = after[kind][id]
      if (!now) {
        const owned = Object.keys(was).some((f) => f !== 'id' && f !== 'provenance' && isUsers(was, f))
        if (owned && !allow.remove.some((p) => p.kind === kind && p.id === id)) found.push(`${kind} ${id} 삭제`)
        continue
      }
      for (const field of new Set([...Object.keys(was), ...Object.keys(now)])) {
        if (field === 'id' || field === 'provenance' || !isUsers(was, field)) continue
        if (!isUsers(now, field)) found.push(`${kind} ${id} ${field} 소유`)
        if (same(was[field], now[field]) || allow.overwrite.some((p) => p.kind === kind && p.id === id && p.field === field)) continue
        // 시킨 선에 이어진 선은 제 방향으로만 늘거나 줄어 다른 선에 닿은 채로 있다. 이어진 선이 바뀐 적이 없으면 따라간 것이 아니다.
        const touches = (p: Json, lines: Json[]) => lines.some((l) => l.id !== id && away(p, l) <= 2)
        const follows = field === 'start' || field === 'end'
          ? offLine(now[field], was) <= 2 && touches(now[field], linesOf(after)) && (touches(now[field], moved) || touches(was[field], changed))
          // 문·창은 벽이 움직이거나 나뉘어도 벽을 따라 본 자리가 그대로다.
          : kind === 'openings' && field === 'position' ? isCarried(before, was, now)
            : kind === 'rooms' && field === 'anchor' && lineChanged
        if (!follows) found.push(`${kind} ${id} ${field}`)
      }
    }
  }
  // 사용자의 선을 나누어 생긴 부분도, 사용자가 정한 끝은 사용자의 것이다.
  for (const kind of ['walls', 'dividers']) {
    for (const was of Object.values(before[kind]) as Json[]) {
      for (const line of Object.values(after[kind]) as Json[]) {
        if (before[kind][line.id] || away(line.start, was) > 2 || away(line.end, was) > 2) continue
        for (const end of ['start', 'end']) if (isUsers(was, end) && gap(line[end], was[end]) <= 2 && !isUsers(line, end)) found.push(`${kind} ${line.id} ${end} 소유`)
      }
    }
  }
  return found
}
function isCarried(before: Json, { position: p }: Json, { position: q }: Json) {
  const { start, end } = before.walls[p.wallId]
  return Math.abs((q.x - p.x) * (end.x - start.x) + (q.y - p.y) * (end.y - start.y)) / gap(start, end) <= 2
}

function random(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1))
  const pick = <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!
  const some = (o: object, p = 0.6) => Object.fromEntries(Object.entries(o).filter(() => next() < p))
  return { next, int, pick, some }
}
type Random = ReturnType<typeof random>

/** 지금 장면에 할 수 있을 법한 편집 하나. 모든 종류가 나온다. */
function makeEdit(scene: Json, { next, int, pick, some }: Random): ToolEdit | null {
  const id = (kind: string) => pick(Object.keys(scene[kind]))
  const room = () => id('rooms')
  const side = () => pick(SIDES)
  const line = () => pick([id('walls'), id('dividers') ?? id('walls'), { room: room(), side: side() }, { between: [room(), room()] }])
  const wall = () => pick([id('walls'), { room: room(), side: side() }])
  const at = () => pick(['center', { from: side(), distance: int(0, 2000) }])
  const point = () => ({ x: int(0, 90) * 100, y: int(0, 90) * 100 })
  const makers: Record<ToolEdit['action'], () => object> = {
    add_room: () => ({ name: `새 방 ${int(1, 999)}`, width: int(800, 4000), depth: int(800, 4000), attach: { room: room(), side: side() } }),
    resize_room: () => ({ room: room(), side: side(), by: int(-9, 9) * 100 || 100 }),
    split_room: () => ({ room: room(), with: pick(['wall', 'divider']), from: side(), size: int(500, 2500) }),
    join_rooms: () => { const a = room(); return { rooms: [a, room()], ...some({ keep: a }, 0.8) } },
    update_room: () => ({ room: room(), name: `이름 ${int(1, 999)}`, ...some({ type: 'other', floor_color: '#112233' }) }),
    move_wall: () => ({ wall: line(), toward: side(), distance: int(1, 9) * 100 }),
    update_wall: () => ({ wall: wall(), thickness: int(60, 250) }),
    split_wall: () => ({ wall: id('walls'), from: side(), distance: int(100, 3000) }),
    draw_line: () => ({ kind: pick(['wall', 'divider']), start: point(), end: point() }),
    find_rooms: () => ({}),
    add_opening: () => ({ kind: pick(['door', 'window', 'passage']), wall: wall(), width: int(500, 1200), ...some({ at: at() }) }),
    move_opening: () => ({ opening: id('openings'), ...pick<object>([{ toward: side(), distance: int(1, 800) }, { at: at() }, { wall: wall() }]) }),
    update_opening: () => ({ opening: id('openings'), width: int(500, 1500), ...some({ kind: 'door', hinge: side() }) }),
    add_fixture: () => ({ kind: pick(['toilet', 'washbasin', 'other']), room: room(), against: side() }),
    move_fixture: () => ({ fixture: id('fixtures'), ...pick<object>([{ toward: side(), distance: int(1, 500) }, { against: side() }]) }),
    update_fixture: () => ({ fixture: id('fixtures'), ...some({ name: '새 이름', size: { depth: int(300, 800) }, elevation: int(0, 500) }, 0.8) }),
    remove: () => { const kind = pick(['rooms', 'walls', 'dividers', 'openings', 'fixtures']); return { target: id(kind), ...(kind === 'rooms' && some({ with_walls: true })) } },
    set_ceiling_height: () => ({ height: int(2100, 2800) }),
  } as Record<ToolEdit['action'], () => object>
  // 나눈 선이 남는 편집과 그것을 옮기는 편집이 이어져야 드러나는 문제가 있어 더 자주 고른다.
  const action = pick([...Object.keys(makers), 'join_rooms', 'join_rooms', 'resize_room', 'move_wall'] as ToolEdit['action'][])
  const edit = { action, ...makers[action]() }
  return Object.values(edit).includes(undefined as never) ? null : edit as ToolEdit
}

/** 경계선을 사이에 둔 두 방을 합친다. */
function makeJoin(scene: Json, { pick }: Random): ToolEdit | null {
  const named = (name: string) => (Object.values(scene.rooms) as Json[]).find((r) => r.name === name)?.id
  const rooms = [named('주방'), named('거실')]
  return rooms.every(Boolean) ? { action: 'join_rooms', rooms: rooms as [string, string], keep: pick(rooms) } : null
}

/** 요소마다, 필드마다 사용자나 에이전트가 정한 것으로 나눈다. */
function mixOwners(scene: Json, { next }: Random): Scene {
  const mixed = clone(scene)
  for (const kind of kinds) {
    for (const entity of Object.values(mixed[kind]) as Json[]) {
      delete entity.provenance
      const byAgent = next()
      if (byAgent < 0.5) continue
      const fields = Object.keys(entity).filter((f) => f !== 'id' && f !== 'provenance' && (byAgent > 0.75 || next() < 0.5))
      if (fields.length > 0) entity.provenance = Object.fromEntries(fields.map((f) => [f, { source: 'ai' }]))
    }
  }
  return mixed
}

function makeAllow(scene: Json, { next }: Random): Allow {
  const [p, q] = [next() * 0.8, next() * 0.8]
  const allow: Allow = { overwrite: [], remove: [] }
  for (const kind of kinds) {
    for (const [id, entity] of Object.entries(scene[kind]) as [string, Json][]) {
      for (const each of kind === 'walls' || kind === 'dividers' ? [id, `${id}~between`, `${id}~after`] : [id]) {
        if (next() < q) allow.remove.push({ kind, id: each })
        for (const field of Object.keys(entity)) if (field !== 'id' && field !== 'provenance' && next() < p) allow.overwrite.push({ kind, id: each, field })
      }
    }
  }
  return allow
}

const homes: Json[] = [homeScene]
beforeAll(async () => {
  const a = agent()
  const { home } = await a.call('create_home', { request_id: rid('c'), name: '집' })
  const built = await a.edit(home.id, [
    { action: 'add_room', name: '거실', width: 9000, depth: 5000 },
    { action: 'split_room', room: '거실', with: 'divider', from: 'up', size: 2000, name: '주방' },
    { action: 'split_room', room: '거실', with: 'wall', from: 'left', size: 2500, name: '서재' },
    { action: 'split_room', room: '거실', with: 'wall', from: 'right', size: 2500, name: '창고' },
    { action: 'add_opening', kind: 'door', wall: { between: ['거실', '서재'] } },
    { action: 'add_opening', kind: 'window', wall: { room: '주방', side: 'up' } },
    { action: 'add_fixture', kind: 'washbasin', room: '주방', against: 'left' },
  ])
  expect(built).toMatchObject({ applied: true })
  homes.push(clone(a.connection.state(home.id).scene))
})

it('편집을 여럿 섞은 요청에서도, 보낸 허용에 없는 사용자 값은 바뀌지 않는다', { timeout: 300_000 }, () => {
  const count = 500
  const ran = new Map<string, number>()
  let mixed = 0
  for (let seed = 1; seed <= count; seed++) {
    const r = random(seed)
    const scene = mixOwners(homes[seed % 4 === 0 ? 0 : 1], r)
    const sent = makeAllow(scene, r)
    const context = newContext(actor, clone(sent))
    const done: ToolEdit[] = []
    const steps = Array.from({ length: r.int(2, 8) }, (_, number): Edit => (editor) => {
      for (let i = 0; i < 12; i++) {
        const before = editor.scene
        // 선을 일부만 없애고 남은 것을 뒤의 편집이 옮기는 요청이 넉넉히 나오게 한다.
        const edit = number === 0 && i === 0 && r.next() < 0.5 ? makeJoin(before, r) : makeEdit(before, r)
        if (!edit) continue
        // 잘못된 편집 하나로 요청 전체가 거절되지 않게, 되는 편집만 넣는다.
        const trial = newContext(actor, clone(sent))
        if (!runEdits(before, { actor, label: '', allow: trial.allow }, compile([edit], trial)).ok) continue
        compile([edit], context)[0]!(editor)
        done.push(edit)
        expect(violations(before, editor.scene, sent), `${seed}: ${JSON.stringify(done)}`).toEqual([])
        if (editor.scene !== before) ran.set(edit.action, (ran.get(edit.action) ?? 0) + 1)
        return
      }
    })
    const result = runEdits(scene, { actor, label: '시험', allow: context.allow }, steps)
    if (!result.ok) throw new SceneError('INVALID', `${seed}: ${result.reason} ${JSON.stringify(done)}`)
    expect(context.allow, `${seed}: 허용 목록`).toEqual(sent)
    if (done.length > 1) mixed++
  }
  // 시험이 빈 요청만 돌리고 통과하지 않게 한다.
  expect(mixed).toBeGreaterThan(count * 0.9)
  expect(ran.get('join_rooms')).toBeGreaterThan(count / 25)
  expect(ran.size).toBeGreaterThanOrEqual(17)
})

it('needs에는 그 편집에 꼭 필요한 것만 있고, 그대로 허용하면 통째로 된다', { timeout: 300_000 }, () => {
  const count = 500
  const extra: string[] = []
  let asked = 0
  for (let seed = 1; seed <= count * 2; seed++) {
    const r = random(seed + 1e6)
    const scene = mixOwners(homes[seed % 2], r)
    const edit = makeEdit(scene, r)
    if (!edit) continue
    const go = (allow: Json) => execute(scene, [edit], { actor, label: '', allow })
    const { ran, context } = go({})
    const needs = context.skipped[0]?.needs
    if (!ran.ok || !needs || edit.action === 'update_fixture') continue
    asked++
    const label = `${seed}: ${JSON.stringify(edit)} ${JSON.stringify(needs)}`
    expect(ran.batch.changes, label).toEqual([])
    const full = go(needs)
    expect(full.ran.ok && full.context.skipped.length === 0, label).toBe(true)
    for (const list of ['overwrite', 'remove'] as const) {
      for (const item of needs[list]) {
        const less = go({ ...needs, [list]: (needs[list] as Json[]).filter((x) => x !== item) })
        if (less.ran.ok && less.context.skipped.length === 0) extra.push(`${label} 남는 것 ${JSON.stringify(item)}`)
      }
    }
  }
  expect(asked).toBeGreaterThan(count / 10)
  expect(extra).toEqual([])
})

it('미리 센 것이 틀려 실제 실행에서 막혀도, 절반만 적용하지 않고 통째로 건너뛴다', () => {
  const scene = clone(homes[1])
  for (const kind of kinds) for (const entity of Object.values(scene[kind]) as Json[]) delete entity.provenance
  const [divider] = Object.values(scene.dividers) as Json[]
  // 나누는 것만 허용하고 지우는 것은 허용하지 않아, 그대로 실행하면 경계선이 나뉜 채로 남는다.
  const allow = { overwrite: [{ kind: 'dividers', id: divider.id, field: 'end' }] } as const
  const edits: ToolEdit[] = [{ action: 'join_rooms', rooms: ['주방', '거실'], keep: '거실' }, { action: 'set_ceiling_height', height: 2500 }, { action: 'add_fixture', kind: 'toilet', room: '서재', against: 'down' }]
  const { ran, context } = execute(scene, edits, { actor, label: '', allow }, () => null)
  if (!ran.ok) throw new Error(ran.reason)
  expect(ran.scene.dividers).toEqual(scene.dividers)
  expect(ran.scene.rooms).toEqual(scene.rooms)
  expect(Object.keys(ran.scene.fixtures)).toHaveLength(Object.keys(scene.fixtures).length + 1)
  expect(context.skipped).toMatchObject([{ edit: 0, needs: { overwrite: [], remove: expect.arrayContaining([{ kind: 'dividers', id: `${divider.id}~between` }]) } }])
})
