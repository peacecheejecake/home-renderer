import { addEntity, applyChanges, removeEntity, updateEntity, type Change, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { makeCompareView } from '../src/state/compare.ts'
import { comparePair, mergePair, missingLevel, pairLevel, pairLevels } from '../src/state/pair.ts'
import type { MergePreviewReady } from '../src/state/server/api.ts'

const step = (scene: Scene, make: (s: Scene) => Change[]) => applyChanges(scene, make(scene))

/** 설비 이동, 설비 삭제, 방 이름 변경, 새 가구, 2층 추가 */
function rearranged(): Scene {
  let s = homeScene
  s = step(s, (x) => updateEntity(x, 'fixtures', 'fixture-shoes', { position: { x: 5600, y: 732, elevation: 0 } }))
  s = step(s, (x) => removeEntity(x, 'fixtures', 'fixture-toilet'))
  s = step(s, (x) => updateEntity(x, 'rooms', 'room-3', { name: '서재' }))
  s = step(s, (x) => addEntity(x, 'placements', {
    id: 'desk', levelId: 'level-1', name: '책상', rotation: 0, position: { x: 1400, y: 5300, elevation: 0 },
    size: { width: 1200, depth: 600, height: 740 }, item: { type: 'void' },
  }))
  s = step(s, (x) => addEntity(x, 'levels', { id: 'level-2', name: '2층', elevation: 2800, ceilingHeight: 2300 }))
  return s
}

const view = () => makeCompareView({ before: homeScene, after: rearranged(), beforeLabel: '이전 이름', afterLabel: '이후 이름' })

describe('나란히 비교(M5-9)', () => {
  it('이전 쪽에는 지운 것·옮긴 것·바꾼 것을, 이후 쪽에는 더한 것·옮긴 것·바꾼 것을 칠하고 유령은 없다', () => {
    const pair = comparePair(view())
    expect(pair.before.scene).toBe(homeScene)
    expect(pair.before.label).toBe('이전 이름')
    expect(pair.after.label).toBe('이후 이름')
    expect(pair.before.emphasis).toContainEqual({ kind: 'fixtures', id: 'fixture-toilet', tone: 'removed' })
    expect(pair.before.emphasis).toContainEqual({ kind: 'fixtures', id: 'fixture-shoes', tone: 'moved' })
    expect(pair.before.emphasis).toContainEqual({ kind: 'rooms', id: 'room-3', tone: 'changed' })
    expect(pair.before.emphasis.some((e) => e.id === 'desk')).toBe(false)
    expect(pair.after.emphasis).toContainEqual({ kind: 'placements', id: 'desk', tone: 'added' })
    expect(pair.after.emphasis).toContainEqual({ kind: 'fixtures', id: 'fixture-shoes', tone: 'moved' })
    expect(pair.after.emphasis.some((e) => e.id === 'fixture-toilet')).toBe(false)
    // 층은 칠하지 않는다(겹쳐 보기와 같다).
    expect([...pair.before.emphasis, ...pair.after.emphasis].some((e) => e.kind === 'levels')).toBe(false)
    expect(pair.before.ghosts).toEqual([])
    expect(pair.after.ghosts).toEqual([])
  })

  it('층은 두 장면을 합쳐 높이 순으로 고르고, 한쪽에 없는 층은 그쪽에 알린다', () => {
    const pair = comparePair(view())
    expect(pairLevels(pair).map((l) => l.id)).toEqual(['level-1', 'level-2'])
    expect(missingLevel(pair, 'before', 'level-2')).toBe('이전 시점에는 ‘2층’이(가) 없습니다.')
    expect(missingLevel(pair, 'after', 'level-2')).toBeNull()
    expect(missingLevel(pair, 'before', 'level-1')).toBeNull()
    // 거꾸로 보면 이후 쪽에 없다.
    const back = comparePair(makeCompareView({ before: rearranged(), after: homeScene, beforeLabel: 'a', afterLabel: 'b' }))
    expect(missingLevel(back, 'after', 'level-2')).toBe('이후 시점에는 ‘2층’이(가) 없습니다.')
    expect(pairLevels(back).map((l) => l.id)).toEqual(['level-1', 'level-2'])
    // 고른 층이 어느 쪽에도 없으면 넘겨받은 층이다.
    expect(pairLevel(back, 'level-2', 'level-1')).toBe('level-2')
    expect(pairLevel(back, 'gone', 'level-1')).toBe('level-1')
    expect(pairLevel(back, null, 'level-1')).toBe('level-1')
  })

  it('병합: 받는 쪽 작업본과 결과를 놓고, 결과가 없으면 받는 쪽을 양쪽에 칠하지 않고 둔다', () => {
    const result = rearranged()
    const preview = { scenes: { ours: homeScene, theirs: result, result } } as unknown as MergePreviewReady
    const pair = mergePair(preview, 'main', null)
    expect(pair.before.scene).toBe(homeScene)
    expect(pair.after.scene).toBe(result)
    expect(pair.before.label).toBe('main · 지금 작업본')
    expect(pair.after.label).toBe('병합 결과')
    expect(pair.after.emphasis).toContainEqual({ kind: 'placements', id: 'desk', tone: 'added' })
    expect(pair.before.emphasis).toContainEqual({ kind: 'fixtures', id: 'fixture-toilet', tone: 'removed' })

    const waiting = mergePair({ scenes: { ours: homeScene, theirs: result, result: null } } as unknown as MergePreviewReady, 'main', null)
    expect(waiting.after.scene).toBe(homeScene)
    expect(waiting.after.label).toContain('충돌을 모두 고르면 결과')
    expect(waiting.before.emphasis).toEqual([])
    expect(waiting.after.emphasis).toEqual([])
  })

  it('병합의 자리 보기: 고른 대상만 양쪽에 칠하고 한쪽에 없으면 그쪽에 유령으로 둔다', () => {
    const result = rearranged()
    const preview = { scenes: { ours: homeScene, theirs: result, result } } as unknown as MergePreviewReady
    const pair = mergePair(preview, 'main', [{ kind: 'fixtures', id: 'fixture-toilet' }, { kind: 'rooms', id: 'room-3' }])
    expect(pair.before.emphasis).toEqual([
      { kind: 'fixtures', id: 'fixture-toilet', tone: 'changed' }, { kind: 'rooms', id: 'room-3', tone: 'changed' },
    ])
    expect(pair.after.emphasis).toEqual([{ kind: 'rooms', id: 'room-3', tone: 'changed' }])
    expect(pair.after.ghosts.map((g) => g.entity.id)).toEqual(['fixture-toilet'])
    expect(pair.before.ghosts).toEqual([])
  })
})
