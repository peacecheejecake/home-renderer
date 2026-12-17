import { DEFAULT_EYE_HEIGHT } from '@home-renderer/renderer-3d'
import { applyChanges, faceContains, roomRegions, viewDirection } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { expect, test } from 'vitest'
import { guideSteps, needsScale, placeUnderlay } from '../src/state/guide.ts'
import { blankScene } from '../src/state/homes.ts'
import { readSettings } from '../src/state/settings.ts'
import { EYE_HEIGHT, walkStart } from '../src/state/walk.ts'

const next = (...args: Parameters<typeof guideSteps>) => guideSteps(...args).find((s) => !s.done)?.step

test('빈 집은 평면도부터, 그림을 깔면 축척부터 안내하고 축척을 맞추면 벽으로 넘어간다', () => {
  const blank = blankScene()
  const levelId = Object.keys(blank.levels)[0]!
  expect(next(blank, levelId, false)).toBe('upload')
  expect(guideSteps(blank, levelId, false).map((s) => s.step)).not.toContain('scale')
  const placed = applyChanges(blank, placeUnderlay(blank, levelId, { imageId: 'a', width: 777, height: 500 }))
  expect(next(placed, levelId, false)).toBe('scale')
  const underlay = { ...placed.levels[levelId]!.underlay!, mmPerPixel: 9 }
  expect(needsScale(underlay)).toBe(false)
  const scaled = { ...placed, levels: { [levelId]: { ...placed.levels[levelId]!, underlay } } }
  expect(next(scaled, levelId, false)).toBe('walls')
})

test('완성된 집은 걸어 보기만 남고, 걸어 보면 안내가 끝난다', () => {
  const levelId = Object.keys(homeScene.levels)[0]!
  expect(next(homeScene, levelId, false)).toBe('walk')
  expect(next(homeScene, levelId, true)).toBeUndefined()
})

test('걷기는 고른 방이나 가장 넓은 방 안에서 그 방의 먼 모서리를 보며 시작한다', () => {
  const levelId = Object.keys(homeScene.levels)[0]!
  const { regions } = roomRegions(homeScene, levelId)
  for (const [id, face] of regions) {
    const view = walkStart(homeScene, levelId, { kind: 'rooms', id })!
    expect(faceContains(face!, view.position)).toBe(true)
    const d = viewDirection(view)
    const ahead = { x: view.position.x + d.x * 300, y: view.position.y + d.y * 300 }
    expect(faceContains(face!, ahead)).toBe(true)
  }
  const largest = [...regions.values()].sort((a, b) => b!.area - a!.area)[0]!
  expect(faceContains(largest, walkStart(homeScene, levelId, null)!.position)).toBe(true)
  expect(walkStart(blankScene(), levelId, null)).toBeNull()
})

test.each([null, '', '깨진 값', 'null', '[]', '{"snap":1,"underlayOpacity":"1","guide":null}', '{"underlayOpacity":9}'])('읽을 수 없는 설정 %s은 쓸 수 있는 값으로 바뀐다', (text) => {
  expect(readSettings(text)).toEqual({ snap: true, underlayOpacity: 0.5, guide: true, walked: false })
})

test('걷기 시작 눈높이가 3D 화면의 기본 눈높이와 같다', () => expect(EYE_HEIGHT).toBe(DEFAULT_EYE_HEIGHT))
