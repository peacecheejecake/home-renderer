import { readFileSync } from 'node:fs'
import {
  addEntity, applyChanges, applySceneSuggestions, emptyScene, type Scene, type Underlay,
} from '@home-renderer/scene-core'
import { floorplanRequestSpec, type FloorplanResponse, type ImageSize } from '../../src/recognition/index.ts'

export const LEVEL = 'level-1'

/** 층 하나와 배경이 있는 장면. 배경 이미지는 1200×900 픽셀이다. */
export function sceneWith(underlay: Partial<Underlay> = {}): Scene {
  const scene = emptyScene()
  return applyChanges(scene, addEntity(scene, 'levels', {
    id: LEVEL, name: '1층', elevation: 0, ceilingHeight: 2400,
    underlay: { imageId: 'plan', width: 1200, height: 900, position: { x: 0, y: 0 }, mmPerPixel: 10_000 / 1200, ...underlay },
  }))
}

export interface Recording {
  drawing: string
  image: ImageSize
  response: FloorplanResponse
}

/** 직접 만든 도면의 기록 응답. 실제 인식기와 같은 검사를 거친다. */
export function recording(name: 'clean' | 'occluded' | 'scribbled'): Recording {
  const raw = JSON.parse(readFileSync(new URL(`../fixtures/recognition/${name}.json`, import.meta.url), 'utf8')) as Recording
  const parsed = floorplanRequestSpec.parse(raw.response, raw.image)
  if (!parsed.ok) throw new Error(parsed.problems.join('\n'))
  return { ...raw, response: parsed.value }
}

/** 모든 제안을 고른 채 적용한 장면 */
export const applyAll = (scene: Scene, suggestions: Parameters<typeof applySceneSuggestions>[1]) =>
  applySceneSuggestions(scene, suggestions, suggestions.items.map((i) => i.id))
