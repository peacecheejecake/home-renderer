import {
  addEntity, applyChanges, diffScenes, moveCorner, placeFurniture, removeEntity, updateEntity, type Change, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { chooseAll, choiceMap, planMerge } from '../src/core.ts'
import {
  autoDecisions, choiceLabel, conflictReason, describeConflictSide, entityLabel, formatValue, groupByRoom, hiddenReason,
  issueLabel, plainName,
} from '../src/ui/compare-model.ts'
import { VERSIONS } from './merge-support/edits.ts'

const edit = (s: Scene, ...steps: ((s: Scene) => Change[])[]) => steps.reduce((acc, step) => applyChanges(acc, step(acc)), s)
const place = (id: string, x: number, y: number, v = 0) => (s: Scene) =>
  placeFurniture(s, VERSIONS[v]!, { id, levelId: 'level-1', position: { x, y, elevation: 0 }, rotation: 0 })
const B = edit(homeScene, place('sofa', 1300, 1500), place('bed', 1700, 4700, 2))
const names = { ours: 'main', theirs: '거실 안' }

describe('이름과 값', () => {
  it('요소 이름은 이름이 있으면 이름과 종류, 없으면 종류와 치수다', () => {
    expect(entityLabel([B], { kind: 'placements', id: 'sofa' })).toBe('소파 (가구)')
    expect(entityLabel([B], { kind: 'rooms', id: 'room-living' })).toBe('거실 (방)')
    expect(entityLabel([B], { kind: 'walls', id: 'wall-top' })).toBe('벽 · 길이 6,300 mm')
    expect(entityLabel([B], { kind: 'openings', id: 'door-bedroom' })).toBe('문 · 폭 645 mm')
    expect(entityLabel([B], { kind: 'placements', id: '없음' })).toBe('가구')
  })

  it('이름의 글자 방향 문자와 줄바꿈을 지우고 길면 줄인다', () => {
    expect(plainName('a\u202eb\nc')).toBe('ab c')
    expect(plainName('가'.repeat(50))).toBe(`${'가'.repeat(40)}…`)
  })

  it('필드 값을 사람이 읽는 글로 바꾼다', () => {
    expect(formatValue('placements', 'position', { x: 1300, y: 1500, elevation: 0 }, [B])).toBe('(1,300, 1,500)')
    expect(formatValue('placements', 'position', { x: 1, y: 2, elevation: 300 }, [B])).toBe('(1, 2), 바닥에서 300 mm')
    expect(formatValue('openings', 'position', { wallId: 'wall-top', x: 10, y: 0 }, [B])).toBe('벽 · 길이 6,300 mm 위 (10, 0)')
    expect(formatValue('placements', 'size', { width: 2000, depth: 900, height: 800 }, [B])).toBe('2,000 × 900 × 800 mm')
    expect(formatValue('placements', 'item', B.placements.sofa!.item, [B])).toBe('소파')
    expect(formatValue('placements', 'item', { type: 'void' }, [B])).toBe('빈 공간')
    expect(formatValue('rooms', 'type', 'kitchen', [B])).toBe('주방')
    expect(formatValue('rooms', 'name', '큰 거실', [B])).toBe('“큰 거실”')
    expect(formatValue('rooms', 'floorColor', '#DDEEFF', [B])).toBe('#ddeeff')
    expect(formatValue('rooms', 'levelId', 'level-1', [B])).toBe('1층 (층)')
    expect(formatValue('walls', 'thickness', 100, [B])).toBe('100 mm')
    expect(formatValue('placements', 'rotation', 90, [B])).toBe('90°')
    expect(formatValue('openings', 'swing', { hinge: 'end', side: 'left' }, [B])).toBe('경첩 끝 쪽, 왼쪽으로 열림')
    expect(formatValue('rooms', 'floorColor', undefined, [B])).toBe('없음')
    // 표에 없는 새 필드도 글로 보인다.
    expect(formatValue('rooms', 'newField', { a: 1 }, [B])).toBe('{"a":1}')
  })

  it('새 문제는 대상 이름과 설명이다', () => {
    expect(issueLabel({ code: 'OPEN_END', severity: 'error', targets: [{ kind: 'walls', id: 'wall-top' }] }, [B]))
      .toEqual({ title: '벽 · 길이 6,300 mm', detail: '끝이 다른 벽에 닿지 않았습니다.' })
  })
})

describe('충돌 글', () => {
  const O = edit(B,
    (s) => updateEntity(s, 'rooms', 'room-living', { name: '큰 거실' }),
    (s) => removeEntity(s, 'placements', 'bed'),
    (s) => moveCorner(s, 'level-1', { x: 7500, y: 2030 }, { x: 7700, y: 2030 }))
  const T = edit(B,
    (s) => updateEntity(s, 'rooms', 'room-living', { name: '가족실' }),
    (s) => updateEntity(s, 'placements', 'bed', { position: { x: 1900, y: 4700, elevation: 0 } }),
    (s) => moveCorner(s, 'level-1', { x: 7500, y: 2030 }, { x: 7500, y: 1800 }),
    place('desk', 6275, 3400, 3),
    (s) => updateEntity(s, 'rooms', 'room-bedroom', { floorColor: '#ddeeff' }))
  const plan = planMerge(B, O, T)
  const byType = (type: string) => plan.conflicts.find((c) => c.type === type)!

  it('필드 충돌은 양쪽 값을, 삭제 충돌은 지움과 고친 필드를 보인다', () => {
    expect(plan.conflicts.map((c) => c.type).sort()).toEqual(['delete', 'field', 'geometry'])
    const field = byType('field')
    expect(conflictReason(field, names)).toBe('양쪽이 이름을(를) 서로 다르게 바꿨습니다.')
    expect(describeConflictSide(field.items[0]!, 'ours', [O])).toBe('이름 “큰 거실”')
    expect(describeConflictSide(field.items[0]!, 'theirs', [T])).toBe('이름 “가족실”')
    expect(choiceLabel(field, 'theirs', names)).toBe('거실 안 쪽')

    const del = byType('delete')
    expect(conflictReason(del, names)).toBe('main 쪽은 지웠고 거실 안 쪽은 고쳤습니다.')
    expect(describeConflictSide(del.items[0]!, 'ours', [O])).toBe('지움')
    expect(describeConflictSide(del.items[0]!, 'theirs', [T])).toBe('고침: 위치')
    expect(choiceLabel(del, 'ours', names)).toBe('지우기 (main 쪽)')
    expect(choiceLabel(del, 'theirs', names)).toBe('살리기 (거실 안 쪽)')

    const geometry = byType('geometry')
    expect(describeConflictSide(geometry.items[0]!, 'ours', [O])).toMatch(/^(시작점|끝점) \(/)
  })

  it('지워진 부모에 다른 쪽이 새로 더한 딸린 요소는 지운 쪽에서 "함께 지워짐"이다', () => {
    const O2 = edit(B, (s) => removeEntity(s, 'walls', 'wall-top'))
    const T2 = edit(B, (s) => addEntity(s, 'openings', {
      id: 'w1', position: { wallId: 'wall-top', x: 1200, y: 0 }, kind: 'window', width: 1200, height: 1200, sillHeight: 900,
    }))
    const p = planMerge(B, O2, T2)
    expect(p.conflicts.map((c) => c.key)).toEqual(['delete:walls:wall-top'])
    const [conflict] = p.conflicts
    const line = (side: 'ours' | 'theirs') =>
      conflict!.items.map((i) => `${entityLabel([O2, T2], i)}: ${describeConflictSide(i, side, [O2, T2])}`)
    expect(line('ours')).toEqual(['벽 · 길이 6,300 mm: 지움', '창 · 폭 1,200 mm: 함께 지워짐'])
    expect(line('theirs')).toEqual(['벽 · 길이 6,300 mm: 그대로 둠', '창 · 폭 1,200 mm: 새로 더함'])
    expect(conflictReason(conflict!, names)).toBe('main 쪽은 지웠고 거실 안 쪽은 거기에 딸린 것을 고치거나 더했습니다.')
  })

  it('자동으로 정한 것은 결과와 받는 쪽의 차이에서 충돌 항목을 뺀 것이다', () => {
    const r = plan.resolve(choiceMap(chooseAll(plan, 'theirs')))
    if (r.status !== 'ok') throw new Error('고르지 않음')
    const auto = autoDecisions(O, r.scene, plan.conflicts)
    const keys = auto.map((e) => `${e.kind}:${e.id}`)
    expect(keys).toContain('placements:desk')
    expect(keys).toContain('rooms:room-bedroom')
    // 고른 충돌(방 이름, 침대, 모서리)은 빠진다.
    expect(keys).not.toContain('rooms:room-living')
    expect(keys).not.toContain('placements:bed')
    for (const item of plan.conflicts.flatMap((c) => c.items)) {
      const entry = auto.find((e) => e.kind === item.kind && e.id === item.id)
      if (entry && item.fields) for (const f of item.fields) expect(entry.fields).not.toContain(f)
    }
  })

  it('한 요소의 일부 필드만 충돌이면 그 필드만 빼고 남은 것으로 이동·변경을 다시 정한다', () => {
    const O2 = edit(B, (s) => updateEntity(s, 'rooms', 'room-living', { name: '큰 거실' }))
    const T2 = edit(B,
      (s) => updateEntity(s, 'rooms', 'room-living', { name: '가족실', anchor: { x: 1400, y: 1550 } }))
    const p = planMerge(B, O2, T2)
    const r = p.resolve(choiceMap(chooseAll(p, 'theirs')))
    if (r.status !== 'ok') throw new Error('고르지 않음')
    expect(diffScenes(O2, r.scene).find((e) => e.id === 'room-living')).toMatchObject({ type: 'changed', fields: ['anchor', 'name'] })
    expect(autoDecisions(O2, r.scene, p.conflicts)).toEqual([
      { kind: 'rooms', id: 'room-living', type: 'moved', fields: ['anchor'], provenanceOnly: [] },
    ])
  })
})

describe('방별로 묶기', () => {
  it('가구는 놓인 방, 방은 자기 묶음, 벽·문·창은 따로, 가구 정보는 맨 뒤이고 면적 차이를 보인다', () => {
    const A = edit(B,
      place('desk', 6275, 3400, 3),
      (s) => updateEntity(s, 'rooms', 'room-living', { name: '큰 거실' }),
      (s) => moveCorner(s, 'level-1', { x: 7500, y: 2030 }, { x: 7700, y: 2030 }),
      (s) => updateEntity(s, 'openings', 'door-bedroom', { width: 700 }),
      (s) => addEntity(s, 'photos', { id: 'ph', roomId: 'room-bedroom', imageId: 'img', width: 10, height: 10 }),
      place('outside', 20_000, 20_000))
    const groups = groupByRoom(B, A, diffScenes(B, A))
    const of = (id: string) => groups.find((g) => g.entries.some((e) => e.id === id))!
    expect(of('desk').label).toBe('방 3')
    expect(of('room-living').label).toBe('큰 거실')
    expect(of('ph').label).toBe('침실')
    expect(of('wall-room3-top').label).toBe('벽·문·창')
    expect(of('door-bedroom').label).toBe('벽·문·창')
    expect(of('outside').label).toBe('방 밖')
    expect(groups.at(-1)!.key).toBe('furnitureVersions')
    expect(groups.map((g) => g.key.split(':')[0])).toEqual(['room', 'room', 'room', 'outside', 'structure', 'furnitureVersions'])
    // 방 3 모서리를 옮겨 면적이 커졌다.
    const room3 = groups.find((g) => g.key === 'room:room-3')!
    expect(room3.area!.after!).toBeGreaterThan(room3.area!.before!)
    expect(of('room-living').area).toBeUndefined()
  })

  it('지워진 요소는 옛 장면에서 방을 찾고, 층이 둘 이상이면 방 이름에 층을 붙인다', () => {
    // 새 장면에서는 침실 방도 지워 그 자리가 방 밖이 된다. 옛 장면에서 찾아야 침실 묶음에 든다.
    const A = edit(B,
      (s) => removeEntity(s, 'placements', 'bed'),
      (s) => removeEntity(s, 'rooms', 'room-bedroom'),
      (s) => addEntity(s, 'levels', { id: 'level-2', name: '2층', elevation: 2600, ceilingHeight: 2300 }))
    const groups = groupByRoom(B, A, diffScenes(B, A))
    expect(groups.find((g) => g.entries.some((e) => e.id === 'bed'))!.label).toBe('침실 · 1층')
    expect(groups.find((g) => g.key === 'levels')!.label).toBe('층')
  })

  it('출처만 바뀐 항목과 가구 정보는 숨길 항목이다', () => {
    expect(hiddenReason({ kind: 'furnitureVersions', id: 'x', type: 'added', fields: [], provenanceOnly: [] })).toBe('furnitureVersions')
    expect(hiddenReason({ kind: 'walls', id: 'x', type: 'changed', fields: [], provenanceOnly: ['start'] })).toBe('provenance')
    expect(hiddenReason({ kind: 'walls', id: 'x', type: 'moved', fields: ['start'], provenanceOnly: [] })).toBeNull()
  })
})
