import { readFileSync } from 'node:fs'
import {
  addEntity, applyChanges, applySceneSuggestions, emptyScene, type Room, type Scene, type Underlay,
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

/** 직접 만든 도면 3종의 정답 집. 실제 축척 10mm/픽셀, 바깥 벽 200mm, 안 벽 120mm, 방 6개 */
export const ROOMS: { name: string; type: Room['type']; rect: [number, number, number, number]; walls: [number, number, number, number] }[] = [
  // rect: 중심선 기준 x1, x2, y1, y2(픽셀), walls: 왼쪽, 오른쪽, 위, 아래 벽 두께(mm)
  { name: '안방', type: 'bedroom', rect: [100, 380, 100, 400], walls: [200, 120, 200, 120] },
  { name: '드레스 룸', type: 'dressing', rect: [380, 520, 100, 400], walls: [120, 120, 200, 120] },
  { name: '침실1', type: 'bedroom', rect: [100, 520, 400, 700], walls: [200, 120, 120, 200] },
  { name: '거실', type: 'living', rect: [520, 1000, 100, 430], walls: [120, 200, 200, 120] },
  { name: '욕실 2', type: 'bathroom', rect: [520, 760, 430, 700], walls: [120, 120, 120, 200] },
  { name: '주방', type: 'kitchen', rect: [760, 1000, 430, 700], walls: [120, 200, 120, 200] },
]
/** 방 안쪽 넓이(mm²). 벽 두께 절반씩을 뺀다 */
export const innerArea = ({ rect: [x1, x2, y1, y2], walls: [l, r, t, b] }: (typeof ROOMS)[number]) =>
  ((x2 - x1) * 10 - (l + r) / 2) * ((y2 - y1) * 10 - (t + b) / 2)
