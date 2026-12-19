import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  SceneError, applyChanges, createSceneSuggestions, invertChanges, isUserOwned, kinds, parseSceneSuggestions,
  rebaseSceneSuggestions, removeEntity, reviewSceneSuggestions, suggestedId, applySceneSuggestions, updateEntity,
  type Kind, type Scene, type SceneSuggestions, type SuggestionDraft,
} from '../src/index.ts'

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const update = (kind: Kind, target: string, field: string, value: unknown, extra: Partial<SuggestionDraft> = {}): SuggestionDraft =>
  ({ type: 'update', kind, target, field, value, source: 'ai', confidence: 0.6, ...extra }) as SuggestionDraft
const statusOf = (scene: Scene, s: SceneSuggestions, id: string) => reviewSceneSuggestions(scene, s).find((r) => r.item.id === id)!

describe('제안 묶음 만들기와 검사', () => {
  it('지금 값과 직접 정한 값 여부를 before로 적는다', () => {
    const s = createSceneSuggestions(homeScene, {
      id: 's',
      items: [update('rooms', 'room-living', 'floorColor', '#aabbcc'), update('rooms', 'room-living', 'name', '큰 거실')],
    })
    expect(s.items[0]).toMatchObject({ id: '0', before: { userValue: false } })
    expect(s.items[0]!.type === 'update' && Object.hasOwn(s.items[0]!.before, 'value')).toBe(false)
    expect(s.items[1]).toMatchObject({ id: '1', before: { value: '거실', userValue: true } })
  })

  it('JSON을 거쳐도 그대로 읽힌다', () => {
    const s = createSceneSuggestions(homeScene, { id: 's', items: [update('openings', 'window-living', 'width', 1800)] })
    expect(parseSceneSuggestions(json(s))).toEqual(s)
  })

  it('바꿀 수 없는 필드, 형식이 틀린 값, 겹친 항목은 거절한다', () => {
    const bad = (items: SuggestionDraft[]) => () => createSceneSuggestions(homeScene, { id: 's', items })
    expect(bad([update('walls', 'wall-top', 'start', { x: 0, y: 0 })])).toThrow(SceneError)
    expect(bad([update('walls', 'wall-top', 'provenance', {})])).toThrow(SceneError)
    expect(bad([update('walls', 'wall-top', 'nothing', 1)])).toThrow(SceneError)
    expect(bad([update('walls', 'wall-top', 'thickness', -5)])).toThrow(SceneError)
    expect(bad([update('rooms', 'room-living', 'floorColor', 'red')])).toThrow(SceneError)
    expect(bad([update('placements', 'p', 'size', { width: 1, depth: 1, height: 1 })])).toThrow(SceneError)
    expect(bad([update('furnitureVersions', 'v', 'name', 'x')])).toThrow(SceneError)
    expect(bad([update('walls', 'wall-top', 'thickness', 120), update('walls', 'wall-top', 'thickness', 130)])).toThrow(SceneError)
    expect(bad([{ type: 'add', kind: 'walls', key: 'w', source: 'ai', entity: { levelId: 'level-1', start: { x: 0, y: 0 } } }])).toThrow(SceneError)
    expect(bad([{
      type: 'add', kind: 'openings', key: 'o', source: 'ai', refs: { wallId: 'nope' },
      entity: { position: { x: 0, y: 0 }, kind: 'door', width: 800, height: 2000, sillHeight: 0 },
    }])).toThrow(SceneError)
  })

  it('없는 대상의 제안은 대상 없음이다', () => {
    const s = createSceneSuggestions(homeScene, { id: 's', items: [update('walls', 'ghost', 'thickness', 120)] })
    expect(statusOf(homeScene, s, '0')).toMatchObject({ status: 'gone', selected: false })
  })
})

describe('상태와 기본 선택', () => {
  const s = createSceneSuggestions(homeScene, {
    id: 's',
    items: [
      update('rooms', 'room-living', 'floorColor', '#aabbcc'),
      update('openings', 'window-living', 'width', 1800),
      update('rooms', 'room-living', 'name', '큰 거실'),
      update('openings', 'window-living', 'height', 1200),
    ],
  })

  it('빈 필드와 AI 출처 필드는 고른 상태, 사용자 값은 고르지 않은 상태, 같은 값은 same이다', () => {
    const review = reviewSceneSuggestions(homeScene, s)
    expect(review.map((r) => [r.status, r.selected, r.userValue])).toEqual([
      ['ready', true, false], ['ready', true, false], ['ready', false, true], ['same', false, false],
    ])
    expect(review[2]!.current).toBe('거실')
  })

  it('제안을 만든 뒤 값이 바뀌면 그사이 바뀜이고 적용하지 않는다', () => {
    const changed = applyChanges(homeScene, updateEntity(homeScene, 'openings', 'window-living', { width: 1900 }, { source: 'ai' }))
    expect(statusOf(changed, s, '1').status).toBe('changed')
    const result = applySceneSuggestions(changed, s, ['1'])
    expect(result.changes).toEqual([])
    expect(result.skipped).toEqual([{ item: '1', reason: 'CHANGED' }])
  })

  it('값이 같아도 직접 정한 값이 되면 그사이 바뀜이다', () => {
    const confirmed = applyChanges(homeScene, updateEntity(homeScene, 'openings', 'window-living', { width: 2000 }))
    expect(isUserOwned(confirmed.openings['window-living']!, 'width')).toBe(true)
    expect(statusOf(confirmed, s, '1').status).toBe('changed')
    expect(applySceneSuggestions(confirmed, s, ['1']).skipped[0]!.reason).toBe('CHANGED')
  })

  it('다시 맞추면 지금 값으로 고를 수 있다', () => {
    const confirmed = applyChanges(homeScene, updateEntity(homeScene, 'openings', 'window-living', { width: 2000 }))
    const rebased = rebaseSceneSuggestions(confirmed, s)
    expect(statusOf(confirmed, rebased, '1')).toMatchObject({ status: 'ready', userValue: true, selected: false })
    expect(rebased.items[0]).toBe(s.items[0])
  })

  it('대상이 지워지면 대상 없음이고 적용하지 않는다', () => {
    const removed = applyChanges(homeScene, removeEntity(homeScene, 'rooms', 'room-living'))
    expect(statusOf(removed, s, '0').status).toBe('gone')
    expect(applySceneSuggestions(removed, s, ['0']).skipped).toEqual([{ item: '0', reason: 'GONE' }])
  })
})

describe('적용', () => {
  const s = createSceneSuggestions(homeScene, {
    id: 's',
    items: [
      update('rooms', 'room-living', 'floorColor', '#aabbcc', { confidence: 0.7 }),
      update('openings', 'window-living', 'width', 1800, { source: 'document', confidence: undefined }),
      update('rooms', 'room-living', 'name', '큰 거실'),
      update('rooms', 'room-bedroom', 'name', '안방'),
    ],
  })

  it('고른 항목만 바뀌고 출처와 신뢰도가 남는다', () => {
    const result = applySceneSuggestions(homeScene, s, ['0', '1'])
    const room = result.scene.rooms['room-living']!
    expect(room.floorColor).toBe('#aabbcc')
    expect(room.provenance?.floorColor).toEqual({ source: 'ai', confidence: 0.7 })
    expect(result.scene.openings['window-living']!.provenance?.width).toEqual({ source: 'document' })
    expect(room.name).toBe('거실')
    expect(result.scene.rooms['room-bedroom']!.name).toBe('침실')
    expect(result.applied).toEqual(['0', '1'])
    expect(applyChanges(homeScene, result.changes)).toEqual(result.scene)
  })

  it('어림값으로 확인한 배경(assumed)은 고른 상태로 보이고, 고르면 바뀌고 고르지 않으면 그대로다', () => {
    const level = Object.values(homeScene.levels)[0]!
    const scene = applyChanges(homeScene, updateEntity(homeScene, 'levels', level.id, {
      underlay: { imageId: 'plan', width: 1200, height: 900, position: { x: 0, y: 0 }, mmPerPixel: 8 },
    }))
    const value = { imageId: 'plan', width: 1200, height: 900, position: { x: 0, y: 0 }, mmPerPixel: 10 }
    const s = createSceneSuggestions(scene, {
      id: 's', items: [update('levels', level.id, 'underlay', value, { source: 'document', assumed: true })],
    })
    expect(parseSceneSuggestions(json(s))).toEqual(s)
    expect(statusOf(scene, s, '0')).toMatchObject({ status: 'ready', userValue: false, selected: true })
    const applied = applySceneSuggestions(scene, s, ['0'])
    expect(applied.applied).toEqual(['0'])
    expect(applied.scene.levels[level.id]!.underlay).toEqual(value)
    expect(applySceneSuggestions(scene, s, []).scene).toEqual(scene)
    // 그사이 값이 바뀌면 assumed여도 적용하지 않는다.
    const changed = applyChanges(scene, updateEntity(scene, 'levels', level.id, { underlay: { ...value, mmPerPixel: 12 } }))
    expect(applySceneSuggestions(changed, s, ['0']).skipped).toEqual([{ item: '0', reason: 'CHANGED' }])
  })

  it('assumed는 배경(levels.underlay) 말고 다른 필드에는 붙일 수 없다', () => {
    const level = Object.values(homeScene.levels)[0]!
    expect(() => createSceneSuggestions(homeScene, { id: 's', items: [update('rooms', 'room-living', 'name', '큰 거실', { assumed: true })] }))
      .toThrow(SceneError)
    expect(() => createSceneSuggestions(homeScene, { id: 's', items: [update('levels', level.id, 'name', '2층', { assumed: true })] }))
      .toThrow(SceneError)
    const plain = createSceneSuggestions(homeScene, { id: 's', items: [update('rooms', 'room-living', 'name', '큰 거실')] })
    const forged = json(plain)
    ;(forged.items[0] as { assumed?: true }).assumed = true
    expect(() => parseSceneSuggestions(forged)).toThrow(SceneError)
  })

  it('고른 사용자 값은 그 필드만 바뀌고 사용자 값으로 남는다', () => {
    const result = applySceneSuggestions(homeScene, s, ['2'])
    const room = result.scene.rooms['room-living']!
    expect(room.name).toBe('큰 거실')
    expect(room.provenance).toBeUndefined()
    expect(isUserOwned(room, 'name')).toBe(true)
    expect(result.scene.rooms['room-bedroom']).toEqual(homeScene.rooms['room-bedroom'])
  })

  it('수락한 AI 값을 사용자가 고치면 출처 기록이 사라진다', () => {
    const { scene } = applySceneSuggestions(homeScene, s, ['0'])
    const edited = applyChanges(scene, updateEntity(scene, 'rooms', 'room-living', { floorColor: '#112233' }))
    expect(edited.rooms['room-living']!.provenance?.floorColor).toBeUndefined()
    expect(isUserOwned(edited.rooms['room-living']!, 'floorColor')).toBe(true)
  })

  it('한 번에 되돌릴 수 있다', () => {
    const result = applySceneSuggestions(homeScene, s, ['0', '1', '2'])
    expect(applyChanges(result.scene, invertChanges(homeScene, result.changes))).toEqual(homeScene)
  })

  it('JSON을 거친 제안과 같은 결과를 낸다', () => {
    expect(applySceneSuggestions(homeScene, parseSceneSuggestions(json(s)), ['0', '2']).scene)
      .toEqual(applySceneSuggestions(homeScene, s, ['0', '2']).scene)
  })

  it('편집 명령이 거절한 항목은 INVALID로 알리고 나머지는 적용한다', () => {
    const bad = createSceneSuggestions(homeScene, {
      id: 'b',
      items: [
        update('openings', 'window-living', 'position', { wallId: 'ghost', x: 0, y: 0 }),
        update('rooms', 'room-living', 'wallColor', '#ffffff'),
      ],
    })
    const result = applySceneSuggestions(homeScene, bad, ['0', '1'])
    expect(result.skipped).toMatchObject([{ item: '0', reason: 'INVALID' }])
    expect(result.applied).toEqual(['1'])
  })
})

describe('새 요소 제안', () => {
  const wall = (x: number) => ({ levelId: 'level-1', start: { x, y: 7000 }, end: { x: x + 2000, y: 7000 }, thickness: 100 })
  const s = createSceneSuggestions(homeScene, {
    id: 'job1',
    items: [
      { type: 'add', kind: 'walls', key: 'w1', source: 'ai', confidence: 0.4, entity: wall(0) },
      {
        type: 'add', kind: 'openings', key: 'd1', source: 'ai', confidence: 0.3, refs: { wallId: 'w1' },
        entity: { position: { x: 1000, y: 7000 }, kind: 'door', width: 800, height: 2000, sillHeight: 0 },
      },
      { type: 'add', kind: 'rooms', key: 'r1', source: 'ai', entity: { levelId: 'level-1', name: '창고', type: 'other', anchor: { x: 500, y: 7500 } } },
    ],
  })

  it('id는 적용할 때 정해지고 출처는 ai다', () => {
    expect(JSON.stringify(s)).not.toContain('job1.')
    const result = applySceneSuggestions(homeScene, s, ['0', '1'])
    expect(result.created).toEqual({ w1: 'job1.w1', d1: 'job1.d1' })
    const door = result.scene.openings[suggestedId(s, 'd1')]!
    expect(door.position.wallId).toBe('job1.w1')
    expect(door.provenance?.width).toEqual({ source: 'ai', confidence: 0.3 })
    expect(isUserOwned(door, 'kind')).toBe(false)
  })

  it('다시 적용해도 두 번 생기지 않는다', () => {
    const first = applySceneSuggestions(homeScene, s, ['0', '1'])
    expect(statusOf(first.scene, s, '0').status).toBe('applied')
    const again = applySceneSuggestions(first.scene, s, ['0', '1', '2'])
    expect(again.skipped).toEqual([{ item: '0', reason: 'APPLIED' }, { item: '1', reason: 'APPLIED' }])
    expect(again.applied).toEqual(['2'])
    expect(again.created).toEqual({ w1: 'job1.w1', d1: 'job1.d1', r1: 'job1.r1' })
    const count = (scene: Scene) => kinds.reduce((n, k) => n + Object.keys(scene[k]).length, 0)
    expect(count(again.scene)).toBe(count(homeScene) + 3)
  })

  it('가리키는 새 요소를 고르지 않으면 NEEDS다', () => {
    const result = applySceneSuggestions(homeScene, s, ['1'])
    expect(result.skipped).toEqual([{ item: '1', reason: 'NEEDS' }])
    expect(result.changes).toEqual([])
  })

  it('먼저 만든 새 요소는 나중에 가리킬 수 있다', () => {
    const first = applySceneSuggestions(homeScene, s, ['0'])
    expect(applySceneSuggestions(first.scene, s, ['1']).applied).toEqual(['1'])
  })

  it('가리키는 기존 요소가 지워지면 대상 없음이다', () => {
    const noLevel = applyChanges(homeScene, removeEntity(homeScene, 'levels', 'level-1'))
    expect(statusOf(noLevel, s, '0').status).toBe('gone')
    expect(applySceneSuggestions(noLevel, s, ['0']).skipped).toEqual([{ item: '0', reason: 'GONE' }])
  })
})

describe('무작위 장면과 제안에서 고르지 않은 사용자 값은 바뀌지 않는다', () => {
  const random = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  type Random = ReturnType<typeof random>
  const pick = <T>(r: Random, list: readonly T[]): T => list[Math.floor(r() * list.length)]!
  const color = (r: Random) => `#${Math.floor(r() * 0xffffff).toString(16).padStart(6, '0')}`
  const candidates: Partial<Record<Kind, Record<string, (r: Random) => unknown>>> = {
    levels: { name: (r) => pick(r, ['1층', '아래층']), ceilingHeight: (r) => pick(r, [2300, 2400, 2500]) },
    walls: { thickness: (r) => pick(r, [100, 150, 200]), height: (r) => pick(r, [2300, 2400]) },
    openings: {
      width: (r) => pick(r, [600, 800, 2000]), height: (r) => pick(r, [1200, 2100]), sillHeight: (r) => pick(r, [0, 900]),
      kind: (r) => pick(r, ['door', 'window']), swing: (r) => pick(r, [{ hinge: 'start', side: 'left' }, { hinge: 'end', side: 'right' }]),
    },
    rooms: {
      name: (r) => pick(r, ['거실', '방', '침실']), type: (r) => pick(r, ['living', 'bedroom', 'other']),
      floorColor: color, wallColor: color, ceilingColor: color,
    },
    fixtures: { name: (r) => pick(r, ['변기', '장']), rotation: (r) => pick(r, [0, 90, 180]) },
  }
  const targets = (scene: Scene) => (Object.keys(candidates) as Kind[])
    .flatMap((kind) => Object.keys(scene[kind]).flatMap((id) => Object.keys(candidates[kind]!).map((field) => ({ kind, id, field }))))

  /** 사용자가 일부 필드를 고치거나 비운 장면 */
  function userScene(r: Random): Scene {
    let scene = homeScene
    for (const { kind, id, field } of targets(scene)) {
      if (r() < 0.15) scene = applyChanges(scene, updateEntity(scene, kind, id, { [field]: candidates[kind]![field]!(r) } as never))
      else if (r() < 0.05 && !['name', 'type', 'kind', 'width', 'height', 'sillHeight', 'thickness', 'ceilingHeight', 'rotation'].includes(field)) {
        scene = applyChanges(scene, updateEntity(scene, kind, id, { [field]: undefined } as never))
      }
    }
    return scene
  }

  /** 제안을 만든 뒤 다른 사람이 일부를 고친 장면 */
  function edit(r: Random, scene: Scene): Scene {
    for (const { kind, id, field } of targets(scene)) {
      if (r() >= 0.05) continue
      scene = applyChanges(scene, updateEntity(scene, kind, id, { [field]: candidates[kind]![field]!(r) } as never, r() < 0.5 ? { source: 'ai' } : undefined))
    }
    if (r() < 0.3) scene = applyChanges(scene, removeEntity(scene, 'rooms', pick(r, Object.keys(scene.rooms))))
    return scene
  }

  it('600개 장면', () => {
    let overwritten = 0
    let applied = 0
    for (let seed = 1; seed <= 600; seed++) {
      const r = random(seed * 7919)
      const scene = userScene(r)
      const drafts = targets(scene).filter(() => r() < 0.3)
        .map(({ kind, id, field }) => update(kind, id, field, candidates[kind]![field]!(r), { confidence: Math.round(r() * 100) / 100 }))
      const s = parseSceneSuggestions(json(createSceneSuggestions(scene, { id: `s${seed}`, items: drafts })))
      const now = edit(r, scene)
      const chosen = s.items.filter(() => r() < 0.5).map((item) => item.id)
      const result = applySceneSuggestions(now, s, chosen)
      applied += result.applied.length

      for (const { kind, id, field } of targets(now)) {
        const before = now[kind][id] as Record<string, unknown> & Parameters<typeof isUserOwned>[0]
        const after = result.scene[kind][id] as typeof before | undefined
        if (!isUserOwned(before, field)) continue
        const item = s.items.find((i) => i.type === 'update' && i.kind === kind && i.target === id && i.field === field)
        const picked = item && chosen.includes(item.id)
        if (!picked || !(item.type === 'update' && item.before.userValue)) {
          // 고르지 않았거나, 고를 때 사용자 값이 아니었던 사용자 값
          expect(after?.[field], `${seed} ${kind} ${id} ${field}`).toEqual(before[field])
          expect(isUserOwned(after!, field)).toBe(true)
        } else {
          if (!(after![field] === before[field])) overwritten++
          expect(isUserOwned(after!, field)).toBe(true)
        }
      }
      // AI가 쓴 필드는 ai 출처와 그 신뢰도다.
      for (const itemId of result.applied) {
        const item = s.items.find((i) => i.id === itemId)!
        if (item.type !== 'update' || item.before.userValue) continue
        const entity = result.scene[item.kind][item.target] as Parameters<typeof isUserOwned>[0]
        expect(entity.provenance?.[item.field]).toEqual({ source: 'ai', confidence: item.confidence })
      }
    }
    expect(applied).toBeGreaterThan(1000)
    expect(overwritten).toBeGreaterThan(10)
  })
})
