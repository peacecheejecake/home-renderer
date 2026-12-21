import { describe, expect, it } from 'vitest'
import { applySceneSuggestions, roomRegions, validateScene } from '@home-renderer/scene-core'
import { defaultSelection, draftFloorplan, floorplanRequestSpec } from '../../src/recognition/index.ts'
import { syntheticFloorplanResponse } from '../../src/recognition/testing.ts'
import { LEVEL, sceneWith } from './helpers.ts'

describe('시험용 가짜 인식 응답', () => {
  for (const image of [{ width: 1200, height: 900 }, { width: 400, height: 1000 }, { width: 3000, height: 800 }]) {
    it(`${image.width}×${image.height} 이미지에서 형식 검사를 통과하고 기본 선택만으로 방 3개가 생긴다`, () => {
      const response = syntheticFloorplanResponse(image)
      expect(floorplanRequestSpec.parse(response, image)).toMatchObject({ ok: true })
      const scene = sceneWith({ width: image.width, height: image.height, mmPerPixel: 10_000 / image.width })
      const draft = draftFloorplan({ scene, levelId: LEVEL, response, image, calibrated: false, id: 'fake' })
      expect(draft.scale.status).toBe('suggested')
      expect(draft.required).toEqual(['scale'])
      expect(draft.notices.filter((n) => n.code === 'OPENING_DROPPED')).toEqual([])
      expect(draft.notices.filter((n) => n.code === 'DIMENSION_MISMATCH')).toEqual([expect.objectContaining({ dimension: 'bottom', valueMm: 8500 })])
      const applied = applySceneSuggestions(scene, draft.suggestions, defaultSelection(scene, draft))
      expect(applied.skipped).toEqual([])
      expect(validateScene(applied.scene).filter((i) => i.severity === 'error')).toEqual([])
      expect(Object.values(applied.scene.rooms).map((r) => r.name).sort()).toEqual(['거실', '욕실', '침실'])
      expect(roomRegions(applied.scene, LEVEL).regions.size).toBe(3)
      // 신뢰도가 낮은 벽(0.4) 하나와 미닫이문(0.3) 하나가 들어 있다. 앱의 종류별 기준(벽 0.7, 문·창 0.4)에서 둘 다 낮음이다.
      expect(draft.suggestions.items.filter((i) => (i.confidence ?? 1) <= 0.4).map((i) => i.kind).sort()).toEqual(['openings', 'walls'])
    })
  }

  it('같은 그림을 다시 인식하면 받아 둔 벽과 설비는 이미 있음으로 고르지 않는다', () => {
    const image = { width: 1200, height: 900 }
    const response = syntheticFloorplanResponse(image)
    const scene = sceneWith({ width: image.width, height: image.height, mmPerPixel: 10_000 / image.width })
    const first = draftFloorplan({ scene, levelId: LEVEL, response, image, calibrated: false, id: 'one' })
    const after = applySceneSuggestions(scene, first.suggestions, defaultSelection(scene, first)).scene
    const again = draftFloorplan({ scene: after, levelId: LEVEL, response, image, calibrated: true, id: 'two' })
    expect(again.existing).toContain('fixture-0')
    expect(defaultSelection(after, again).filter((id) => id.startsWith('wall-') || id.startsWith('fixture-'))).toEqual([])
  })
})
