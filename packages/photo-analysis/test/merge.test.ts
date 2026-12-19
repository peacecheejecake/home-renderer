import { describe, expect, it } from 'vitest'
import { applyChanges, createSceneSuggestions, reviewSceneSuggestions, updateEntity } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { computeSurfaceColors, mergeSurfaceColors, roomColorDrafts, weightedMedian, type PhotoColors } from '../src/index.ts'
import { SAMPLE_ROOM, synthesizeRoomPhoto, type SyntheticPhotoOptions } from '../src/testing.ts'
import { TARGET_DELTA_E, deltaToHex, rect, solid, surface } from './helpers.ts'

const analyze = (imageId: string, options: Partial<SyntheticPhotoOptions> = {}): PhotoColors => {
  const photo = synthesizeRoomPhoto({ ...SAMPLE_ROOM, ...options })
  return computeSurfaceColors({ imageId, pixels: photo.pixels, regions: photo.regions })
}

describe('넓이로 가중한 중앙값', () => {
  it('누적 가중치가 절반을 넘는 값이다', () => {
    expect(weightedMedian([10], [1])).toBe(10)
    expect(weightedMedian([30, 10, 20], [1, 1, 1])).toBe(20)
    expect(weightedMedian([10, 20, 30], [0.1, 0.1, 0.9])).toBe(30)
    expect(weightedMedian([10, 20, 30], [0.4, 0.3, 0.3])).toBe(20)
  })

  it('정확히 절반에서 끝나면 다음 값과의 평균이다', () => {
    expect(weightedMedian([10, 20], [0.5, 0.5])).toBe(15)
    expect(weightedMedian([40, 10, 20, 30], [1, 1, 1, 1])).toBe(25)
  })
})

describe('여러 장 합치기 (M4-8 기준 3, PH-5)', () => {
  it('한 장이면 그 사진의 값과 같다', () => {
    const one = analyze('a')
    const merged = mergeSurfaceColors([one])
    for (const s of one.surfaces) {
      expect(merged.surfaces[s.surface]).toMatchObject({ lab: s.lab, hex: s.hex, confidence: s.confidence, spread: 0, inconsistent: false })
      expect(merged.surfaces[s.surface]!.evidence).toEqual({ imageId: 'a', image: one.image, region: s.region })
    }
  })

  it('비슷한 사진 여러 장은 정답색에 가깝고 신뢰도를 낮추지 않는다', () => {
    const merged = mergeSurfaceColors([analyze('a', { seed: 1 }), analyze('b', { seed: 2, shadow: true }), analyze('c', { seed: 3, furniture: true })])
    for (const surface of ['floor', 'wall', 'ceiling'] as const) {
      const m = merged.surfaces[surface]!
      expect(deltaToHex(m.lab, SAMPLE_ROOM[surface])).toBeLessThan(TARGET_DELTA_E)
      expect(m.inconsistent).toBe(false)
      expect(m.photos).toHaveLength(3)
    }
    expect(merged.surfaces.floor!.confidence).toBe(0.95)
  })

  it('사진 사이 색 차이가 크면 신뢰도를 낮추고 사진별 값을 돌려준다', () => {
    const bright = analyze('bright')
    const dim = analyze('dim', { exposure: 0.55 })
    const merged = mergeSurfaceColors([dim, bright])
    const floor = merged.surfaces.floor!
    expect(floor.inconsistent).toBe(true)
    expect(floor.spread).toBeGreaterThan(10)
    expect(floor.confidence).toBeLessThan(0.95 * 0.6)
    expect(floor.photos.map((p) => p.imageId).sort()).toEqual(['bright', 'dim'])
    const dimFloor = floor.photos.find((p) => p.imageId === 'dim')!
    expect(dimFloor.hex).toBe(dim.surfaces.find((s) => s.surface === 'floor')!.hex)
    expect(dimFloor.deltaE).toBeGreaterThan(5)
    expect(floor.spread).toBeGreaterThanOrEqual(dimFloor.deltaE)
  })

  it('넓게 찍힌 사진의 색을 따르고 그 사진을 근거로 보인다', () => {
    const regions = (w: number) => ({ surfaces: [surface('wall', rect(0, 0, w, 100), 0.8)], excludes: [] })
    const wide = computeSurfaceColors({ imageId: 'wide', pixels: solid(100, 100, [200, 200, 200]), regions: regions(80) })
    const narrow = computeSurfaceColors({ imageId: 'narrow', pixels: solid(100, 100, [180, 180, 180]), regions: regions(10) })
    const merged = mergeSurfaceColors([narrow, wide])
    expect(merged.surfaces.wall).toMatchObject({ hex: '#c8c8c8', evidence: { imageId: 'wide' } })
    expect(merged.surfaces.wall!.photos.map((p) => [p.imageId, p.weight])).toEqual([['wide', 0.8], ['narrow', 0.1]])
  })

  it('건너뛴 면은 사진과 이유를 모으고, 다른 사진에서 계산한 면은 그대로 합친다', () => {
    const a = computeSurfaceColors({
      imageId: 'a', pixels: solid(100, 100, [90, 90, 90]),
      regions: { surfaces: [surface('ceiling', rect(-50, -50, -1, -1)), surface('floor', rect(0, 0, 100, 100))], excludes: [] },
    })
    const b = computeSurfaceColors({
      imageId: 'b', pixels: solid(100, 100, [250, 250, 250]),
      regions: { surfaces: [surface('ceiling', rect(0, 0, 100, 50))], excludes: [] },
    })
    const merged = mergeSurfaceColors([a, b])
    expect(merged.skipped).toEqual([{ imageId: 'a', surface: 'ceiling', reason: 'outside' }])
    expect(merged.surfaces.ceiling).toMatchObject({ hex: '#fafafa', evidence: { imageId: 'b' } })
    expect(merged.surfaces.floor).toMatchObject({ hex: '#5a5a5a' })
    expect(merged.surfaces.wall).toBeUndefined()
  })
})

describe('방 색 제안', () => {
  const merged = mergeSurfaceColors([analyze('photo-1')])

  it('방의 바닥·벽·천장 색 필드에 대한 제안 항목을 만든다', () => {
    const drafts = roomColorDrafts('room-living', merged)
    expect(drafts.map((d) => d.type === 'update' && [d.field, d.value])).toEqual([
      ['floorColor', merged.surfaces.floor!.hex], ['wallColor', merged.surfaces.wall!.hex], ['ceilingColor', merged.surfaces.ceiling!.hex],
    ])
    expect(drafts[0]).toMatchObject({ kind: 'rooms', target: 'room-living', source: 'ai', evidence: { imageId: 'photo-1' } })
  })

  it('사용자가 정한 색은 고르지 않은 상태, 빈 색은 고른 상태로 보인다', () => {
    const scene = applyChanges(homeScene, updateEntity(homeScene, 'rooms', 'room-living', { wallColor: '#123456' }))
    const suggestions = createSceneSuggestions(scene, { id: 'photo-job', items: roomColorDrafts('room-living', merged) })
    const review = reviewSceneSuggestions(scene, suggestions)
    expect(review.map((r) => [r.item.type === 'update' && r.item.field, r.selected, r.userValue])).toEqual([
      ['floorColor', true, false], ['wallColor', false, true], ['ceilingColor', true, false],
    ])
  })

  it('줄인 사진 좌표로 받은 영역도 근거는 원래 사진 좌표로 들어간다', () => {
    const sent = synthesizeRoomPhoto({ ...SAMPLE_ROOM, width: 160, height: 120 })
    const original = synthesizeRoomPhoto({ ...SAMPLE_ROOM, width: 640, height: 480 })
    const colors = computeSurfaceColors({
      imageId: 'photo-1', pixels: original.pixels, regions: sent.regions, regionsImage: { width: 160, height: 120 },
    })
    const room = mergeSurfaceColors([colors])
    expect(room.surfaces.floor!.evidence.image).toEqual({ width: 640, height: 480 })
    const floor = roomColorDrafts('room-living', room)[0]!
    expect(floor.evidence?.region).toEqual(original.regions.surfaces.find((r) => r.surface === 'floor')!.polygon)
  })

  it('계산한 면이 없으면 항목도 없다', () => {
    expect(roomColorDrafts('room-living', { surfaces: {}, skipped: [] })).toEqual([])
  })
})
