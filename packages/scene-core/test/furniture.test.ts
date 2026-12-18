import { describe, expect, it } from 'vitest'
import {
  FURNITURE_LIMITS, IMMUTABLE_KINDS, NewerSceneError, SCENE_LIMITS, SceneError, addEntity, applyChanges, attachToWall,
  bodyOutline, emptyScene, facesAgainstWall, findSizeProblem, furnitureVersionId, invertChanges, parseScene, partSolids,
  placeFurniture, placementSolids, pruneFurnitureVersions, removeEntity, replaceItem, runEdits, sceneImages,
  unusedFurnitureVersions, updateEntity, validateScene, wallOutline,
  type Change, type FurnitureVersion, type Part, type Point, type Scene, type Size, type Skip,
} from '../src/index.ts'
import { homeScene } from '../fixtures/home.ts'

const L = 'level-1'
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const apply = (scene: Scene, changes: readonly Change[]) => applyChanges(scene, changes)
const prune = (scene: Scene) => apply(scene, pruneFurnitureVersions(scene))

/** 너비만 다른 책상. 다리는 끝에서 30~80mm 자리에 있다. */
const deskParts: Part[] = [
  { type: 'box', name: '상판', x: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }], y: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }], z: [{ ratio: 1, mm: -25 }, { ratio: 1, mm: 0 }] },
  ...[[0, 30, 0, 80], [1, -80, 1, -30]].map(([r1, m1, r2, m2]): Part => ({
    type: 'cylinder', name: '다리',
    x: [{ ratio: r1!, mm: m1! }, { ratio: r2!, mm: m2! }],
    y: [{ ratio: 0, mm: 30 }, { ratio: 0, mm: 80 }],
    z: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: -25 }],
  })),
]

const versionOf = (width: number, depth = 600, extra: Partial<FurnitureVersion> = {}): FurnitureVersion => {
  const content = {
    furnitureId: 'desk', name: `책상 ${width}`, category: 'desk' as const,
    options: [{ name: '너비', value: String(width) }],
    size: { width, depth, height: 720 }, estimated: { width: false, depth: false, height: true },
    color: '#aa8855', parts: deskParts, mount: 'floor' as const, rug: false, ...extra,
  }
  return { id: furnitureVersionId(content), ...content }
}

const at = (x: number, y: number, elevation = 0) => ({ x, y, elevation })

/** 이전 버전 장면처럼 사본이 없는 가구 배치. 편집 명령으로는 만들 수 없어 변경을 직접 넣는다. */
const withOrphan = (scene: Scene, entity: Scene['placements'][string]) => apply(scene, [{ type: 'put', kind: 'placements', entity }])

/** 가구 배치가 모두 사본을 가지고 있는지 */
const noOrphans = (scene: Scene) =>
  expect(validateScene(scene).filter((i) => i.code === 'FURNITURE_VERSION_MISSING')).toEqual([])

describe('이전 장면 변환', () => {
  const asVersion1 = (scene: Scene) => {
    const { furnitureVersions: _, ...old } = json(scene)
    return { ...old, schemaVersion: 1 }
  }

  it('사진이 없는 버전 1 장면과 사진이 있는 버전 1 장면이 내용 그대로 열린다', () => {
    const { photos: _, ...noPhotos } = asVersion1(homeScene)
    expect(parseScene(noPhotos)).toEqual(homeScene)
    const withPhoto = apply(homeScene, addEntity(homeScene, 'photos', { id: 'p', roomId: Object.keys(homeScene.rooms)[0]!, imageId: 'img', width: 4, height: 3 }))
    const parsed = parseScene(asVersion1(withPhoto))
    expect(parsed).toEqual(withPhoto)
    expect(parsed.schemaVersion).toBe(2)
  })

  it('버전 1의 가구 배치는 열리고, 사본이 없다고 MISSING_REFERENCE가 아닌 경고로 알린다', () => {
    const scene = withOrphan(homeScene, {
      id: 'old', levelId: L, name: '소파', position: at(1500, 1500), rotation: 0,
      size: { width: 1800, depth: 900, height: 800 }, item: { type: 'furniture', variantVersionId: 'gone' },
    })
    const parsed = parseScene(asVersion1(scene))
    expect(parsed.placements.old).toEqual(scene.placements.old)
    const issues = validateScene(parsed).filter((i) => i.targets.some((t) => t.id === 'old'))
    expect(issues).toEqual([{ code: 'FURNITURE_VERSION_MISSING', severity: 'warning', targets: [{ kind: 'placements', id: 'old' }] }])
    expect(placementSolids(parsed, parsed.placements.old!).found).toBe(false)
  })

  it('버전 3 이상은 손상과 구분되는 "더 새로운 버전" 오류다', () => {
    for (const version of [3, 4, 100]) {
      const error = (() => { try { parseScene({ ...json(homeScene), schemaVersion: version }) } catch (e) { return e } })()
      expect(error).toBeInstanceOf(NewerSceneError)
      expect((error as NewerSceneError).version).toBe(version)
    }
    for (const broken of [{ ...json(homeScene), schemaVersion: 0 }, { ...json(homeScene), schemaVersion: '2' }, { ...json(homeScene), walls: 1 }]) {
      expect(() => parseScene(broken)).toThrow()
      expect(() => parseScene(broken)).not.toThrow(NewerSceneError)
    }
  })

  it('버전 2 장면은 가구 사본이 있어야 하고, JSON을 거쳐도 같다', () => {
    const { furnitureVersions: _, ...missing } = json(homeScene)
    expect(() => parseScene(missing)).toThrow()
    const scene = apply(homeScene, placeFurniture(homeScene, versionOf(1200), { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    expect(parseScene(json(scene))).toEqual(scene)
  })
})

describe('가구 사본은 바뀌지 않는다', () => {
  const desk = versionOf(1200)
  const scene = apply(homeScene, addEntity(homeScene, 'furnitureVersions', desk))

  it('바뀌지 않는 종류의 목록을 내보낸다', () => {
    expect(IMMUTABLE_KINDS).toEqual(['furnitureVersions'])
  })

  it('명령: 같은 id에 같은 내용이면 아무 일도 하지 않고, 다르면 거절한다', () => {
    expect(addEntity(scene, 'furnitureVersions', desk)).toEqual([])
    // 필드 순서가 달라도, 값이 undefined인 필드가 있어도 같은 내용이다.
    const reordered = Object.fromEntries(Object.entries(json(desk)).reverse()) as FurnitureVersion
    expect(addEntity(scene, 'furnitureVersions', reordered)).toEqual([])
    expect(addEntity(scene, 'furnitureVersions', { ...desk, image: undefined })).toEqual([])
    expect(() => addEntity(scene, 'furnitureVersions', { ...desk, name: '다른 책상' })).toThrow(SceneError)
    expect(() => addEntity(scene, 'furnitureVersions', { ...desk, color: undefined })).toThrow('다른 내용')
  })

  it('명령: 고칠 수 없고, 쓰이는 사본은 지울 수 없다', () => {
    expect(() => updateEntity(scene, 'furnitureVersions', desk.id, { name: 'x' })).toThrow(SceneError)
    const placed = apply(scene, placeFurniture(scene, desk.id, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    expect(() => removeEntity(placed, 'furnitureVersions', desk.id)).toThrow('쓰고 있어')
    expect(removeEntity(scene, 'furnitureVersions', desk.id)).toEqual([{ type: 'remove', kind: 'furnitureVersions', id: desk.id }])
    const result = runEdits(placed, { actor: { type: 'user' }, label: '' }, [(e) => e.remove('furnitureVersions', desk.id)])
    expect(result.ok).toBe(false)
  })

  it('applyChanges: 있는 id의 put은 있던 것을 두고, patch는 무시하고, 쓰이는 사본의 remove도 무시한다', () => {
    const placed = apply(scene, placeFurniture(scene, desk.id, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    const other = { ...desk, name: '다른 책상' }
    expect(apply(placed, [{ type: 'put', kind: 'furnitureVersions', entity: other }])).toEqual(placed)
    expect(apply(placed, [{ type: 'patch', kind: 'furnitureVersions', id: desk.id, set: { name: 'x' }, unset: [] }])).toEqual(placed)
    expect(apply(placed, [{ type: 'remove', kind: 'furnitureVersions', id: desk.id }])).toEqual(placed)
    // 쓰지 않는 사본은 지워진다. 같은 목록 안에서 배치를 먼저 지우면 그 사본도 지울 수 있다.
    expect(apply(scene, [{ type: 'remove', kind: 'furnitureVersions', id: desk.id }])).toEqual(homeScene)
    expect(apply(placed, [{ type: 'remove', kind: 'placements', id: 'd' }, { type: 'remove', kind: 'furnitureVersions', id: desk.id }])).toEqual(homeScene)
    // 무시된 변경은 되돌릴 것도 없다.
    expect(invertChanges(placed, [{ type: 'remove', kind: 'furnitureVersions', id: desk.id }])).toEqual([])
  })

  it('다른 종류의 요소와 같은 id는 거절한다', () => {
    expect(() => addEntity(homeScene, 'furnitureVersions', { ...desk, id: 'level-1' })).toThrow('이미 있습니다')
  })

  it('에이전트가 넣어도 출처 기록이 붙지 않아 사용자가 넣은 같은 사본과 같다', () => {
    const result = runEdits(homeScene, { actor: { type: 'agent', name: 'a' }, label: '' }, [
      (e) => e.add('furnitureVersions', desk), (e) => e.add('furnitureVersions', desk),
    ])
    if (!result.ok) throw new Error(result.reason)
    expect(result.scene.furnitureVersions[desk.id]).toEqual(desk)
    expect(result.batch.changes).toHaveLength(1)
    expect(() => parseScene({ ...json(scene), furnitureVersions: { [desk.id]: { ...desk, provenance: { name: { source: 'ai' } } } } })).toThrow()
  })

  it('내용으로 만든 id는 필드 순서와 관계없고 내용이 다르면 다르다', () => {
    const { id: _, ...content } = desk
    const reordered = Object.fromEntries(Object.entries(content).reverse()) as typeof content
    expect(furnitureVersionId(reordered)).toBe(desk.id)
    expect(furnitureVersionId({ ...content, color: '#000000' })).not.toBe(desk.id)
    expect(furnitureVersionId({ ...content, image: undefined })).toBe(desk.id)
    expect(desk.id).toMatch(/^fv-[0-9a-f]{28}$/)
  })
})

describe('놓기와 되돌리기', () => {
  const desk = versionOf(1200)

  it('사본과 배치를 한 변경 목록으로 만들고, 되돌리면 사본을 뺀 나머지가 놓기 전과 같고 남은 사본은 정리된다', () => {
    const changes = placeFurniture(homeScene, desk, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 30 })
    expect(changes.map((c) => [c.type, c.kind])).toEqual([['put', 'furnitureVersions'], ['put', 'placements']])
    const after = apply(homeScene, changes)
    expect(after.placements.d).toMatchObject({ name: desk.name, size: desk.size, item: { type: 'furniture', variantVersionId: desk.id } })
    expect(validateScene(after).filter((i) => i.targets.some((t) => t.id === 'd'))).toEqual([])
    const undone = apply(after, invertChanges(homeScene, changes))
    expect({ ...undone, furnitureVersions: {} }).toEqual(homeScene)
    expect(prune(undone)).toEqual(homeScene)
  })

  it('놓기 → 되돌리기 → 정리 → 다시 하기에서 사본 없는 배치가 생기지 않는다', () => {
    const before = apply(homeScene, addEntity(homeScene, 'furnitureVersions', desk))
    // 사본이 이미 있어도 놓기는 사본의 put을 넣는다.
    const changes = placeFurniture(before, desk.id, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 })
    expect(changes.map((c) => c.kind)).toEqual(['furnitureVersions', 'placements'])
    const inverse = invertChanges(before, changes)
    const after = apply(before, changes)
    const cleaned = prune(apply(after, inverse))
    expect(cleaned.furnitureVersions).toEqual({})
    const redone = apply(cleaned, changes)
    noOrphans(redone)
    expect(redone).toEqual(after)
  })

  it('삭제 → 정리 → 되돌리기에서 배치가 사본과 함께 돌아온다', () => {
    const placed = apply(homeScene, placeFurniture(homeScene, desk, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    const removal = removeEntity(placed, 'placements', 'd')
    const inverse = invertChanges(placed, removal)
    expect(inverse.map((c) => [c.type, c.kind])).toEqual([['put', 'furnitureVersions'], ['put', 'placements']])
    const restored = apply(prune(apply(placed, removal)), inverse)
    noOrphans(restored)
    expect(restored).toEqual(placed)
    // 정리하지 않았어도 같은 내용의 put은 아무것도 바꾸지 않는다.
    expect(apply(apply(placed, removal), inverse)).toEqual(placed)
  })

  it('층을 지운 뒤 정리하고 되돌려도 배치가 사본과 함께 돌아온다', () => {
    const placed = apply(homeScene, placeFurniture(homeScene, desk, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    const removal = removeEntity(placed, 'levels', L)
    const restored = apply(prune(apply(placed, removal)), invertChanges(placed, removal))
    noOrphans(restored)
    expect(restored).toEqual(placed)
  })

  it('같은 사본을 쓰는 배치가 둘일 때 하나를 지우거나 되돌려도 다른 하나가 멀쩡하다', () => {
    const first = placeFurniture(homeScene, desk, { id: 'a', levelId: L, position: at(1500, 1500), rotation: 0 })
    const one = apply(homeScene, first)
    const second = placeFurniture(one, desk, { id: 'b', levelId: L, position: at(3000, 1500), rotation: 0 })
    const two = apply(one, second)
    const removed = prune(apply(two, removeEntity(two, 'placements', 'a')))
    expect(removed.furnitureVersions[desk.id]).toEqual(desk)
    noOrphans(removed)
    // 첫째 놓기를 되돌리고 정리해도 둘째가 쓰는 사본은 남는다.
    const firstUndone = prune(apply(two, invertChanges(homeScene, first)))
    expect(firstUndone.placements.b).toEqual(two.placements.b)
    noOrphans(firstUndone)
    // 둘 다 되돌리고 정리한 뒤 차례로 다시 해도 사본이 있다.
    const none = prune(apply(firstUndone, invertChanges(one, second)))
    expect(none).toEqual(homeScene)
    noOrphans(apply(apply(none, first), second))
  })

  it('무작위 순서의 놓기, 삭제, 교체, 되돌리기, 정리에서 사본 없는 배치가 생기지 않는다', () => {
    let seed = 11
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const versions = [versionOf(1200), versionOf(1400), versionOf(1600, 700)]
    let scene = homeScene
    const history: { changes: Change[]; inverse: Change[] }[] = []
    for (let i = 0; i < 300; i++) {
      const placements = Object.keys(scene.placements)
      const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!
      const roll = random()
      let changes: Change[] = []
      if (roll < 0.3 || placements.length === 0) {
        changes = placeFurniture(scene, pick(versions), { levelId: L, position: at(1500 + Math.floor(random() * 2000), 1500), rotation: 0 })
      } else if (roll < 0.45) changes = removeEntity(scene, 'placements', pick(placements))
      else if (roll < 0.6) changes = replaceItem(scene, pick(placements), { version: pick(versions) })
      else if (roll < 0.75 && history.length > 0) {
        scene = apply(scene, history.pop()!.inverse)
        noOrphans(scene)
        continue
      } else {
        scene = prune(scene)
        noOrphans(scene)
        continue
      }
      history.push({ changes, inverse: invertChanges(scene, changes) })
      scene = apply(scene, changes)
      noOrphans(scene)
    }
  })

  it('없는 사본 id나 잘못된 사본은 거절한다', () => {
    expect(() => placeFurniture(homeScene, 'nope', { levelId: L, position: at(0, 0), rotation: 0 })).toThrow(SceneError)
    expect(() => placeFurniture(homeScene, { ...desk, size: { width: 0, depth: 1, height: 1 } }, { levelId: L, position: at(0, 0), rotation: 0 })).toThrow(SceneError)
  })

  it('묶음에서 놓고 같은 묶음의 뒤 편집이 그 배치를 가리킬 수 있다', () => {
    const result = runEdits(homeScene, { actor: { type: 'agent', name: 'a' }, label: '' }, [
      (e) => e.place(desk, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }),
      (e) => e.update('placements', 'd', { rotation: 90 }),
    ])
    if (!result.ok) throw new Error(result.reason)
    expect(result.scene.placements.d).toMatchObject({ rotation: 90, size: desk.size })
    expect(result.scene.placements.d!.provenance).toMatchObject({ rotation: { source: 'ai' } })
    expect(result.result.applied.map((a) => [a.type, a.kind])).toEqual([['added', 'furnitureVersions'], ['added', 'placements']])
  })
})

describe('교체', () => {
  const small = versionOf(1200, 600)
  const big = versionOf(1800, 800)
  const base = apply(homeScene, addEntity(homeScene, 'furnitureVersions', small))

  it('배치 id, 가운데, 회전, 높이가 유지되고 크기와 이름은 새 사본을 따른다', () => {
    const scene = apply(base, placeFurniture(base, small.id, { id: 'd', levelId: L, position: at(1500, 1500, 300), rotation: 37 }))
    const changes = replaceItem(scene, 'd', { version: big })
    const after = apply(scene, changes)
    expect(after.placements.d).toMatchObject({
      id: 'd', position: at(1500, 1500, 300), rotation: 37, size: big.size, name: big.name,
      item: { type: 'furniture', variantVersionId: big.id },
    })
    expect(after.furnitureVersions[big.id]).toEqual(big)
    // 되돌린 뒤 정리해도 원래 사본이 함께 돌아온다.
    const undone = apply(prune(apply(after, invertChanges(scene, changes))), [])
    expect(undone.placements.d).toEqual(scene.placements.d)
    noOrphans(prune(undone))
    // 사용자가 바꾼 이름은 그대로다.
    const renamed = apply(scene, updateEntity(scene, 'placements', 'd', { name: '내 책상' }))
    expect(apply(renamed, replaceItem(renamed, 'd', { version: big })).placements.d!.name).toBe('내 책상')
  })

  it('교체를 되돌리기 전에 정리해도 원래 사본이 돌아온다', () => {
    const scene = apply(base, placeFurniture(base, small.id, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    const changes = replaceItem(scene, 'd', { version: big })
    const cleaned = prune(apply(scene, changes))
    expect(cleaned.furnitureVersions[small.id]).toBeUndefined()
    const restored = apply(cleaned, invertChanges(scene, changes))
    noOrphans(restored)
    expect(restored.placements.d).toEqual(scene.placements.d)
  })

  it('이름이 사본의 이름 그대로면 새 이름을 따르고, 바꾼 이름과 빈 공간의 이름은 그대로다', () => {
    const scene = apply(base, placeFurniture(base, small.id, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    expect(scene.placements.d!.name).toBe(small.name)
    expect(apply(scene, replaceItem(scene, 'd', { version: big })).placements.d!.name).toBe(big.name)
    const renamed = apply(scene, updateEntity(scene, 'placements', 'd', { name: '내 책상' }))
    expect(apply(renamed, replaceItem(renamed, 'd', { version: big })).placements.d!.name).toBe('내 책상')
    expect(apply(scene, replaceItem(scene, 'd', { version: big }, undefined, '새 이름')).placements.d!.name).toBe('새 이름')
    const empty = apply(scene, replaceItem(scene, 'd', { void: { width: 1000, depth: 500, height: 700 } }))
    expect(empty.placements.d!.name).toBe(small.name)
    const spot = apply(empty, updateEntity(empty, 'placements', 'd', { name: '책상 자리' }))
    expect(apply(spot, replaceItem(spot, 'd', { version: big })).placements.d!.name).toBe('책상 자리')
    const unnamed = apply(empty, updateEntity(empty, 'placements', 'd', { name: '' }))
    expect(apply(unnamed, replaceItem(unnamed, 'd', { version: big })).placements.d!.name).toBe(big.name)
  })

  it('가구와 빈 공간을 서로 바꾼다', () => {
    const scene = apply(base, placeFurniture(base, small.id, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    const empty = apply(scene, replaceItem(scene, 'd', { void: { width: 1000, depth: 500, height: 700 } }))
    expect(empty.placements.d).toMatchObject({ item: { type: 'void' }, size: { width: 1000, depth: 500, height: 700 }, position: at(1500, 1500) })
    const back = apply(empty, replaceItem(empty, 'd', { version: small.id }))
    expect(back.placements.d).toMatchObject({ item: { type: 'furniture', variantVersionId: small.id }, size: small.size })
    expect(() => replaceItem(scene, 'd', { void: { width: 0, depth: 1, height: 1 } })).toThrow(SceneError)
  })

  /** 기울어진(37도) 벽 하나와 그 벽에 붙인 배치 */
  function againstSlantedWall(size: Size) {
    let scene = emptyScene()
    scene = apply(scene, addEntity(scene, 'levels', { id: L, name: '', elevation: 0, ceilingHeight: 2400 }))
    const wall = { id: 'w', levelId: L, start: { x: 0, y: 0 }, end: { x: 4000, y: 3014 }, thickness: 150 }
    scene = apply(scene, addEntity(scene, 'walls', wall))
    const attached = attachToWall(scene, L, { x: 1500, y: 1800 }, size, 500)!
    const placement = { id: 'd', levelId: L, position: { ...attached.position, elevation: 0 }, rotation: attached.rotation }
    return { scene, wall, placement }
  }
  /** 벽의 오른쪽 면에서 뒷면 두 모서리까지의 거리 */
  const backGap = (wall: { start: Point; end: Point; thickness: number }, placement: Parameters<typeof bodyOutline>[0]) => {
    const [, , c, d] = wallOutline(wall) as [Point, Point, Point, Point]
    const [a, b] = bodyOutline(placement) as [Point, Point]
    const length = Math.hypot(c.x - d.x, c.y - d.y)
    const offset = (p: Point) => Math.abs(((p.x - d.x) * (c.y - d.y) - (p.y - d.y) * (c.x - d.x)) / length)
    return [offset(a), offset(b)]
  }

  it('벽에 붙은 가구는 깊이가 달라져도 뒷면이 제자리에 있다', () => {
    const { scene: start, wall, placement } = againstSlantedWall(small.size)
    const scene = apply(start, placeFurniture(start, small, placement))
    expect(facesAgainstWall(scene, scene.placements.d!)).toMatchObject({ back: true, front: false })
    for (const gap of backGap(wall, scene.placements.d!)) expect(gap).toBeLessThanOrEqual(1)
    const moved = apply(scene, replaceItem(scene, 'd', { version: big })).placements.d!
    expect(moved.rotation).toBe(placement.rotation)
    for (const gap of backGap(wall, moved)) expect(gap).toBeLessThanOrEqual(1)
    // 가운데는 앞으로 (800 - 600) / 2만큼 나온다.
    expect(Math.abs(Math.hypot(moved.position.x - placement.position.x, moved.position.y - placement.position.y) - 100)).toBeLessThanOrEqual(1)
    const after = apply(scene, replaceItem(scene, 'd', { version: big }))
    const back = apply(after, replaceItem(after, 'd', { version: small.id }))
    for (const gap of backGap(wall, back.placements.d!)) expect(gap).toBeLessThanOrEqual(1)
  })

  it('벽에서 떨어진 가구는 가운데를 유지한다', () => {
    const { scene: start, placement } = againstSlantedWall(small.size)
    // 벽면에서 30mm 앞으로 뺀다.
    const normal = { x: -3014 / 5008.4, y: 4000 / 5008.4 }
    const away = { ...placement, position: { ...placement.position, x: placement.position.x + Math.round(normal.x * 30), y: placement.position.y + Math.round(normal.y * 30) } }
    const scene = apply(start, placeFurniture(start, small, away))
    expect(facesAgainstWall(scene, scene.placements.d!).back).toBe(false)
    expect(apply(scene, replaceItem(scene, 'd', { version: big })).placements.d!.position).toEqual(away.position)
  })

  it('구석에 붙은 가구는 너비가 달라져도 옆면이 제자리에 있다', () => {
    let scene = emptyScene()
    scene = apply(scene, addEntity(scene, 'levels', { id: L, name: '', elevation: 0, ceilingHeight: 2400 }))
    scene = apply(scene, addEntity(scene, 'walls', { id: 'top', levelId: L, start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, thickness: 100 }))
    scene = apply(scene, addEntity(scene, 'walls', { id: 'left', levelId: L, start: { x: 0, y: 0 }, end: { x: 0, y: 5000 }, thickness: 100 }))
    // 위쪽 벽에 뒷면, 왼쪽 벽(평면의 -x)에 앞면을 보고 섰을 때의 왼쪽 면을 붙인다.
    scene = apply(scene, placeFurniture(scene, small, { id: 'd', levelId: L, position: at(50 + 600, 50 + 300), rotation: 0 }))
    expect(facesAgainstWall(scene, scene.placements.d!)).toEqual({ back: true, left: true, right: false, front: false })
    expect(apply(scene, replaceItem(scene, 'd', { version: big })).placements.d!.position).toEqual(at(50 + 900, 50 + 400))
  })

  it('에이전트는 사용자가 정한 배치를 허용 없이 교체하지 못하고 아무것도 바꾸지 않는다', () => {
    const scene = apply(base, placeFurniture(base, small.id, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    const skips: Skip[] = []
    expect(replaceItem(scene, 'd', { version: big }, { source: 'ai', onSkip: (s) => skips.push(s) })).toEqual([])
    expect(skips[0]).toMatchObject({ reason: 'PROTECTED', needs: { overwrite: expect.arrayContaining([{ kind: 'placements', id: 'd', field: 'item' }]) } })
    const allow = { overwrite: ['item', 'size', 'name'].map((field) => ({ kind: 'placements' as const, id: 'd', field })) }
    const result = runEdits(scene, { actor: { type: 'agent', name: 'a' }, label: '', allow }, [(e) => e.replace('d', { version: big })])
    if (!result.ok) throw new Error(result.reason)
    expect(result.scene.placements.d).toMatchObject({ size: big.size, item: { variantVersionId: big.id } })
    expect(result.result.skipped).toEqual([])
  })

  it('에이전트가 놓은 배치는 에이전트가 교체할 수 있다', () => {
    const placed = runEdits(base, { actor: { type: 'agent', name: 'a' }, label: '' }, [
      (e) => e.place(small.id, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }),
    ])
    if (!placed.ok) throw new Error(placed.reason)
    const replaced = runEdits(placed.scene, { actor: { type: 'agent', name: 'a' }, label: '' }, [(e) => e.replace('d', { version: big })])
    if (!replaced.ok) throw new Error(replaced.reason)
    expect(replaced.scene.placements.d).toMatchObject({ size: big.size, item: { variantVersionId: big.id } })
  })
})

describe('일반 편집으로도 사본 없는 배치가 생기지 않는다', () => {
  const desk = versionOf(1200)
  const other = versionOf(1600)
  const withDesk = apply(homeScene, addEntity(homeScene, 'furnitureVersions', desk))
  const user = { actor: { type: 'user' as const }, label: '' }
  const agent = { actor: { type: 'agent' as const, name: 'a' }, label: '' }
  const input = (id: string, version: FurnitureVersion) => ({
    id, levelId: L, name: '', position: at(1500, 1500), rotation: 0, size: version.size, item: { type: 'furniture' as const, variantVersionId: version.id },
  })

  it('없는 사본이나 사본과 다른 크기의 가구 배치는 add로 넣을 수 없다', () => {
    expect(() => addEntity(homeScene, 'placements', input('p', desk))).toThrow(SceneError)
    expect(() => addEntity(withDesk, 'placements', { ...input('p', desk), size: { width: 9, depth: 9, height: 9 } })).toThrow('크기')
    for (const actor of [user, agent]) {
      expect(runEdits(homeScene, actor, [(e) => e.add('placements', input('p', desk))]).ok).toBe(false)
    }
    expect(addEntity(withDesk, 'placements', input('p', desk)).map((c) => [c.type, c.kind])).toEqual([['put', 'furnitureVersions'], ['put', 'placements']])
  })

  it('사본을 따로 넣고 add한 배치를 되돌리고 정리한 뒤 다시 해도 사본이 있다', () => {
    const batch = runEdits(withDesk, user, [(e) => e.add('placements', input('p', desk))])
    if (!batch.ok) throw new Error(batch.reason)
    const cleaned = prune(apply(batch.scene, invertChanges(withDesk, batch.batch.changes)))
    expect(cleaned.furnitureVersions).toEqual({})
    const redone = apply(cleaned, batch.batch.changes)
    noOrphans(redone)
    expect(redone).toEqual(batch.scene)
  })

  it('update로 다른 배치가 쓰는 사본으로 바꾼 뒤 되돌리고, 그 배치를 지우고, 정리하고, 다시 해도 사본이 있다', () => {
    let scene = apply(homeScene, placeFurniture(homeScene, desk, { id: 'p', levelId: L, position: at(1500, 1500), rotation: 0 }))
    scene = apply(scene, placeFurniture(scene, other, { id: 'q', levelId: L, position: at(3000, 1500), rotation: 0 }))
    const changes = updateEntity(scene, 'placements', 'p', { item: { type: 'furniture', variantVersionId: other.id }, size: other.size })
    const after = apply(scene, changes)
    let undone = apply(after, invertChanges(scene, changes))
    undone = prune(apply(undone, removeEntity(undone, 'placements', 'q')))
    expect(Object.keys(undone.furnitureVersions)).toEqual([desk.id])
    const redone = apply(undone, changes)
    noOrphans(redone)
    expect(redone.placements.p!.item).toEqual({ type: 'furniture', variantVersionId: other.id })
  })

  it('이미 장면에 있는 사본 객체로 놓은 것도 되돌리고, 다른 배치를 지우고, 정리한 뒤 다시 하면 사본이 있다', () => {
    const one = apply(homeScene, placeFurniture(homeScene, desk, { id: 'a', levelId: L, position: at(1500, 1500), rotation: 0 }))
    const second = placeFurniture(one, desk, { id: 'b', levelId: L, position: at(3000, 1500), rotation: 0 })
    expect(second.map((c) => [c.type, c.kind])).toEqual([['put', 'furnitureVersions'], ['put', 'placements']])
    const two = apply(one, second)
    let scene = apply(two, invertChanges(one, second))
    scene = prune(apply(scene, removeEntity(scene, 'placements', 'a')))
    expect(scene.furnitureVersions).toEqual({})
    const redone = apply(scene, second)
    noOrphans(redone)
    expect(redone.placements.b).toEqual(two.placements.b)
    // 묶음 편집으로 놓아도 같다.
    const batch = runEdits(one, agent, [(e) => e.place(desk, { id: 'c', levelId: L, position: at(3000, 1500), rotation: 0 })])
    if (!batch.ok) throw new Error(batch.reason)
    expect(batch.batch.changes.map((c) => c.kind)).toEqual(['furnitureVersions', 'placements'])
  })

  it('에이전트가 가구와 크기를 함께 바꿀 때 하나라도 사용자 값이면 둘 다 건너뛴다', () => {
    const third = versionOf(900, 600)
    const same = versionOf(1200, 600, { color: '#123456' })
    const placed = runEdits(homeScene, agent, [(e) => e.place(desk, { id: 'p', levelId: L, position: at(1500, 1500), rotation: 0 })])
    if (!placed.ok) throw new Error(placed.reason)
    // 사용자가 크기가 같은 다른 사본으로 가구만 바꾼다. 가구는 사용자 값, 크기는 ai로 남는다.
    let scene = apply(placed.scene, addEntity(placed.scene, 'furnitureVersions', same))
    scene = apply(scene, updateEntity(scene, 'placements', 'p', { item: { type: 'furniture', variantVersionId: same.id } }))
    scene = apply(scene, addEntity(scene, 'furnitureVersions', third))
    const result = runEdits(scene, agent, [(e) => e.update('placements', 'p', { item: { type: 'furniture', variantVersionId: third.id }, size: third.size })])
    if (!result.ok) throw new Error(result.reason)
    expect(result.scene.placements.p).toMatchObject({ size: same.size, item: { variantVersionId: same.id } })
    expect(result.result.skipped).toMatchObject([{ reason: 'PROTECTED', needs: { overwrite: [{ kind: 'placements', id: 'p', field: 'item' }] } }])
    expect(validateScene(result.scene).some((i) => i.code === 'FURNITURE_SIZE_MISMATCH')).toBe(false)
  })

  it('적용하는 시점에 사용자가 가구만 바꿨어도 에이전트의 가구와 크기는 함께 건너뛴다', () => {
    const third = versionOf(900, 600)
    const same = versionOf(1200, 600, { color: '#123456' })
    const placed = runEdits(homeScene, agent, [
      (e) => e.place(desk, { id: 'p', levelId: L, position: at(1500, 1500), rotation: 0 }),
      (e) => e.add('furnitureVersions', same), (e) => e.add('furnitureVersions', third),
    ])
    if (!placed.ok) throw new Error(placed.reason)
    const agentEdit = updateEntity(placed.scene, 'placements', 'p', { item: { type: 'furniture', variantVersionId: third.id }, size: third.size }, { source: 'ai' })
    const byUser = apply(placed.scene, updateEntity(placed.scene, 'placements', 'p', { item: { type: 'furniture', variantVersionId: same.id } }))
    const result = apply(byUser, agentEdit)
    expect(result.placements.p).toMatchObject({ size: same.size, item: { variantVersionId: same.id } })
    // 묶음이 아닌 필드는 따로 판정한다.
    const move = updateEntity(placed.scene, 'placements', 'p', { rotation: 90, item: { type: 'furniture', variantVersionId: third.id }, size: third.size }, { source: 'ai' })
    expect(apply(byUser, move).placements.p).toMatchObject({ rotation: 90, size: same.size })
  })
})

describe('대표 사진은 사본의 정체에 들지 않는다', () => {
  const withImage = versionOf(1200, 600, { image: { imageId: 'img-a', width: 64, height: 48 } })
  const { image: _, ...withoutImage } = withImage

  it('id 계산과 같은 내용 비교에서 사진을 뺀다', () => {
    const { id: __, ...content } = withImage
    expect(furnitureVersionId(content)).toBe(furnitureVersionId((({ image: ___, ...rest }) => rest)(content)))
    expect(furnitureVersionId({ ...content, image: { imageId: 'img-b', width: 1, height: 1 } })).toBe(withImage.id)
    const scene = apply(homeScene, addEntity(homeScene, 'furnitureVersions', withoutImage))
    expect(addEntity(scene, 'furnitureVersions', withImage)).toEqual([])
    expect(addEntity(scene, 'furnitureVersions', { ...withImage, image: { imageId: 'img-b', width: 1, height: 1 } })).toEqual([])
  })

  it('사진이 빠진 사본이 있는 집에 같은 가구를 다시 놓을 수 있고, 있던 사본을 그대로 쓴다', () => {
    const scene = apply(homeScene, placeFurniture(homeScene, withoutImage, { id: 'a', levelId: L, position: at(1500, 1500), rotation: 0 }))
    const again = apply(scene, placeFurniture(scene, withImage, { id: 'b', levelId: L, position: at(3000, 1500), rotation: 0 }))
    expect(again.furnitureVersions).toEqual({ [withImage.id]: withoutImage })
    expect(again.placements.b!.item).toEqual({ type: 'furniture', variantVersionId: withImage.id })
    // 사진만 다른 put은 applyChanges에서도 있던 것을 둔다.
    expect(apply(scene, [{ type: 'put', kind: 'furnitureVersions', entity: withImage }])).toEqual(scene)
  })
})

describe('크기만 고치기', () => {
  const desk = versionOf(1200)
  const scene = apply(homeScene, placeFurniture(homeScene, desk, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
  const wider = { width: 1300, depth: 600, height: 720 }

  it('가구 배치의 크기만 고치는 수정은 거절하고 빈 공간은 된다', () => {
    expect(() => updateEntity(scene, 'placements', 'd', { size: wider })).toThrow('바꿀 수 없습니다')
    expect(() => updateEntity(scene, 'placements', 'd', { size: desk.size })).not.toThrow()
    const result = runEdits(scene, { actor: { type: 'user' }, label: '' }, [(e) => e.update('placements', 'd', { size: wider })])
    expect(result.ok).toBe(false)
    const empty = apply(scene, addEntity(scene, 'placements', {
      id: 'v', levelId: L, name: '자리', position: at(3000, 1500), rotation: 0, size: { width: 500, depth: 500, height: 500 }, item: { type: 'void' },
    }))
    expect(apply(empty, updateEntity(empty, 'placements', 'v', { size: { width: 900, depth: 500, height: 500 } })).placements.v!.size.width).toBe(900)
  })

  it('사본과 다른 크기로 가구를 바꾸는 수정, 없는 사본으로 바꾸는 수정도 거절한다', () => {
    const other = versionOf(1800)
    const withOther = apply(scene, addEntity(scene, 'furnitureVersions', other))
    expect(() => updateEntity(withOther, 'placements', 'd', { item: { type: 'furniture', variantVersionId: other.id } })).toThrow(SceneError)
    expect(() => updateEntity(withOther, 'placements', 'd', { item: { type: 'furniture', variantVersionId: 'none' } })).toThrow(SceneError)
    // 가구를 바꾸는 수정은 사본의 put을 함께 싣는다.
    expect(updateEntity(withOther, 'placements', 'd', { item: { type: 'furniture', variantVersionId: other.id }, size: other.size })
      .map((c) => [c.type, c.kind])).toEqual([['put', 'furnitureVersions'], ['patch', 'placements']])
  })

  it('크기가 사본과 다른 배치와 사본이 없는 배치도 옮길 수 있다', () => {
    const odd = apply(scene, [{ type: 'patch', kind: 'placements', id: 'd', set: { size: { width: 1, depth: 1, height: 1 } }, unset: [] }])
    expect(validateScene(odd).find((i) => i.code === 'FURNITURE_SIZE_MISMATCH')).toMatchObject({
      severity: 'warning', targets: [{ kind: 'placements', id: 'd' }, { kind: 'furnitureVersions', id: desk.id }],
    })
    expect(validateScene(odd).some((i) => i.code === 'MISSING_REFERENCE')).toBe(false)
    expect(updateEntity(odd, 'placements', 'd', { position: at(1600, 1500) })).toHaveLength(1)
    const orphan = withOrphan(homeScene, {
      id: 'o', levelId: L, name: '', position: at(0, 0), rotation: 0, size: { width: 1, depth: 1, height: 1 }, item: { type: 'furniture', variantVersionId: 'x' },
    })
    expect(updateEntity(orphan, 'placements', 'o', { position: at(10, 0), size: { width: 1, depth: 1, height: 1 } })).toHaveLength(1)
    expect(() => updateEntity(orphan, 'placements', 'o', { size: { width: 2, depth: 1, height: 1 } })).toThrow(SceneError)
  })
})

describe('부품 계산', () => {
  const legs = (width: number) => partSolids(deskParts, { width, depth: 600, height: 720 }).filter((s) => s.name === '다리')

  it('너비 1,200과 1,800에서 다리 두께가 같고 다리는 양 끝에 있다', () => {
    for (const width of [1200, 1800]) {
      const [left, right] = legs(width)
      expect([left!.max.x - left!.min.x, right!.max.x - right!.min.x]).toEqual([50, 50])
      expect([left!.min.x, right!.max.x]).toEqual([-width / 2 + 30, width / 2 - 30])
      expect([left!.type, left!.max.z]).toEqual(['cylinder', 695])
    }
  })

  it('무작위 치수에서 모든 부품이 전체 범위 안에 있고 뒤집히지 않는다. 최소값보다 작아도 오류가 없다', () => {
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const edge = () => ({ ratio: Math.round(random() * 100) / 100, mm: Math.round((random() - 0.5) * 400) })
    for (let i = 0; i < 500; i++) {
      const size = { width: 1 + Math.floor(random() * 3000), depth: 1 + Math.floor(random() * 1500), height: 1 + Math.floor(random() * 2500) }
      const parts: Part[] = [...deskParts, { type: 'box', x: [edge(), edge()], y: [edge(), edge()], z: [edge(), edge()] }]
      const solids = partSolids(parts, size)
      expect(solids.length).toBeGreaterThan(0)
      for (const s of solids) {
        expect(s.min.x).toBeGreaterThanOrEqual(-size.width / 2)
        expect(s.max.x).toBeLessThanOrEqual(size.width / 2)
        expect(s.min.y).toBeGreaterThanOrEqual(-size.depth / 2)
        expect(s.max.y).toBeLessThanOrEqual(size.depth / 2)
        expect(s.min.z).toBeGreaterThanOrEqual(0)
        expect(s.max.z).toBeLessThanOrEqual(size.height)
        for (const axis of ['x', 'y', 'z'] as const) expect(s.max[axis] - s.min[axis]).toBeGreaterThanOrEqual(1)
      }
    }
    // 다리 자리(30~80mm)보다 작으면 다리는 잘리거나 빠지고, 모두 빠지면 상자 하나다.
    expect(() => partSolids(deskParts, { width: 10, depth: 10, height: 10 })).not.toThrow()
    expect(partSolids([deskParts[1]!], { width: 20, depth: 20, height: 20 })).toEqual([
      { type: 'box', min: { x: -10, y: -10, z: 0 }, max: { x: 10, y: 10, z: 20 } },
    ])
  })

  it('부품이 없으면 크기만 한 상자다', () => {
    expect(partSolids(undefined, { width: 100, depth: 50, height: 30 })).toEqual([
      { type: 'box', min: { x: -50, y: -25, z: 0 }, max: { x: 50, y: 25, z: 30 } },
    ])
  })

  it('모듈 반복은 칸마다 같은 부품을 늘어놓는다', () => {
    const seat: Part = {
      type: 'repeat', axis: 'x', count: 3, parts: [
        { type: 'box', name: '방석', x: [{ ratio: 0, mm: 10 }, { ratio: 1, mm: -10 }], y: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }], z: [{ ratio: 0, mm: 0 }, { ratio: 0, mm: 400 }] },
      ],
    }
    const solids = partSolids([seat], { width: 2400, depth: 900, height: 800 })
    expect(solids.map((s) => [s.min.x, s.max.x])).toEqual([[-1190, -410], [-390, 390], [410, 1190]])
    expect(solids.every((s) => s.max.z === 400 && s.min.y === -450)).toBe(true)
  })
})

describe('이미지 목록과 사본 정리', () => {
  const desk = versionOf(1200, 600, { image: { imageId: 'img-desk', width: 640, height: 480 } })
  const chair = versionOf(500, 500, { furnitureId: 'chair', category: 'chair' })

  it('장면이 가리키는 이미지를 모두 돌려준다', () => {
    let scene = apply(homeScene, updateEntity(homeScene, 'levels', L, { underlay: { imageId: 'img-plan', width: 10, height: 10, position: { x: 0, y: 0 }, mmPerPixel: 1 } }))
    scene = apply(scene, addEntity(scene, 'photos', { id: 'p', roomId: Object.keys(scene.rooms)[0]!, imageId: 'img-photo', width: 4, height: 3 }))
    scene = apply(scene, addEntity(scene, 'furnitureVersions', desk))
    scene = apply(scene, addEntity(scene, 'furnitureVersions', chair))
    expect(sceneImages(scene).sort((a, b) => a.imageId.localeCompare(b.imageId))).toEqual([
      { kind: 'furnitureVersions', id: desk.id, imageId: 'img-desk', width: 640, height: 480 },
      { kind: 'photos', id: 'p', imageId: 'img-photo', width: 4, height: 3 },
      { kind: 'levels', id: L, imageId: 'img-plan', width: 10, height: 10 },
    ])
  })

  it('변경 목록이 가리키는 이미지도 같은 규칙으로 찾는다', () => {
    const changes: Change[] = [
      ...placeFurniture(homeScene, desk, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }),
      { type: 'patch', kind: 'photos', id: 'p', set: { imageId: 'img-new' }, unset: [] },
      { type: 'patch', kind: 'levels', id: L, set: { underlay: { imageId: 'img-plan', width: 1, height: 2, position: { x: 0, y: 0 }, mmPerPixel: 1 } }, unset: [] },
      { type: 'remove', kind: 'photos', id: 'q' },
    ]
    expect(sceneImages(changes)).toEqual([
      { kind: 'furnitureVersions', id: desk.id, imageId: 'img-desk', width: 640, height: 480 },
      { kind: 'photos', id: 'p', imageId: 'img-new' },
      { kind: 'levels', id: L, imageId: 'img-plan', width: 1, height: 2 },
    ])
  })

  it('쓰지 않는 사본만 정리한다', () => {
    let scene = apply(homeScene, addEntity(homeScene, 'furnitureVersions', chair))
    scene = apply(scene, placeFurniture(scene, desk, { id: 'd', levelId: L, position: at(1500, 1500), rotation: 0 }))
    expect(unusedFurnitureVersions(scene)).toEqual([chair.id])
    const pruned = prune(scene)
    expect(Object.keys(pruned.furnitureVersions)).toEqual([desk.id])
    expect(pruneFurnitureVersions(pruned)).toEqual([])
  })
})

describe('한도', () => {
  const desk = versionOf(1200)
  const box: Part = deskParts[0]!
  const rejects = (version: unknown) => expect(() => addEntity(homeScene, 'furnitureVersions', version as FurnitureVersion)).toThrow(SceneError)

  it('부품 수, 반복 수, 옵션 수, 글자 길이를 넘으면 거절한다', () => {
    expect(addEntity(homeScene, 'furnitureVersions', { ...desk, parts: Array(FURNITURE_LIMITS.parts).fill(box) })).toHaveLength(1)
    rejects({ ...desk, parts: Array(FURNITURE_LIMITS.parts + 1).fill(box) })
    rejects({ ...desk, parts: [{ type: 'repeat', axis: 'x', count: FURNITURE_LIMITS.repeat + 1, parts: [box] }] })
    // 반복 묶음과 그 안의 부품을 함께 센다.
    rejects({ ...desk, parts: [...Array(FURNITURE_LIMITS.parts - 1).fill(box), { type: 'repeat', axis: 'x', count: 1, parts: [box] }] })
    rejects({ ...desk, parts: Array(21).fill({ type: 'repeat', axis: 'x', count: 20, parts: [box] }) })
    rejects({ ...desk, parts: [{ type: 'repeat', axis: 'x', count: 2, parts: [{ type: 'repeat', axis: 'x', count: 2, parts: [box] }] }] })
    rejects({ ...desk, parts: [] })
    rejects({ ...desk, options: Array.from({ length: FURNITURE_LIMITS.options + 1 }, (_, i) => ({ name: `o${i}`, value: 'v' })) })
    rejects({ ...desk, options: [{ name: '색', value: '흰색' }, { name: '색', value: '검정' }] })
    rejects({ ...desk, name: 'x'.repeat(FURNITURE_LIMITS.text + 1) })
    rejects({ ...desk, options: [{ name: '색', value: 'x'.repeat(FURNITURE_LIMITS.text + 1) }] })
    rejects({ ...desk, parts: [{ ...box, x: [{ ratio: 1.5, mm: 0 }, { ratio: 1, mm: 0 }] }] })
    rejects({ ...desk, parts: [{ ...box, x: [{ ratio: 0, mm: 0.5 }, { ratio: 1, mm: 0 }] }] })
  })

  it('장면의 사본 수에도 에이전트 한도가 있다', () => {
    const many = Object.fromEntries(Array.from({ length: SCENE_LIMITS.furnitureVersions + 1 }, (_, i) => [`v${i}`, { ...desk, id: `v${i}` }]))
    expect(findSizeProblem({ ...homeScene, furnitureVersions: many })).toMatchObject({ limit: 'furnitureVersions' })
  })
})
