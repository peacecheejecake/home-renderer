import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { changesBetween } from '../src/batch.ts'
import { VERSIONS } from '../src/edits.ts'
import { branches } from '../src/fuzz.ts'
import { createGraph, mergeBase } from '../src/graph.ts'
import { checkMerge, issueKey, newIssues } from '../src/issues.ts'
import { chooseAll, planMerge, type Side } from '../src/merge.ts'
import { checkProperties, checkResult, openEndsByChoice } from '../src/properties.ts'
import { makeRng } from '../src/rng.ts'
import {
  addEntity, applyChanges, checkBatch, isInHistory, moveCorner, moveLine, placeFurniture, pruneFurnitureVersions,
  removeEntity, updateEntity, validateScene, type Change, type Scene,
} from '../src/sc.ts'
import { baseScene, gridHouse } from '../src/scenes.ts'
import { same } from '../src/fields.ts'

/** 칸 두 개짜리 집. 가운데 벽 v1-0에 문 v1-0-o, 방 room0-0·room0-1, 가구 p0-0-0·p0-1-0 */
const B = gridHouse(2, 1, 1)
const edit = (s: Scene, ...steps: ((s: Scene) => Change[])[]) => steps.reduce((acc, step) => applyChanges(acc, step(acc)), s)
const rename = (name: string) => (s: Scene) => updateEntity(s, 'rooms', 'room0-0', { name })

describe('필드 규칙', () => {
  test('한쪽만 바꾼 필드는 바꾼 쪽, 같은 값이면 충돌 아님, 다른 값이면 충돌', () => {
    const O = edit(B, rename('거실'), (s) => updateEntity(s, 'rooms', 'room0-1', { name: '같음' }))
    const T = edit(B, (s) => updateEntity(s, 'rooms', 'room0-1', { name: '같음' }), (s) => updateEntity(s, 'rooms', 'room0-1', { floorColor: '#ffffff' }))
    const plan = planMerge(B, O, T)
    assert.equal(plan.conflicts.length, 0)
    const r = plan.resolve().scene
    assert.equal(r.rooms['room0-0']!.name, '거실')
    assert.equal(r.rooms['room0-1']!.name, '같음')
    assert.equal(r.rooms['room0-1']!.floorColor, '#ffffff')

    const conflict = planMerge(B, edit(B, rename('거실')), edit(B, rename('안방')))
    assert.deepEqual(conflict.conflicts.map((c) => c.type), ['field'])
    assert.equal(conflict.resolve().scene.rooms['room0-0']!.name, '거실')
    assert.equal(conflict.resolve(chooseAll(conflict, 'theirs')).scene.rooms['room0-0']!.name, '안방')
  })

  /** AI가 단 문(모든 필드에 AI 출처). 사용자가 고치지 않은 필드는 AI가 다시 고칠 수 있다. */
  const aiBase = edit(B, (s) => addEntity(s, 'openings', {
    id: 'ai-door', position: { wallId: 'h0-0', x: 2000, y: 0 }, kind: 'door', width: 800, height: 2000, sillHeight: 0,
  }, { source: 'ai', confidence: 0.4 }))
  const ai = (width: number, confidence = 0.6) => (s: Scene) => updateEntity(s, 'openings', 'ai-door', { width }, { source: 'ai', confidence })
  const user = (width: number) => (s: Scene) => updateEntity(s, 'openings', 'ai-door', { width })

  test('값이 같고 출처만 다르면 충돌이 아니고 사용자 출처를 남긴다', () => {
    for (const [o, t] of [[ai(900), user(900)], [user(900), ai(900)]] as const) {
      const plan = planMerge(aiBase, edit(aiBase, o), edit(aiBase, t))
      assert.equal(plan.conflicts.length, 0)
      const door = plan.resolve().scene.openings['ai-door']!
      assert.equal(door.width, 900)
      assert.equal(door.provenance?.width, undefined, '사용자 값이 남아야 한다')
      assert.equal(plan.notes[0]?.code, 'PROVENANCE_KEPT')
    }
  })

  test('사용자가 AI 값을 확인한 것과 AI가 다시 고친 값은 충돌이다', () => {
    const plan = planMerge(aiBase, edit(aiBase, user(800)), edit(aiBase, ai(1000)))
    assert.deepEqual(plan.conflicts.map((c) => c.type), ['field'])
  })

  test('가구 배치의 item과 size는 한 묶음이다', () => {
    const O = edit(B, (s) => updateEntity(s, 'placements', 'p0-0-0', { name: '바뀜' }))
    const T = edit(B, (s) => placeFurniture(s, VERSIONS[0]!, { id: 'x', levelId: 'L', position: { x: 1000, y: 1000, elevation: 0 }, rotation: 0 }))
    const plan = planMerge(B, O, T)
    assert.equal(plan.conflicts.length, 0)
    assert.deepEqual(checkResult('결과', plan.resolve()), [])
  })
})

describe('삭제', () => {
  test('한쪽은 지우고 한쪽은 고치면 충돌, 기본은 살리기', () => {
    const O = edit(B, (s) => removeEntity(s, 'rooms', 'room0-0'))
    const T = edit(B, rename('거실'))
    const plan = planMerge(B, O, T)
    assert.equal(plan.conflicts.length, 1)
    const [c] = plan.conflicts
    assert.equal(c!.type, 'delete')
    assert.equal(c!.deletedBy, 'ours')
    assert.equal(c!.defaultSide, 'theirs')
    assert.equal(plan.resolve().scene.rooms['room0-0']!.name, '거실')
    assert.equal(plan.resolve(chooseAll(plan, 'ours')).scene.rooms['room0-0'], undefined)
  })

  test('고치지 않은 것을 지우면 그냥 지운다', () => {
    const O = edit(B, (s) => removeEntity(s, 'walls', 'v1-0'))
    const plan = planMerge(B, O, edit(B, rename('거실')))
    assert.equal(plan.conflicts.length, 0)
    const r = plan.resolve().scene
    assert.equal(r.walls['v1-0'], undefined)
    assert.equal(r.openings['v1-0-o'], undefined)
  })

  test('벽을 지운 쪽과 그 벽에 문을 단 쪽: 하나의 선택이고 벽과 문이 함께 간다', () => {
    const O = edit(B, (s) => removeEntity(s, 'walls', 'v1-0'))
    const T = edit(B, (s) => addEntity(s, 'openings', {
      id: 'new-door', position: { wallId: 'v1-0', x: 4000, y: 800 }, kind: 'door', width: 700, height: 2000, sillHeight: 0,
    }))
    const plan = planMerge(B, O, T)
    assert.equal(plan.conflicts.length, 1)
    const [c] = plan.conflicts
    assert.deepEqual(c!.items.map((i) => i.id).sort(), ['new-door', 'v1-0', 'v1-0-o'])
    const kept = plan.resolve().scene
    assert.ok(kept.walls['v1-0'] && kept.openings['new-door'] && kept.openings['v1-0-o'], '살리면 원래 문도 돌아온다')
    const removed = plan.resolve(chooseAll(plan, 'ours'))
    assert.ok(!removed.scene.walls['v1-0'] && !removed.scene.openings['new-door'])
    assert.deepEqual(removed.dropped, [])
  })

  test('벽을 옮긴 쪽과 지운 쪽: 살리면 그 벽의 문도 살아난다', () => {
    const O = edit(B, (s) => removeEntity(s, 'walls', 'v1-0'))
    const T = edit(B, (s) => moveLine(s, 'walls', 'v1-0', { x: 300, y: 0 }))
    const r = planMerge(B, O, T).resolve().scene
    assert.ok(r.walls['v1-0'] && r.openings['v1-0-o'])
  })

  test('층을 지운 쪽과 그 층의 벽을 고친 쪽은 충돌 하나다', () => {
    const O = edit(B, (s) => removeEntity(s, 'levels', 'L'))
    const T = edit(B, (s) => updateEntity(s, 'walls', 'v1-0', { thickness: 200 }), rename('거실'))
    const plan = planMerge(B, O, T)
    assert.deepEqual(plan.conflicts.map((c) => c.key), ['delete:levels:L'])
    assert.deepEqual(checkResult('지우기', plan.resolve(chooseAll(plan, 'ours'))), [])
    assert.equal(Object.keys(plan.resolve(chooseAll(plan, 'ours')).scene.walls).length, 0)
  })

  test('지우는 쪽이 문을 다른 벽으로 옮겼고 다른 쪽은 그 문을 같은 벽에서 옮겼다: 어느 쪽을 골라도 문이 사라지지 않는다', () => {
    const O = edit(B,
      (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'h0-0', x: 2000, y: 0 } }),
      (s) => removeEntity(s, 'walls', 'v1-0'))
    const T = edit(B, (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'v1-0', x: 4000, y: 1500 } }))
    const plan = planMerge(B, O, T)
    assert.deepEqual(plan.conflicts.map((c) => c.type), ['delete'])
    for (const side of ['ours', 'theirs'] as const) {
      const result = plan.resolve(chooseAll(plan, side))
      assert.deepEqual(result.dropped, [], side)
      assert.ok(result.scene.openings['v1-0-o'], side)
    }
  })

  test('지운 벽으로 다른 벽의 창을 옮긴 쪽: 충돌이고, 지우기를 고르면 창이 원래 벽으로 돌아간다(리뷰 높음 1)', () => {
    const base = baseScene()
    const top = base.walls['wall-top']!
    const O = edit(base, (s) => removeEntity(s, 'walls', 'wall-top'))
    const T = edit(base, (s) => updateEntity(s, 'openings', 'window-living', {
      position: { wallId: 'wall-top', x: Math.round((top.start.x + top.end.x) / 2), y: top.start.y },
    }))
    const plan = planMerge(base, O, T)
    assert.deepEqual(plan.conflicts.map((c) => c.key), ['delete:walls:wall-top'])
    assert.ok(plan.conflicts[0]!.items.some((i) => i.id === 'window-living'), '창이 충돌 항목에 보인다')
    const keep = plan.resolve()
    assert.equal(keep.scene.openings['window-living']!.position.wallId, 'wall-top')
    const del = plan.resolve(chooseAll(plan, 'ours'))
    assert.deepEqual(del.dropped, [])
    assert.equal(del.scene.walls['wall-top'], undefined)
    assert.equal(del.scene.openings['window-living']!.position.wallId, 'wall-left')
  })

  test('가구를 지운 층으로 옮긴 쪽과 그 층을 지운 쪽도 충돌이다', () => {
    const base = baseScene()
    const O = edit(base, (s) => removeEntity(s, 'levels', 'level-2'))
    const T = edit(base, (s) => updateEntity(s, 'placements', 'base-p0', { levelId: 'level-2' }))
    const plan = planMerge(base, O, T)
    assert.deepEqual(plan.conflicts.map((c) => c.type), ['delete'])
    assert.equal(plan.resolve(chooseAll(plan, 'ours')).scene.placements['base-p0']!.levelId, 'level-1')
    assert.equal(plan.resolve().scene.placements['base-p0']!.levelId, 'level-2')
  })

  test('사진을 지운 방으로 옮기고 원래 방은 지운 쪽: 지우기를 고르면 사진이 함께 지워짐을 미리 알린다', () => {
    const base = baseScene()
    const O = edit(base, (s) => removeEntity(s, 'rooms', 'room-entrance'))
    const T = edit(base,
      (s) => updateEntity(s, 'photos', 'photo-1', { roomId: 'room-entrance' }),
      (s) => removeEntity(s, 'rooms', 'room-living'))
    const plan = planMerge(base, O, T)
    const c = plan.conflicts.find((x) => x.key === 'delete:rooms:room-entrance')!
    assert.ok(c.items.some((i) => i.id === 'photo-1' && i.fields === null), '사진 전체가 항목에 있다')
    const del = plan.resolve({ [c.key]: 'ours' })
    assert.deepEqual(del.dropped, [])
    assert.deepEqual(del.removedWithParent, [{ kind: 'photos', id: 'photo-1' }])
    assert.equal(plan.resolve().scene.photos['photo-1']!.roomId, 'room-entrance')
  })

  test('한쪽이 정리한 가구 사본을 다른 쪽이 쓰면 남긴다', () => {
    const version = B.placements['p0-0-0']!.item
    assert.equal(version.type, 'furniture')
    const O = edit(B,
      (s) => removeEntity(s, 'placements', 'p0-0-0'), (s) => removeEntity(s, 'placements', 'p0-1-0'),
      (s) => pruneFurnitureVersions(s))
    const T = edit(B, (s) => placeFurniture(s, (version as { variantVersionId: string }).variantVersionId, {
      id: 'again', levelId: 'L', position: { x: 2000, y: 2000, elevation: 0 }, rotation: 0,
    }))
    const plan = planMerge(B, O, T)
    assert.deepEqual(checkResult('결과', plan.resolve()), [])
    // 아무도 쓰지 않으면 정리한 쪽을 따른다.
    const unused = planMerge(B, O, edit(B, rename('거실'))).resolve().scene
    assert.deepEqual(Object.keys(unused.furnitureVersions), [])
  })
})

describe('기하 묶음', () => {
  const corner = { x: 4000, y: 0 }
  test('양쪽이 같은 모서리를 다르게 옮기면 묶음 하나이고 어느 쪽이든 새 OPEN_END가 없다', () => {
    const O = edit(B, (s) => moveCorner(s, 'L', corner, { x: 4200, y: 100 }))
    const T = edit(B, (s) => moveCorner(s, 'L', corner, { x: 3800, y: -100 }))
    const plan = planMerge(B, O, T)
    assert.deepEqual(plan.conflicts.map((c) => c.type), ['geometry'])
    for (const side of ['ours', 'theirs'] as const) {
      const r = plan.resolve(chooseAll(plan, side)).scene
      assert.deepEqual(checkMerge(O, T, r).structural, [], side)
    }
    // 묶지 않으면 끝을 따로 골라 모서리가 끊어질 수 있다.
    const loose = planMerge(B, O, T, { geometry: false })
    assert.ok(loose.conflicts.length > 1)
    const mixed = Object.fromEntries(loose.conflicts.map((c, i) => [c.key, i % 2 ? 'ours' : 'theirs'] as const))
    assert.ok(checkMerge(O, T, loose.resolve(mixed).scene).structural.some((i) => i.code === 'OPEN_END'))
  })

  test('서로 떨어진 모서리를 각자 옮기면 충돌이 아니다', () => {
    const O = edit(B, (s) => moveCorner(s, 'L', { x: 0, y: 0 }, { x: -100, y: -100 }))
    const T = edit(B, (s) => moveCorner(s, 'L', { x: 8000, y: 4000 }, { x: 8100, y: 4100 }))
    const plan = planMerge(B, O, T)
    assert.equal(plan.conflicts.length, 0)
    const r = plan.resolve().scene
    assert.deepEqual(r.walls['h0-0']!.start, { x: -100, y: -100 })
    assert.deepEqual(r.walls['h1-1']!.end, { x: 8100, y: 4100 })
  })

  test('한 선의 두 끝을 양쪽이 같은 점으로 옮기면 길이 0이 되지 않게 묻는다', () => {
    const O = edit(B, (s) => moveCorner(s, 'L', { x: 0, y: 0 }, { x: 0, y: 2000 }))
    const T = edit(B, (s) => moveCorner(s, 'L', { x: 0, y: 4000 }, { x: 0, y: 2000 }))
    const plan = planMerge(B, O, T)
    assert.ok(plan.conflicts.some((c) => c.type === 'geometry'))
    for (const side of ['ours', 'theirs'] as const) {
      assert.deepEqual(checkResult(side, plan.resolve(chooseAll(plan, side))), [])
    }
  })

  test('한쪽 장면에서 새로 닿게 된 끝도 묶는다(받는 쪽이 끝을 벽 가운데에 붙이고 보내는 쪽이 그 벽을 옮김)', () => {
    const withStub = edit(B, (s) => addEntity(s, 'walls', {
      id: 'stub', levelId: 'L', start: { x: 2000, y: 1000 }, end: { x: 3000, y: 1000 }, thickness: 100,
    }))
    const O = edit(withStub, (s) => moveCorner(s, 'L', { x: 3000, y: 1000 }, { x: 4000, y: 1000 }))
    const T = edit(withStub, (s) => moveLine(s, 'walls', 'v1-0', { x: 300, y: 0 }))
    const plan = planMerge(withStub, O, T)
    const geometry = plan.conflicts.find((c) => c.type === 'geometry')
    assert.ok(geometry, '충돌이어야 한다')
    assert.ok(geometry.items.some((i) => i.id === 'stub') && geometry.items.some((i) => i.id === 'v1-0'))
    const ours = plan.resolve(chooseAll(plan, 'ours')).scene
    assert.equal(ours.walls['stub']!.end.x, ours.walls['v1-0']!.start.x, '받는 쪽을 고르면 끝이 벽에 닿아 있다')
  })

  test('한 끝만 충돌 묶음에 든 선도 두 끝을 함께 정한다(시드 221, 368의 회귀 시험)', () => {
    for (const seed of [221, 368]) {
      const { base, ours, theirs } = branches(seed, 6, 'geometry')
      for (let i = 0; i < 20; i++) {
        assert.equal(openEndsByChoice(base, ours, theirs, makeRng(seed * 100 + i)).fresh, 0, `시드 ${seed}`)
      }
    }
  })

  test('무작위 모서리·벽 이동 100개 시드에서 새 OPEN_END가 없다', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { base, ours, theirs } = branches(seed, 6, 'geometry')
      assert.equal(openEndsByChoice(base, ours, theirs, makeRng(seed)).fresh, 0, `시드 ${seed}`)
    }
  })
})

describe('결과를 묶음 하나로 확정', () => {
  test('지울 벽에서 옮겨 간 문은 벽과 함께 지워지지 않는다(patch가 remove보다 먼저)', () => {
    const R = edit(B,
      (s) => updateEntity(s, 'openings', 'v1-0-o', { position: { wallId: 'h0-0', x: 2000, y: 0 } }),
      (s) => removeEntity(s, 'walls', 'v1-0'))
    const outcome = checkBatch(B, changesBetween(B, R))
    assert.ok(outcome.ok)
    assert.ok(same(outcome.scene, R))
  })
})

describe('문제 비교', () => {
  test('issueKey는 대상 순서를 보지 않는다', () => {
    const a = { code: 'OVERLAPPING_LINES' as const, severity: 'warning' as const, targets: [{ kind: 'walls' as const, id: 'a' }, { kind: 'walls' as const, id: 'b' }] }
    const b = { ...a, targets: [...a.targets].reverse() }
    assert.equal(issueKey(a), issueKey(b))
    assert.deepEqual(newIssues([a], [b]), [])
  })
  test('두 부모에 있던 문제는 새 문제가 아니다', () => {
    const O = edit(B, (s) => removeEntity(s, 'walls', 'h0-0'))
    assert.ok(validateScene(O).some((i) => i.code === 'OPEN_END'))
    assert.deepEqual(checkMerge(O, B, O).structural, [])
  })
})

describe('공통 조상', () => {
  test('일직선, 병합 커밋, 엇갈린 병합, 공통 조상 없음', async () => {
    const g = createGraph()
    const c0 = g.commit([], B)
    const a1 = g.commit([c0], B)
    const b1 = g.commit([c0], B)
    assert.deepEqual(await mergeBase(g, a1, b1), { candidates: [c0], chosen: c0 })
    assert.deepEqual((await mergeBase(g, a1, c0)).chosen, c0)
    const mb = g.commit([b1, a1], B)
    assert.deepEqual((await mergeBase(g, mb, a1)).chosen, a1, '병합한 쪽은 이미 이력에 있다')
    assert.ok(await isInHistory(g, a1, mb), 'history의 isInHistory가 두 번째 부모를 걷는다')
    const ma = g.commit([a1, b1], B)
    const a2 = g.commit([ma], B)
    const b2 = g.commit([mb], B)
    const crossed = await mergeBase(g, b2, a2)
    assert.deepEqual([...crossed.candidates].sort(), [a1, b1].sort())
    assert.equal(crossed.chosen, b1, '가장 최근 후보')
    const lone = g.commit([], B)
    assert.deepEqual(await mergeBase(g, lone, a2), { candidates: [], chosen: null })
  })
})

describe('무작위 성질', () => {
  test('같은 시드는 같은 장면을 만든다', () => {
    assert.ok(same(branches(7, 12).theirs, branches(7, 12).theirs))
  })
  test('부모 바꾸기에서 찾은 시드(130, 255, 2874)의 회귀 시험', () => {
    for (const seed of [130, 255, 2874]) {
      const { base, ours, theirs } = branches(seed, 12)
      assert.deepEqual(checkProperties(base, ours, theirs, makeRng(seed * 31)).failures, [], `시드 ${seed}`)
    }
  })
  test('시드 1~40에서 모든 성질이 성립한다', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { base, ours, theirs } = branches(seed, 12)
      assert.deepEqual(checkProperties(base, ours, theirs, makeRng(seed)).failures, [], `시드 ${seed}`)
    }
  })
})

