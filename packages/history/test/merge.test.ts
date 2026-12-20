import {
  addEntity, applyChanges, changesBetween, checkBatch, moveCorner, moveLine, placeFurniture, pruneFurnitureVersions,
  removeEntity, sameEntity, updateEntity, validateScene, type Change, type Scene,
} from '@home-renderer/scene-core'
import { describe, expect, it } from 'vitest'
import {
  checkMerge, choiceMap, chooseAll, defaultChoices, fillChoices, makeChoice, planMerge, reconcileChoices,
  type MergePlan, type MergeSide,
} from '../src/core.ts'
import { VERSIONS } from './merge-support/edits.ts'
import { checkResult } from './merge-support/properties.ts'
import { baseScene, gridHouse } from './merge-support/scenes.ts'

/** 칸 두 개짜리 집. 가운데 벽 v1-0에 문 v1-0-o, 방 room0-0·room0-1, 가구 p0-0-0·p0-1-0 */
const B = gridHouse(2, 1, 1)
const edit = (s: Scene, ...steps: ((s: Scene) => Change[])[]) => steps.reduce((acc, step) => applyChanges(acc, step(acc)), s)
const rename = (name: string) => (s: Scene) => updateEntity(s, 'rooms', 'room0-0', { name })

/** 지정으로 결과를 만든다. 고르지 않은 충돌이 남으면 시험이 실패한다. */
function resolved(plan: MergePlan, choices: Record<string, MergeSide> = {}) {
  const r = plan.resolve(choices)
  if (r.status !== 'ok') throw new Error(`고르지 않은 충돌: ${r.unresolved.join(', ')}`)
  return r
}
const all = (plan: MergePlan, side: MergeSide) => choiceMap(chooseAll(plan, side))

describe('필드 규칙', () => {
  it('한쪽만 바꾼 필드는 바꾼 쪽, 같은 값이면 충돌 아님, 다른 값이면 충돌', () => {
    const O = edit(B, rename('거실'), (s) => updateEntity(s, 'rooms', 'room0-1', { name: '같음' }))
    const T = edit(B, (s) => updateEntity(s, 'rooms', 'room0-1', { name: '같음' }), (s) => updateEntity(s, 'rooms', 'room0-1', { floorColor: '#ffffff' }))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts).toEqual([])
    const r = resolved(plan).scene
    expect(r.rooms['room0-0']!.name).toBe('거실')
    expect(r.rooms['room0-1']).toMatchObject({ name: '같음', floorColor: '#ffffff' })

    const conflict = planMerge(B, edit(B, rename('거실')), edit(B, rename('안방')))
    expect(conflict.conflicts.map((c) => c.type)).toEqual(['field'])
    expect(resolved(conflict, all(conflict, 'ours')).scene.rooms['room0-0']!.name).toBe('거실')
    expect(resolved(conflict, all(conflict, 'theirs')).scene.rooms['room0-0']!.name).toBe('안방')
  })

  it('필드 충돌에는 기본 선택이 없고, 고르지 않으면 결과를 만들지 않는다(사용자 결정 D)', () => {
    const plan = planMerge(B, edit(B, rename('거실')), edit(B, rename('안방')))
    const [c] = plan.conflicts
    expect(c!.defaultSide).toBeUndefined()
    expect(plan.resolve()).toEqual({ status: 'unresolved', unresolved: [c!.key] })
    expect(plan.resolve({ 'field:rooms:없음:name': 'ours' })).toMatchObject({ status: 'unresolved' })
    expect(defaultChoices(plan)).toEqual([])
  })

  /** AI가 단 문(모든 필드에 AI 출처). 사용자가 고치지 않은 필드는 AI가 다시 고칠 수 있다. */
  const aiBase = edit(B, (s) => addEntity(s, 'openings', {
    id: 'ai-door', position: { wallId: 'h0-0', x: 2000, y: 0 }, kind: 'door', width: 800, height: 2000, sillHeight: 0,
  }, { source: 'ai', confidence: 0.4 }))
  const ai = (width: number, confidence = 0.6) => (s: Scene) => updateEntity(s, 'openings', 'ai-door', { width }, { source: 'ai', confidence })
  const user = (width: number) => (s: Scene) => updateEntity(s, 'openings', 'ai-door', { width })

  it('값이 같고 출처만 다르면 충돌이 아니고 사용자 출처를 남긴다', () => {
    for (const [o, t] of [[ai(900), user(900)], [user(900), ai(900)]] as const) {
      const plan = planMerge(aiBase, edit(aiBase, o), edit(aiBase, t))
      expect(plan.conflicts).toEqual([])
      const door = resolved(plan).scene.openings['ai-door']!
      expect(door.width).toBe(900)
      expect(door.provenance?.width, '사용자 값이 남아야 한다').toBeUndefined()
      expect(plan.notes[0]?.code).toBe('PROVENANCE_KEPT')
    }
  })

  it('사용자가 AI 값을 확인한 것과 AI가 다시 고친 값은 충돌이다', () => {
    const plan = planMerge(aiBase, edit(aiBase, user(800)), edit(aiBase, ai(1000)))
    expect(plan.conflicts.map((c) => c.type)).toEqual(['field'])
  })

  it('가구 배치의 item과 size는 한 묶음이다', () => {
    const O = edit(B, (s) => updateEntity(s, 'placements', 'p0-0-0', { name: '바뀜' }))
    const T = edit(B, (s) => placeFurniture(s, VERSIONS[0]!, { id: 'x', levelId: 'L', position: { x: 1000, y: 1000, elevation: 0 }, rotation: 0 }))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts).toEqual([])
    expect(checkResult('결과', resolved(plan))).toEqual([])
  })
})

describe('삭제', () => {
  it('한쪽은 지우고 한쪽은 고치면 충돌, 기본은 살리기', () => {
    const O = edit(B, (s) => removeEntity(s, 'rooms', 'room0-0'))
    const T = edit(B, rename('거실'))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts).toHaveLength(1)
    expect(plan.conflicts[0]).toMatchObject({ type: 'delete', deletedBy: 'ours', defaultSide: 'theirs' })
    expect(resolved(plan).scene.rooms['room0-0']!.name).toBe('거실')
    expect(resolved(plan, all(plan, 'ours')).scene.rooms['room0-0']).toBeUndefined()
    expect(choiceMap(defaultChoices(plan))).toEqual({ 'delete:rooms:room0-0': 'theirs' })
  })

  it('고치지 않은 것을 지우면 그냥 지운다', () => {
    const O = edit(B, (s) => removeEntity(s, 'walls', 'v1-0'))
    const plan = planMerge(B, O, edit(B, rename('거실')))
    expect(plan.conflicts).toEqual([])
    const r = resolved(plan).scene
    expect(r.walls['v1-0']).toBeUndefined()
    expect(r.openings['v1-0-o']).toBeUndefined()
  })

  it('벽을 지운 쪽과 그 벽에 문을 단 쪽: 하나의 선택이고 벽과 문이 함께 간다', () => {
    const O = edit(B, (s) => removeEntity(s, 'walls', 'v1-0'))
    const T = edit(B, (s) => addEntity(s, 'openings', {
      id: 'new-door', position: { wallId: 'v1-0', x: 4000, y: 800 }, kind: 'door', width: 700, height: 2000, sillHeight: 0,
    }))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts).toHaveLength(1)
    expect(plan.conflicts[0]!.items.map((i) => i.id).sort()).toEqual(['new-door', 'v1-0', 'v1-0-o'])
    const kept = resolved(plan).scene
    expect(kept.walls['v1-0'] && kept.openings['new-door'] && kept.openings['v1-0-o'], '살리면 원래 문도 돌아온다').toBeTruthy()
    const removed = resolved(plan, all(plan, 'ours'))
    expect(removed.scene.walls['v1-0'] ?? removed.scene.openings['new-door']).toBeUndefined()
    expect(removed.dropped).toEqual([])
  })

  it('벽을 옮긴 쪽과 지운 쪽: 살리면 그 벽의 문도 살아난다', () => {
    const O = edit(B, (s) => removeEntity(s, 'walls', 'v1-0'))
    const T = edit(B, (s) => moveLine(s, 'walls', 'v1-0', { x: 300, y: 0 }))
    const r = resolved(planMerge(B, O, T)).scene
    expect(r.walls['v1-0'] && r.openings['v1-0-o']).toBeTruthy()
  })

  it('층을 지운 쪽과 그 층의 벽을 고친 쪽은 충돌 하나다', () => {
    const O = edit(B, (s) => removeEntity(s, 'levels', 'L'))
    const T = edit(B, (s) => updateEntity(s, 'walls', 'v1-0', { thickness: 200 }), rename('거실'))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts.map((c) => c.key)).toEqual(['delete:levels:L'])
    const removed = resolved(plan, all(plan, 'ours'))
    expect(checkResult('지우기', removed)).toEqual([])
    expect(Object.keys(removed.scene.walls)).toEqual([])
  })

  it('지우는 쪽이 문을 다른 벽으로 옮겼고 다른 쪽은 그 문을 같은 벽에서 옮겼다: 어느 쪽을 골라도 문이 사라지지 않는다', () => {
    const O = edit(B,
      (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'h0-0', x: 2000, y: 0 } }),
      (s) => removeEntity(s, 'walls', 'v1-0'))
    const T = edit(B, (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'v1-0', x: 4000, y: 1500 } }))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts.map((c) => c.type)).toEqual(['delete'])
    for (const side of ['ours', 'theirs'] as const) {
      const result = resolved(plan, all(plan, side))
      expect(result.dropped, side).toEqual([])
      expect(result.scene.openings['v1-0-o'], side).toBeTruthy()
    }
  })

  it('지운 벽으로 다른 벽의 창을 옮긴 쪽: 충돌이고, 지우기를 고르면 창이 원래 벽으로 돌아간다', () => {
    const base = baseScene()
    const top = base.walls['wall-top']!
    const O = edit(base, (s) => removeEntity(s, 'walls', 'wall-top'))
    const T = edit(base, (s) => updateEntity(s, 'openings', 'window-living', {
      position: { wallId: 'wall-top', x: Math.round((top.start.x + top.end.x) / 2), y: top.start.y },
    }))
    const plan = planMerge(base, O, T)
    expect(plan.conflicts.map((c) => c.key)).toEqual(['delete:walls:wall-top'])
    expect(plan.conflicts[0]!.items.some((i) => i.id === 'window-living'), '창이 충돌 항목에 보인다').toBe(true)
    expect(resolved(plan).scene.openings['window-living']!.position.wallId).toBe('wall-top')
    const del = resolved(plan, all(plan, 'ours'))
    expect(del.dropped).toEqual([])
    expect(del.scene.walls['wall-top']).toBeUndefined()
    expect(del.scene.openings['window-living']!.position.wallId).toBe('wall-left')
  })

  it('가구를 지운 층으로 옮긴 쪽과 그 층을 지운 쪽도 충돌이다', () => {
    const base = baseScene()
    const O = edit(base, (s) => removeEntity(s, 'levels', 'level-2'))
    const T = edit(base, (s) => updateEntity(s, 'placements', 'base-p0', { levelId: 'level-2' }))
    const plan = planMerge(base, O, T)
    expect(plan.conflicts.map((c) => c.type)).toEqual(['delete'])
    expect(resolved(plan, all(plan, 'ours')).scene.placements['base-p0']!.levelId).toBe('level-1')
    expect(resolved(plan).scene.placements['base-p0']!.levelId).toBe('level-2')
  })

  it('사진을 지운 방으로 옮기고 원래 방은 지운 쪽: 지우기를 고르면 사진이 함께 지워짐을 미리 알린다', () => {
    const base = baseScene()
    const O = edit(base, (s) => removeEntity(s, 'rooms', 'room-entrance'))
    const T = edit(base,
      (s) => updateEntity(s, 'photos', 'photo-1', { roomId: 'room-entrance' }),
      (s) => removeEntity(s, 'rooms', 'room-living'))
    const plan = planMerge(base, O, T)
    const c = plan.conflicts.find((x) => x.key === 'delete:rooms:room-entrance')!
    expect(c.items.some((i) => i.id === 'photo-1' && i.fields === null), '사진 전체가 항목에 있다').toBe(true)
    const del = resolved(plan, { [c.key]: 'ours' })
    expect(del.dropped).toEqual([])
    expect(del.removedWithParent).toEqual([{ kind: 'photos', id: 'photo-1' }])
    expect(resolved(plan).scene.photos['photo-1']!.roomId).toBe('room-entrance')
  })

  it('한쪽이 정리한 가구 사본을 다른 쪽이 쓰면 남긴다', () => {
    const version = B.placements['p0-0-0']!.item
    expect(version.type).toBe('furniture')
    const O = edit(B,
      (s) => removeEntity(s, 'placements', 'p0-0-0'), (s) => removeEntity(s, 'placements', 'p0-1-0'),
      (s) => pruneFurnitureVersions(s))
    const T = edit(B, (s) => placeFurniture(s, (version as { variantVersionId: string }).variantVersionId, {
      id: 'again', levelId: 'L', position: { x: 2000, y: 2000, elevation: 0 }, rotation: 0,
    }))
    expect(checkResult('결과', resolved(planMerge(B, O, T)))).toEqual([])
    // 아무도 쓰지 않으면 정리한 쪽을 따른다.
    expect(Object.keys(resolved(planMerge(B, O, edit(B, rename('거실')))).scene.furnitureVersions)).toEqual([])
  })
})

describe('기하 묶음', () => {
  const corner = { x: 4000, y: 0 }
  it('양쪽이 같은 모서리를 다르게 옮기면 선택 하나이고 어느 쪽이든 새 OPEN_END가 없다', () => {
    const O = edit(B, (s) => moveCorner(s, 'L', corner, { x: 4200, y: 100 }))
    const T = edit(B, (s) => moveCorner(s, 'L', corner, { x: 3800, y: -100 }))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts.map((c) => [c.type, c.reason, c.defaultSide])).toEqual([['geometry', 'both', undefined]])
    expect(plan.conflicts[0]!.items.map((i) => `${i.id}.${i.fields![0]}`).sort()).toEqual(['h0-0.end', 'h0-1.start', 'v1-0.start'])
    for (const side of ['ours', 'theirs'] as const) {
      expect(checkMerge(O, T, resolved(plan, all(plan, side)).scene).structural, side).toEqual([])
    }
    // 묶지 않으면 끝을 따로 골라 모서리가 끊어질 수 있다.
    const loose = planMerge(B, O, T, { geometry: false })
    expect(loose.conflicts.length).toBeGreaterThan(1)
    const mixed = Object.fromEntries(loose.conflicts.map((c, i) => [c.key, i % 2 ? 'ours' : 'theirs'] as const))
    expect(checkMerge(O, T, resolved(loose, mixed).scene).structural.some((i) => i.code === 'OPEN_END')).toBe(true)
  })

  it('서로 떨어진 모서리를 각자 옮기면 충돌이 아니다', () => {
    const O = edit(B, (s) => moveCorner(s, 'L', { x: 0, y: 0 }, { x: -100, y: -100 }))
    const T = edit(B, (s) => moveCorner(s, 'L', { x: 8000, y: 4000 }, { x: 8100, y: 4100 }))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts).toEqual([])
    const r = resolved(plan).scene
    expect(r.walls['h0-0']!.start).toEqual({ x: -100, y: -100 })
    expect(r.walls['h1-1']!.end).toEqual({ x: 8100, y: 4100 })
  })

  /** 벽 stub의 끝이 가운데 벽 v1-0의 중간(4000, 1000)에 닿아 있는 집 */
  const withStub = edit(B, (s) => addEntity(s, 'walls', {
    id: 'stub', levelId: 'L', start: { x: 2000, y: 1000 }, end: { x: 4000, y: 1000 }, thickness: 100,
  }))

  it('이어진 묶음에서 서로 다른 끝을 옮겨도 구조 문제가 없으면 묻지 않고 합친다(사용자 결정 B)', () => {
    // 받는 쪽은 stub의 끝을 v1-0을 따라 미끄러뜨리고, 보내는 쪽은 v1-0의 아래 모서리를 아래로 늘인다.
    const O = edit(withStub, (s) => moveCorner(s, 'L', { x: 4000, y: 1000 }, { x: 4000, y: 1500 }))
    const T = edit(withStub, (s) => moveCorner(s, 'L', { x: 4000, y: 4000 }, { x: 4000, y: 4200 }))
    const plan = planMerge(withStub, O, T)
    expect(plan.conflicts).toEqual([])
    const merged = plan.notes.find((n) => n.code === 'GEOMETRY_MERGED')
    expect(merged && merged.code === 'GEOMETRY_MERGED' && merged.items.map((i) => `${i.id}.${i.field}:${i.side}`).sort())
      .toEqual(['h1-0.end:theirs', 'h1-1.start:theirs', 'stub.end:ours', 'v1-0.end:theirs'])
    const r = resolved(plan).scene
    expect(r.walls['stub']!.end).toEqual({ x: 4000, y: 1500 })
    expect(r.walls['v1-0']!.end).toEqual({ x: 4000, y: 4200 })
    expect(checkMerge(O, T, r).structural).toEqual([])
  })

  it('필드별로 합치면 구조 문제가 새로 생기는 묶음은 전체를 묻는다(사용자 결정 B)', () => {
    // 떨어져 있는 짧은 벽의 두 끝을 양쪽이 하나씩 같은 점으로 옮겼다. 각자 다른 노드라 필드별로는 합쳐지지만 길이 0이 된다.
    const short = edit(B, (s) => addEntity(s, 'walls', {
      id: 'stub', levelId: 'L', start: { x: 2000, y: 1000 }, end: { x: 3000, y: 1000 }, thickness: 100,
    }))
    const O = edit(short, (s) => moveCorner(s, 'L', { x: 2000, y: 1000 }, { x: 2500, y: 1000 }))
    const T = edit(short, (s) => moveCorner(s, 'L', { x: 3000, y: 1000 }, { x: 2500, y: 1000 }))
    const plan = planMerge(short, O, T)
    const geometry = plan.conflicts.find((c) => c.type === 'geometry')!
    expect([geometry.reason, geometry.defaultSide]).toEqual(['structure', undefined])
    expect(geometry.issues!.map((i) => i.code)).toContain('ZERO_LENGTH')
    expect(geometry.items.map((i) => `${i.id}.${i.fields![0]}`).sort()).toEqual(['stub.end', 'stub.start'])
    for (const side of ['ours', 'theirs'] as const) {
      const r = resolved(plan, all(plan, side)).scene
      expect(sameEntity(r.walls, (side === 'ours' ? O : T).walls), side).toBe(true)
    }
  })

  it('묶음의 문·창이 벽 밖으로 나가게 되면 묶음 전체를 묻는다(결정 B, main thread 해석)', () => {
    // 받는 쪽은 가운데 벽의 문을 위로 옮기고, 보내는 쪽은 그 벽의 위 끝을 아래로 당겼다. 필드별로 합치면 문이 벽 밖이다.
    const O = edit(B, (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'v1-0', x: 4000, y: 600 } }))
    const T = edit(B, (s) => moveCorner(s, 'L', { x: 4000, y: 0 }, { x: 4000, y: 1500 }))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts.map((c) => [c.type, c.reason, c.issues?.map((i) => i.code)]))
      .toEqual([['geometry', 'structure', ['OPENING_OUTSIDE_WALL']]])
    expect(plan.notes).toEqual([])
    for (const side of ['ours', 'theirs'] as const) {
      const r = resolved(plan, all(plan, side)).scene
      const from = side === 'ours' ? O : T
      expect([r.openings['v1-0-o'], r.walls['v1-0']]).toEqual([from.openings['v1-0-o'], from.walls['v1-0']])
      expect(validateScene(r).filter((i) => i.code === 'OPENING_OUTSIDE_WALL')).toEqual([])
    }
  })

  it('같은 벽의 두 문을 양쪽이 하나씩 옮겨 겹치게 되면 묶음 전체를 묻는다(결정 B, main thread 해석)', () => {
    const two = edit(B,
      (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'v1-0', x: 4000, y: 1000 } }),
      (s) => addEntity(s, 'openings', {
        id: 'd2', kind: 'door', position: { wallId: 'v1-0', x: 4000, y: 3200 }, width: 800, height: 2000, sillHeight: 0,
      }))
    const O = edit(two, (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'v1-0', x: 4000, y: 2400 } }))
    const T = edit(two, (s) => updateEntity(s, 'openings', 'd2', { position: { wallId: 'v1-0', x: 4000, y: 2100 } }))
    for (const scene of [two, O, T]) expect(validateScene(scene).filter((i) => i.code === 'OPENINGS_OVERLAP')).toEqual([])
    const plan = planMerge(two, O, T)
    expect(plan.conflicts.map((c) => [c.type, c.reason, c.issues?.map((i) => i.code)]))
      .toEqual([['geometry', 'structure', ['OPENINGS_OVERLAP']]])
    for (const side of ['ours', 'theirs'] as const) {
      expect(validateScene(resolved(plan, all(plan, side)).scene).filter((i) => i.code === 'OPENINGS_OVERLAP'), side).toEqual([])
    }
  })

  it('한 선의 두 끝을 양쪽이 같은 점으로 옮기면 길이 0이 되지 않게 묻는다', () => {
    const O = edit(B, (s) => moveCorner(s, 'L', { x: 0, y: 0 }, { x: 0, y: 2000 }))
    const T = edit(B, (s) => moveCorner(s, 'L', { x: 0, y: 4000 }, { x: 0, y: 2000 }))
    const plan = planMerge(B, O, T)
    expect(plan.conflicts.some((c) => c.type === 'geometry')).toBe(true)
    for (const side of ['ours', 'theirs'] as const) expect(checkResult(side, resolved(plan, all(plan, side)))).toEqual([])
  })
})

describe('충돌 지정', () => {
  const O = edit(B, rename('거실'), (s) => removeEntity(s, 'rooms', 'room0-1'))
  const T = edit(B, rename('안방'), (s) => updateEntity(s, 'rooms', 'room0-1', { name: '서재' }))

  it('모두 한쪽, 남은 것만 채우기, 기본 선택으로 지정을 만든다', () => {
    const plan = planMerge(B, O, T)
    expect(plan.conflicts.map((c) => c.key)).toEqual(['delete:rooms:room0-1', 'field:rooms:room0-0:name'])
    expect(choiceMap(chooseAll(plan, 'theirs'))).toEqual({ 'delete:rooms:room0-1': 'theirs', 'field:rooms:room0-0:name': 'theirs' })
    const filled = fillChoices(plan, [makeChoice(plan.conflicts[1]!, 'theirs')], 'ours')
    expect(choiceMap(filled)).toEqual({ 'delete:rooms:room0-1': 'theirs', 'field:rooms:room0-0:name': 'theirs' })
    expect(choiceMap(fillChoices(plan, [], 'ours', false))).toEqual({ 'delete:rooms:room0-1': 'ours', 'field:rooms:room0-0:name': 'ours' })
    expect(reconcileChoices(plan, chooseAll(plan, 'ours'))).toMatchObject({ ok: true, stale: [], missing: [] })
  })

  it('그사이 값이 바뀐 충돌은 다시 묻고, 새로 생긴 충돌은 빠진 것으로, 사라진 충돌의 지정은 버린다(기준 4)', () => {
    const plan = planMerge(B, O, T)
    const choices = chooseAll(plan, 'ours')
    // 받는 쪽 작업본에서 그사이 같은 방 이름을 다시 바꾸고, 다른 방 색을 양쪽과 다르게 바꿨다.
    const later = edit(O, rename('큰 거실'), (s) => updateEntity(s, 'rooms', 'room0-0', { floorColor: '#000000' }))
    const T2 = edit(T, (s) => updateEntity(s, 'rooms', 'room0-0', { floorColor: '#ffffff' }))
    const again = planMerge(B, later, T2)
    const check = reconcileChoices(again, choices)
    expect(check.ok).toBe(false)
    expect(check.stale.map((c) => c.key)).toEqual(['field:rooms:room0-0:name'])
    expect(check.missing.map((c) => c.key)).toEqual(['field:rooms:room0-0:floorColor'])
    expect(check.choices).toEqual({ 'delete:rooms:room0-1': 'ours' })
    // 그사이 충돌이 풀리면(받는 쪽이 보내는 쪽 값으로 맞춤) 지정은 버리고 남은 것만 쓴다.
    const settled = planMerge(B, edit(O, rename('안방')), T)
    expect(reconcileChoices(settled, choices)).toMatchObject({ ok: true, choices: { 'delete:rooms:room0-1': 'ours' } })
  })
})

describe('결과를 묶음 하나로 확정과 병합 검사', () => {
  it('지울 벽에서 옮겨 간 문은 벽과 함께 지워지지 않는다(patch가 remove보다 먼저)', () => {
    const R = edit(B,
      (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'h0-0', x: 2000, y: 0 } }),
      (s) => removeEntity(s, 'walls', 'v1-0'))
    const outcome = checkBatch(B, changesBetween(B, R))
    expect(outcome.ok && sameEntity(outcome.scene, R)).toBe(true)
  })

  it('두 부모에 있던 문제는 새 문제가 아니고, 새 문제는 구조 문제와 확인할 것으로 나뉜다(기준 6)', () => {
    const O = edit(B, (s) => removeEntity(s, 'walls', 'h0-0'))
    expect(validateScene(O).some((i) => i.code === 'OPEN_END')).toBe(true)
    expect(checkMerge(O, B, O)).toEqual({ structural: [], review: [] })
    // 받는 쪽은 가구를 옮기고 보내는 쪽은 그 자리에 새 가구를 놓았다. 결과에만 가구 충돌이 생긴다.
    const spot = { x: 1500, y: 2500, elevation: 0 }
    const moved = edit(B, (s) => updateEntity(s, 'placements', 'p0-0-0', { position: spot }))
    const placed = edit(B, (s) => placeFurniture(s, VERSIONS[3]!, { id: 'new', levelId: 'L', position: spot, rotation: 0 }))
    const check = checkMerge(moved, placed, resolved(planMerge(B, moved, placed)).scene)
    expect(check.structural).toEqual([])
    expect(check.review.map((i) => i.code)).toContain('FURNITURE_COLLISION')
    expect(checkMerge(B, B, O).structural.map((i) => i.code)).toContain('OPEN_END')
  })
})
