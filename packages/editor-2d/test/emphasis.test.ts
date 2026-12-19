import { addEntity, applyChanges, findEntity, removeEntity, type EmphasisGhost, type Scene } from '@home-renderer/scene-core'
import { describe, expect, test } from 'vitest'
import { emphasisMarks, ghostPoints } from '../src/emphasis.ts'
import { buildPlan } from '../src/plan.ts'
import { compare, rearranged } from '../demo/emphasis.ts'
import { scenes } from '../demo/scenes.ts'

const L = 'level-1'
const marksOf = (scene: Scene, ...rest: Parameters<typeof emphasisMarks> extends [unknown, unknown, unknown, ...infer R] ? R : never) =>
  emphasisMarks(buildPlan(scene, L), scene, L, ...rest)

describe('강조와 유령의 모양', () => {
  const before = scenes.furnished!()
  const after = rearranged()
  const { emphasis, ghosts } = compare(before, after)

  test('지금 장면의 요소는 그 모양으로, 지운 요소는 옛 모양으로 그린다', () => {
    const { shapes } = marksOf(after, emphasis, ghosts)
    const find = (ghost: boolean, kind: string, id: string) => shapes.find((s) => s.ghost === ghost && s.kind === kind && s.id === id)
    expect(find(false, 'placements', 'desk')).toMatchObject({ tone: 'added', form: { type: 'area' }, title: '추가: 책상' })
    expect(find(true, 'placements', 'bed')).toMatchObject({ tone: 'removed', title: '삭제: 침대' })
    expect(find(true, 'dividers', 'divider-living-kitchen')?.form.type).toBe('line')
    expect(find(true, 'rooms', 'room-entrance-shaft')).toMatchObject({ form: { type: 'point', at: { x: 5785, y: 250 } } })
    expect(find(false, 'rooms', 'room-bedroom')).toMatchObject({ tone: 'changed', form: { type: 'area', evenOdd: true } })
    expect(find(true, 'walls', 'wall-entrance-shaft')?.form.type).toBe('area')
    // 지운 창은 지금 벽 위에 그린다.
    expect(find(true, 'openings', 'window-bedroom')?.form.type).toBe('area')
  })

  test('옮긴 요소는 옛 자리에서 지금 자리로 잇는다', () => {
    const { links } = marksOf(after, emphasis, ghosts)
    const sofa = links.find((l) => l.id === 'sofa')!
    expect(sofa.from).toEqual({ x: 2050, y: 1700 })
    expect(sofa.to).toEqual({ x: 1500, y: 2500 })
    // 제자리에서 돌리기만 한 것은 잇지 않는다.
    expect(links.some((l) => l.id === 'table')).toBe(false)
  })

  test('문·창의 유령은 같은 목록에 있는 벽의 옛 자리에 그린다', () => {
    const removed = applyChanges(before, removeEntity(before, 'walls', 'wall-bottom'))
    const ghosts: EmphasisGhost[] = [
      { kind: 'walls', entity: findEntity(before, 'walls', 'wall-bottom')!, tone: 'removed' },
      { kind: 'openings', entity: findEntity(before, 'openings', 'window-bedroom')!, tone: 'removed' },
    ]
    const { shapes } = marksOf(removed, [], ghosts)
    expect(shapes.map((s) => s.id)).toEqual(['wall-bottom', 'window-bedroom'])
    // 벽도 없으면 그릴 자리가 없다.
    expect(marksOf(removed, [], ghosts.slice(1)).shapes).toEqual([])
  })

  test('다른 층, 장면에 없는 요소, 2D에 그리지 않는 종류는 뺀다', () => {
    const scene = applyChanges(before, addEntity(before, 'levels', { id: 'level-2', name: '2층', elevation: 2600, ceilingHeight: 2300 }))
    const other = { ...findEntity(before, 'placements', 'sofa')!, id: 'upstairs', levelId: 'level-2' }
    const { shapes, links } = marksOf(scene, [
      { kind: 'placements', id: 'nothing', tone: 'added' },
      { kind: 'levels', id: 'level-1', tone: 'changed' },
      { kind: 'furnitureVersions', id: 'x', tone: 'added' },
    ], [{ kind: 'placements', entity: other, tone: 'moved' }, { kind: 'levels', entity: findEntity(scene, 'levels', 'level-2')!, tone: 'removed' }])
    expect(shapes).toEqual([])
    expect(links).toEqual([])
  })

  test('전체 보기는 유령의 자리도 담는다', () => {
    const far = { ...findEntity(before, 'placements', 'sofa')!, position: { x: 20_000, y: 20_000, elevation: 0 } }
    const points = ghostPoints(marksOf(before, [{ kind: 'placements', id: 'sofa', tone: 'moved' }], [{ kind: 'placements', entity: far, tone: 'moved' }]))
    expect(Math.max(...points.map((p) => p.x))).toBeGreaterThan(20_000)
  })
})
