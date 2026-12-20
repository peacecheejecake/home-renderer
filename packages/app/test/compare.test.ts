import {
  addEntity, applyChanges, createId, emptyScene, findEntity, removeEntity, updateEntity, type Change, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { blankScene } from '../src/state/homes.ts'
import { compareMarks, levelOfEntity, makeCompareView, sameOrigin, sceneOfEntry, sharedIdRatio } from '../src/state/compare.ts'

const step = (scene: Scene, make: (s: Scene) => Change[]) => applyChanges(scene, make(scene))

/** 배치안 하나: 설비 이동, 설비 삭제, 방 이름 변경, 새 가구, 출처만 바뀐 설비 */
function rearranged(): Scene {
  let s = homeScene
  s = step(s, (x) => updateEntity(x, 'fixtures', 'fixture-shoes', { position: { x: 5600, y: 732, elevation: 0 } }))
  s = step(s, (x) => removeEntity(x, 'fixtures', 'fixture-toilet'))
  s = step(s, (x) => updateEntity(x, 'rooms', 'room-3', { name: '서재' }))
  s = step(s, (x) => addEntity(x, 'placements', {
    id: 'desk', levelId: 'level-1', name: '책상', rotation: 0, position: { x: 1400, y: 5300, elevation: 0 },
    size: { width: 1200, depth: 600, height: 740 }, item: { type: 'void' },
  }))
  // 같은 값으로 고치면 출처 기록만 지워진다(사용자 값이 된다).
  const counter = findEntity(s, 'fixtures', 'fixture-counter')!
  s = step(s, (x) => updateEntity(x, 'fixtures', counter.id, { size: counter.size }))
  return s
}

describe('비교 강조와 유령(M5-7)', () => {
  it('추가·이동·변경은 이후 장면의 강조, 삭제와 이동은 옛 장면의 유령이다', () => {
    const after = rearranged()
    const { emphasis, ghosts } = compareMarks(homeScene, after)
    expect(emphasis).toContainEqual({ kind: 'placements', id: 'desk', tone: 'added' })
    expect(emphasis).toContainEqual({ kind: 'fixtures', id: 'fixture-shoes', tone: 'moved' })
    expect(emphasis).toContainEqual({ kind: 'rooms', id: 'room-3', tone: 'changed' })
    expect(emphasis.some((e) => e.id === 'fixture-toilet')).toBe(false)
    const removed = ghosts.find((g) => g.entity.id === 'fixture-toilet')!
    expect(removed.tone).toBe('removed')
    expect(removed.entity).toEqual(homeScene.fixtures['fixture-toilet'])
    // 이동한 것의 유령은 옮기기 전 자리다.
    const moved = ghosts.find((g) => g.entity.id === 'fixture-shoes')!
    expect(moved.tone).toBe('moved')
    expect(moved.entity).toEqual(homeScene.fixtures['fixture-shoes'])
  })

  it('출처만 바뀐 것, 층, 사진, 가구 사본은 칠하지 않는다. 목록 항목에는 남는다', () => {
    let after = rearranged()
    after = step(after, (x) => updateEntity(x, 'levels', 'level-1', { name: '위층' }))
    const view = makeCompareView({ before: homeScene, after, beforeLabel: 'a', afterLabel: 'b' })
    const ids = [...view.emphasis.map((e) => e.id), ...view.ghosts.map((g) => g.entity.id)]
    expect(ids).not.toContain('fixture-counter')
    expect(ids).not.toContain('level-1')
    expect(view.entries.some((e) => e.id === 'fixture-counter' && e.fields.length === 0 && e.provenanceOnly.length > 0)).toBe(true)
    expect(view.entries.some((e) => e.kind === 'levels' && e.id === 'level-1')).toBe(true)
  })

  it('사진과 가구 사본의 추가·삭제는 칠하지 않고 목록에만 둔다(배치에 옮기지 않는다)', () => {
    const version = {
      id: 'v-chair', furnitureId: 'f', name: '의자', size: { width: 500, depth: 500, height: 800 }, options: [], parts: [],
    }
    let after = applyChanges(homeScene, [{ type: 'put', kind: 'furnitureVersions', entity: version } as unknown as Change])
    after = step(after, (x) => addEntity(x, 'photos', { id: 'photo-1', roomId: 'room-3', imageId: 'image-1', width: 30, height: 30 }))
    const view = makeCompareView({ before: homeScene, after, beforeLabel: 'a', afterLabel: 'b' })
    expect(view.entries.map((e) => `${e.kind}:${e.type}`).sort()).toEqual(['furnitureVersions:added', 'photos:added'])
    expect(view.emphasis).toEqual([])
    expect(view.ghosts).toEqual([])
    // 지운 쪽도 유령을 그리지 않는다.
    const back = makeCompareView({ before: after, after: homeScene, beforeLabel: 'a', afterLabel: 'b' })
    expect(back.entries).toHaveLength(2)
    expect(back.ghosts).toEqual([])
  })

  it('같은 장면이면 아무것도 없다', () => {
    const view = makeCompareView({ before: homeScene, after: homeScene, beforeLabel: 'a', afterLabel: 'b' })
    expect(view.entries).toEqual([])
    expect(view.emphasis).toEqual([])
    expect(view.ghosts).toEqual([])
  })

  it('목록에서 고른 항목은 지운 것이면 옛 장면, 아니면 새 장면에서 찾는다', () => {
    const after = rearranged()
    const view = { before: homeScene, after }
    expect(sceneOfEntry(view, { type: 'removed' })).toBe(homeScene)
    expect(sceneOfEntry(view, { type: 'moved' })).toBe(after)
  })

  it('요소의 층을 찾는다: 문·창은 벽의 층, 없는 요소는 null', () => {
    expect(levelOfEntity(homeScene, { kind: 'rooms', id: 'room-3' })).toBe('level-1')
    expect(levelOfEntity(homeScene, { kind: 'openings', id: 'door-hall' })).toBe('level-1')
    expect(levelOfEntity(homeScene, { kind: 'levels', id: 'level-1' })).toBe('level-1')
    expect(levelOfEntity(homeScene, { kind: 'rooms', id: 'none' })).toBeNull()
  })
})

describe('같은 집에서 나온 사본인지(M5-7 기준 2)', () => {
  it('사본은 요소 id가 같아 많이 고쳐도 사본으로 본다', () => {
    expect(sharedIdRatio(homeScene, homeScene)).toBe(1)
    expect(sameOrigin(homeScene, rearranged())).toBe(true)
    // 방을 모두 지우고 다시 그린 사본도 층과 벽이 남아 있으면 사본이다.
    let heavy = homeScene
    for (const id of Object.keys(homeScene.rooms)) heavy = step(heavy, (x) => removeEntity(x, 'rooms', id))
    expect(sameOrigin(homeScene, heavy)).toBe(true)
  })

  it('작은 집의 사본에 요소를 많이 더해도 사본이다(작은 쪽 기준)', () => {
    const small = blankScene()
    let grown = small
    const levelId = Object.keys(small.levels)[0]!
    for (let i = 0; i < 40; i++) {
      grown = step(grown, (x) => addEntity(x, 'walls', {
        id: `w-${i}`, levelId, start: { x: i * 1000, y: 0 }, end: { x: i * 1000 + 500, y: 0 }, thickness: 100, height: 2300,
      }))
    }
    // 겹치는 것은 층 하나뿐이지만 작은 쪽(층 하나)의 전부다.
    expect(sharedIdRatio(small, grown)).toBe(1)
    expect(sameOrigin(small, grown)).toBe(true)
    expect(sameOrigin(grown, small)).toBe(true)
  })

  it('따로 만든 집은 사본이 아니다(같은 가구 사본 id는 세지 않는다)', () => {
    const other = blankScene()
    expect(sharedIdRatio(homeScene, other)).toBe(0)
    expect(sameOrigin(homeScene, other)).toBe(false)
    // 같은 가구를 놓은 서로 다른 두 집: 가구 사본 id는 내용에서 나와 같지만 사본으로 보지 않는다.
    const version = {
      id: 'v-shared', furnitureId: 'f', name: '의자', size: { width: 500, depth: 500, height: 800 }, options: [], parts: [],
    }
    const withChair = (scene: Scene) => {
      const levelId = Object.keys(scene.levels)[0]!
      const put = { type: 'put', kind: 'furnitureVersions', entity: version } as unknown as Change
      const s = applyChanges(scene, [put])
      return step(s, (x) => addEntity(x, 'placements', {
        id: createId(), levelId, name: '의자', rotation: 0, position: { x: 0, y: 0, elevation: 0 },
        size: version.size, item: { type: 'furniture', variantVersionId: 'v-shared' },
      }))
    }
    const a = withChair(blankScene())
    const b = withChair(blankScene())
    expect(sameOrigin(a, b)).toBe(false)
  })

  it('빈 장면끼리는 겹침 0이다', () => {
    expect(sharedIdRatio(emptyScene(), emptyScene())).toBe(0)
  })
})
