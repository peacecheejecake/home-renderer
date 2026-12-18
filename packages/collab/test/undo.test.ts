import {
  addEntity, applyChanges, boxVersion, checkBatch, moveCorner, placeFurniture, removeEntity, replaceItem, sameValue,
  SceneError, splitLine, updateEntity, type Change, type Kind, type Scene, type WireChange,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { pickEntities, touchedKeys, undoStep } from '../src/index.ts'

const L = 'level-1'
const VERSIONS = [
  boxVersion({ width: 2000, depth: 900, height: 800 }, '소파'),
  boxVersion({ width: 1400, depth: 800, height: 750 }, '식탁'),
]
const place = (scene: Scene, id: string, version = VERSIONS[0]!) =>
  placeFurniture(scene, version, { id, levelId: L, position: { x: 1000, y: 1000, elevation: 0 }, rotation: 0 })

/** 실행 취소·다시 실행처럼 조건부 변경을 허용해 검사한다. 조건이 없는 편집 명령의 변경에는 결과가 같다. */
const UNDO = { conditional: true }
const ok = (scene: Scene, changes: readonly WireChange[]) => {
  const outcome = checkBatch(scene, changes, UNDO)
  if (!outcome.ok) throw new Error(`거절됨: ${outcome.rejection.code} ${outcome.rejection.reason}`)
  return outcome
}
/** 서버가 확정하듯 적용하고, 앞뒤 장면과 실제 적용한 변경을 돌려준다. */
const confirm = (scene: Scene, changes: readonly WireChange[]) => {
  const outcome = ok(scene, changes)
  return { before: scene, after: outcome.scene, changes: outcome.changes, notes: outcome.notes }
}
const undoOf = (step: { before: Scene; after: Scene; changes: Change[] }) =>
  undoStep(step.before, step.after, touchedKeys(step.changes))

describe('사용자별 실행 취소의 변경', () => {
  it('모서리 이동을 되돌리면 벽이 제자리로 오고, 남이 그 모서리를 다시 옮겼으면 묶음째 거절한다', () => {
    const step = confirm(homeScene, moveCorner(homeScene, L, { x: 7500, y: 2030 }, { x: 7600, y: 2030 }))
    expect(ok(step.after, undoOf(step)).scene.walls).toEqual(homeScene.walls)
    const moved = applyChanges(step.after, moveCorner(step.after, L, { x: 7600, y: 2030 }, { x: 7600, y: 1900 }))
    const outcome = checkBatch(moved, undoOf(step), UNDO)
    expect(outcome).toMatchObject({ ok: false, rejection: { code: 'ENDPOINT_CHANGED' } })
  })

  it('남이 고친 필드는 건너뛰고 알리며, 내가 고친 다른 필드는 되돌린다', () => {
    const step = confirm(homeScene, updateEntity(homeScene, 'rooms', 'room-living', { name: '내 이름', wallColor: '#ffffff' }))
    const other = applyChanges(step.after, updateEntity(step.after, 'rooms', 'room-living', { name: '남의 이름' }))
    const outcome = ok(other, undoOf(step))
    expect(outcome.scene.rooms['room-living']).toMatchObject({ name: '남의 이름' })
    expect(outcome.scene.rooms['room-living']!.wallColor).toBeUndefined()
    expect(outcome.notes).toEqual([expect.objectContaining({ code: 'CHANGED', fields: ['name'] })])
  })

  it('AI 값을 내가 사용자 값으로 고친 것을 되돌리면 값과 AI 출처가 함께 돌아온다', () => {
    const ai = applyChanges(homeScene, updateEntity(homeScene, 'rooms', 'room-living', { wallColor: '#abcdef' }, { source: 'ai', confidence: 0.4 }))
    expect(ai.rooms['room-living']!.provenance?.wallColor).toMatchObject({ source: 'ai' })
    const step = confirm(ai, updateEntity(ai, 'rooms', 'room-living', { wallColor: '#ffffff' }))
    expect(step.after.rooms['room-living']!.provenance).toBeUndefined()
    expect(ok(step.after, undoOf(step)).scene.rooms['room-living']).toEqual(ai.rooms['room-living'])
  })

  it('지운 벽을 되살리면 그때 함께 지워진 문도 돌아온다. 부모가 없으면 거절한다', () => {
    const step = confirm(homeScene, removeEntity(homeScene, 'walls', 'wall-middle'))
    const back = ok(step.after, undoOf(step)).scene
    expect(back.walls['wall-middle']).toEqual(homeScene.walls['wall-middle'])
    expect(back.openings['door-bath']).toEqual(homeScene.openings['door-bath'])

    const photo = { id: 'ph', roomId: 'room-living', imageId: 'img', width: 10, height: 10 }
    const withPhoto = applyChanges(homeScene, addEntity(homeScene, 'photos', photo))
    const removePhoto = confirm(withPhoto, removeEntity(withPhoto, 'photos', 'ph'))
    const roomGone = applyChanges(removePhoto.after, removeEntity(removePhoto.after, 'rooms', 'room-living'))
    expect(checkBatch(roomGone, undoOf(removePhoto), UNDO)).toMatchObject({ ok: false, rejection: { code: 'MISSING_PARENT' } })
  })

  it('배치 삭제를 되돌리는 변경은 사본의 put을 함께 담는다(정리로 사본이 지워진 뒤에도 된다)', () => {
    const s = applyChanges(homeScene, place(homeScene, 'p'))
    const step = confirm(s, removeEntity(s, 'placements', 'p'))
    const pruned = applyChanges(step.after, [{ type: 'remove', kind: 'furnitureVersions', id: VERSIONS[0]!.id }])
    expect(pruned.furnitureVersions[VERSIONS[0]!.id]).toBeUndefined()
    const back = ok(pruned, undoOf(step)).scene
    expect(back.placements.p).toEqual(s.placements.p)
    expect(back.furnitureVersions[VERSIONS[0]!.id]).toBeDefined()
    // 사본이 남아 있으면 같은 내용이라 알리고 넘어간다.
    expect(ok(step.after, undoOf(step)).notes.map((n) => n.code)).toEqual(['SAME_VERSION'])
  })

  it('가구 교체를 되돌리면 예전 사본을 다시 싣고, 남이 쓰는 사본은 지우지 않는다', () => {
    let s = applyChanges(homeScene, place(homeScene, 'p'))
    s = applyChanges(s, place(s, 'q', VERSIONS[1]!))
    const step = confirm(s, replaceItem(s, 'p', { version: VERSIONS[1]! }))
    const pruned = applyChanges(step.after, [{ type: 'remove', kind: 'furnitureVersions', id: VERSIONS[0]!.id }])
    const back = ok(pruned, undoOf(step)).scene
    expect(back.placements.p).toEqual(s.placements.p)
    expect(back.placements.q).toEqual(s.placements.q)
    expect(back.furnitureVersions[VERSIONS[1]!.id]).toBeDefined()
  })

  it('놓기를 되돌려도 남의 배치가 쓰는 사본은 남는다', () => {
    const mine = confirm(homeScene, place(homeScene, 'p'))
    const theirs = applyChanges(mine.after, place(mine.after, 'q'))
    const back = ok(theirs, undoOf(mine)).scene
    expect(back.placements.p).toBeUndefined()
    expect(back.placements.q).toBeDefined()
    expect(back.furnitureVersions[VERSIONS[0]!.id]).toBeDefined()
    // 사본을 넣은 것은 되돌리지 않는다.
    expect(undoOf(mine).some((c) => c.kind === 'furnitureVersions')).toBe(false)
  })

  it('추가를 되돌릴 때 남이 딸린 요소를 더했으면 지우지 않고 알린다', () => {
    const wall = { id: 'nw', levelId: L, start: { x: 100, y: 1000 }, end: { x: 2000, y: 1000 }, thickness: 100 }
    const step = confirm(homeScene, addEntity(homeScene, 'walls', wall))
    const door = { id: 'od', position: { wallId: 'nw', x: 1000, y: 1000 }, kind: 'door' as const, width: 700, height: 2000, sillHeight: 0 }
    const withDoor = applyChanges(step.after, addEntity(step.after, 'openings', door))
    const outcome = ok(withDoor, undoOf(step))
    expect(outcome.scene.walls.nw).toBeDefined()
    expect(outcome.scene.openings.od).toBeDefined()
    expect(outcome.notes.map((n) => n.code)).toEqual(['HAS_NEW_CHILDREN'])
  })

  it('벽과 그 문을 함께 더한 것을 되돌리면 둘 다 지운다', () => {
    const wall = { id: 'nw', levelId: L, start: { x: 100, y: 1000 }, end: { x: 2000, y: 1000 }, thickness: 100 }
    const withWall = addEntity(homeScene, 'walls', wall)
    const door = { id: 'od', position: { wallId: 'nw', x: 1000, y: 1000 }, kind: 'door' as const, width: 700, height: 2000, sillHeight: 0 }
    const changes = [...withWall, ...addEntity(applyChanges(homeScene, withWall), 'openings', door)]
    const step = confirm(homeScene, changes)
    const back = ok(step.after, undoOf(step))
    expect(back.scene).toEqual(homeScene)
    expect(back.notes).toEqual([])
  })

  it('벽 나누기를 되돌리고 다시 실행한다', () => {
    const step = confirm(homeScene, splitLine(homeScene, 'walls', 'wall-middle', 1000, 'half'))
    const undo = confirm(step.after, undoOf(step))
    expect(undo.after.walls).toEqual(homeScene.walls)
    expect(undo.after.openings).toEqual(homeScene.openings)
    const redo = confirm(undo.after, undoOf(undo))
    expect(redo.after).toEqual(step.after)
  })

  it('pickEntities로 남긴 앞뒤 값만으로 만든 변경이 장면 전체로 만든 것과 같다', () => {
    let s = applyChanges(homeScene, place(homeScene, 'p'))
    s = applyChanges(s, [{ type: 'put', kind: 'furnitureVersions', entity: VERSIONS[1]! }])
    const steps = [
      confirm(s, replaceItem(s, 'p', { version: VERSIONS[1]! })),
      confirm(s, removeEntity(s, 'placements', 'p')),
      confirm(s, removeEntity(s, 'walls', 'wall-middle')),
      confirm(s, moveCorner(s, L, { x: 7500, y: 2030 }, { x: 7600, y: 2030 })),
    ]
    for (const step of steps) {
      const keys = touchedKeys(step.changes)
      const before = pickEntities(step.before, keys)
      // 기록에는 앞 값만 두고 뒤 값은 확정한 변경으로 다시 만든다.
      const after = pickEntities(applyChanges(before, step.changes), keys)
      expect(undoStep(before, after, keys)).toEqual(undoOf(step))
    }
  })
})

/** 같은 시드는 같은 수열을 낸다. */
function rng(seed: number) {
  let s = seed >>> 0
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)] }
}

function randomEdit(scene: Scene, r: ReturnType<typeof rng>, n: string): Change[] | null {
  const pick = (kind: 'walls' | 'rooms' | 'placements' | 'fixtures') => r.pick(Object.keys(scene[kind]))
  try {
    switch (r.int(8)) {
      case 0: { const id = pick('rooms'); return id ? updateEntity(scene, 'rooms', id, { name: `방${r.int(4)}`, wallColor: r.pick(['#ffffff', '#000000']) }) : null }
      case 1: {
        const id = pick('walls')
        const w = id && scene.walls[id]
        return w ? moveCorner(scene, L, w.start, { x: w.start.x + r.int(3) * 100 - 100, y: w.start.y + r.int(3) * 100 - 100 }) : null
      }
      case 2: { const id = pick('walls'); return id ? splitLine(scene, 'walls', id, 300, `s${n}`) : null }
      case 3: return place(scene, `p${n}`, r.pick(VERSIONS)!)
      case 4: { const id = pick('placements'); return id ? replaceItem(scene, id, { version: r.pick(VERSIONS)! }) : null }
      case 5: { const id = pick('placements'); return id ? removeEntity(scene, 'placements', id) : null }
      case 6: { const id = pick('fixtures'); return id ? updateEntity(scene, 'fixtures', id, { name: `설비${r.int(3)}` }) : null }
      default: { const id = pick('walls'); return id ? removeEntity(scene, 'walls', id) : null }
    }
  } catch (error) {
    if (error instanceof SceneError) return null
    throw error
  }
}

describe('무작위 공동 편집에서의 실행 취소', () => {
  it('실행 취소가 바꾼 필드는 모두 그 사람이 넣기 전 값이고, 남이 넣은 값은 바꾸지 않는다', () => {
    let undone = 0
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed)
      let scene = homeScene
      /** 사람마다 확정된 자기 묶음 */
      const history: { before: Scene; after: Scene; changes: Change[] }[][] = [[], [], []]
      for (let step = 0; step < 60; step++) {
        const who = r.int(3)
        const mine = history[who]!
        if (mine.length > 0 && r.next() < 0.3) {
          const last = mine.pop()!
          const wire = undoOf(last)
          const outcome = checkBatch(scene, wire, UNDO)
          if (!outcome.ok) continue
          undone += 1
          // 실행 취소가 실제로 바꾼 필드는 지금 값이 내가 넣은 값이었고, 바뀐 값은 내가 넣기 전 값이다.
          for (const c of outcome.changes) {
            if (c.type !== 'patch' || c.kind === 'furnitureVersions') continue
            const now = scene[c.kind][c.id] as Record<string, unknown>
            const mineAfter = last.after[c.kind][c.id] as Record<string, unknown>
            for (const field of Object.keys(c.set).filter((f) => !f.startsWith('provenance.'))) {
              expect(sameValue(now[field], mineAfter[field]), `시드 ${seed} ${c.kind} ${c.id} ${field}`).toBe(true)
              expect(sameValue(c.set[field], (last.before[c.kind][c.id] as Record<string, unknown>)[field])).toBe(true)
            }
          }
          scene = outcome.scene
          continue
        }
        const changes = randomEdit(scene, r, `${seed}-${step}`)
        if (!changes || changes.length === 0) continue
        const outcome = checkBatch(scene, changes)
        if (!outcome.ok) continue
        mine.push({ before: scene, after: outcome.scene, changes: outcome.changes })
        scene = outcome.scene
      }
      // 사본 없는 배치, 참조 오류, 길이 0이 남지 않는다.
      for (const p of Object.values(scene.placements)) {
        if (p.item.type === 'furniture') expect(scene.furnitureVersions[p.item.variantVersionId]).toBeDefined()
      }
      for (const kind of ['walls', 'dividers'] as Kind[]) {
        for (const line of Object.values(scene[kind as 'walls'])) expect(sameValue(line.start, line.end)).toBe(false)
      }
      for (const o of Object.values(scene.openings)) expect(scene.walls[o.position.wallId]).toBeDefined()
    }
    expect(undone).toBeGreaterThan(50)
  })
})
