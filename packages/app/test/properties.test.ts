import { addEntity, applyChanges, openingSpan, validateScene, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { blankScene } from '../src/state/homes.ts'
import { guideSteps, needsScale, placeUnderlay } from '../src/state/guide.ts'
import { issueText } from '../src/state/names.ts'
import { addPhotos, editEntity, editOpening, parseNumber, photosOf, removeElement, type Result } from '../src/state/properties.ts'

const apply = (scene: Scene, result: Result) => {
  if ('problem' in result) throw new Error(result.problem)
  return applyChanges(scene, result.changes)
}

describe('속성 편집', () => {
  it('값을 고치고, 같은 값이면 아무것도 바꾸지 않는다', () => {
    expect(apply(homeScene, editEntity(homeScene, 'walls', 'wall-top', { thickness: 200 })).walls['wall-top']!.thickness).toBe(200)
    expect(editEntity(homeScene, 'walls', 'wall-top', { thickness: 100 })).toEqual({ changes: [] })
  })

  it('문보다 낮은 천장고나 벽 높이는 이유를 알리고 적용하지 않는다', () => {
    expect(editEntity(homeScene, 'levels', 'level-1', { ceilingHeight: 2000 })).toEqual({ problem: '문이나 창이 벽보다 높아집니다.' })
    expect(editEntity(homeScene, 'walls', 'wall-left', { height: 1500 })).toHaveProperty('problem')
    expect(editEntity(homeScene, 'walls', 'wall-left', { thickness: -1 })).toHaveProperty('problem')
    expect(editEntity(homeScene, 'walls', 'none', { thickness: 1 })).toEqual({ problem: '이미 지워진 요소입니다.' })
  })

  it('전부터 있던 문제와 상관없는 편집은 막지 않는다', () => {
    const broken = applyChanges(homeScene, [{ type: 'patch', kind: 'openings', id: 'window-living', set: { height: 5000 }, unset: [] }])
    expect(editEntity(broken, 'openings', 'window-living', { sillHeight: 800 })).toHaveProperty('changes')
  })

  it('벽 끝에 걸리는 폭은 안쪽으로 옮겨 넣고, 들어갈 수 없으면 거절한다', () => {
    const wide = apply(homeScene, editOpening(homeScene, 'window-living', { width: 3500 }))
    expect(wide.openings['window-living']!.width).toBe(3500)
    expect(openingSpan(wide.walls['wall-left']!, wide.openings['window-living']!).offset).toBeGreaterThanOrEqual(0)
    expect(validateScene(wide).filter((i) => i.severity === 'error')).toEqual([])
    expect(editOpening(homeScene, 'window-living', { width: 7000 })).toHaveProperty('problem')
    expect(editOpening(homeScene, 'door-bedroom', { width: 2000, height: 2300 })).toHaveProperty('changes')
    expect(editOpening(homeScene, 'door-bedroom', { height: 2400 })).toEqual({ problem: '문이나 창이 벽보다 높아집니다.' })
  })

  it('벽에서의 거리를 숫자로 정하고, 벗어나거나 겹치면 거절한다', () => {
    const moved = apply(homeScene, editOpening(homeScene, 'door-bedroom', { offset: 100 }))
    expect(openingSpan(moved.walls['wall-middle']!, moved.openings['door-bedroom']!).offset).toBe(100)
    expect(editOpening(homeScene, 'door-bedroom', { offset: 5000 })).toHaveProperty('problem')
    expect(editOpening(homeScene, 'door-bedroom', { offset: 3300 })).toEqual({ problem: '다른 문이나 창과 겹치게 됩니다.' })
  })

  it('문을 창으로 바꾸면 여는 방향이 없어지고, 문으로 되돌리면 생긴다', () => {
    const window = apply(homeScene, editOpening(homeScene, 'door-bedroom', { kind: 'window', height: 1200, sillHeight: 900 }))
    expect(window.openings['door-bedroom']!.swing).toBeUndefined()
    expect(apply(window, editOpening(window, 'door-bedroom', { kind: 'door' })).openings['door-bedroom']!.swing).toBeDefined()
  })

  it('벽을 지우면 딸린 문·창도 지운다. 층은 지우지 않는다', () => {
    expect(applyChanges(homeScene, removeElement(homeScene, { kind: 'walls', id: 'wall-left' })).openings['window-living']).toBeUndefined()
    expect(removeElement(homeScene, { kind: 'levels', id: 'level-1' })).toEqual([])
  })

  it('방에 사진 여러 장을 한 번에 붙인다', () => {
    const scene = applyChanges(homeScene, addPhotos(homeScene, 'room-3', [1, 2].map((n) => ({ imageId: `i${n}`, width: 4, height: 3 }))))
    expect(photosOf(scene, 'room-3').map((p) => p.imageId)).toEqual(['i1', 'i2'])
    expect(photosOf(scene, 'room-living')).toEqual([])
    expect(() => addPhotos(homeScene, 'none', [{ imageId: 'i', width: 1, height: 1 }])).toThrow()
  })

  it('숫자를 읽고, 잘못된 값은 이유를 알린다', () => {
    const range = { min: 1, max: 2000 }
    expect(parseNumber(' 1,200mm ', range)).toBe(1200)
    expect(parseNumber('90°', range)).toBe(90)
    for (const text of ['', 'abc', '1.5', '0', '-3', '2001', '1e3', 'NaN']) expect(parseNumber(text, range)).toHaveProperty('problem')
    expect(Object.is(parseNumber('-0', { min: 0, max: 1 }), 0)).toBe(true)
  })
})

describe('처음 안내', () => {
  const step = (scene: Scene, walked = false) => guideSteps(scene, Object.keys(scene.levels)[0]!, walked).find((s) => !s.done)?.step

  it('빈 집에서 올리기, 축척, 벽, 문·창, 방, 걷기 순서로 안내한다', () => {
    const blank = blankScene()
    const levelId = Object.keys(blank.levels)[0]!
    expect(step(blank)).toBe('upload')
    const placed = applyChanges(blank, placeUnderlay(blank, levelId, { imageId: 'i', width: 733, height: 500 }))
    expect(step(placed)).toBe('scale')
    const { underlay } = placed.levels[levelId]!
    expect(needsScale(JSON.parse(JSON.stringify(underlay)))).toBe(true)
    const scaled = apply(placed, editEntity(placed, 'levels', levelId, { underlay: { ...underlay!, mmPerPixel: 12.5 } }))
    expect(step(scaled)).toBe('walls')
    expect(step(homeScene)).toBe('walk')
    expect(step(homeScene, true)).toBeUndefined()
  })
})

describe('장면 문제', () => {
  it('모든 문제를 설명하고 선택할 요소를 준다', () => {
    const scene = applyChanges(homeScene, [
      { type: 'remove', kind: 'walls', id: 'wall-top' },
      ...addEntity(homeScene, 'openings', { id: 'extra', kind: 'window', position: { wallId: 'wall-left', x: 0, y: 1500 }, width: 900, height: 1200, sillHeight: 900 }),
    ])
    const texts = validateScene(scene).map((issue) => issueText(scene, issue))
    expect(texts.map((t) => t.detail).join()).toContain('겹칩니다')
    expect(texts.map((t) => t.detail).join()).toContain('벽을 이어')
    expect(texts.every((t) => t.target !== null)).toBe(true)
  })
})
