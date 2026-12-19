import { describe, expect, it } from 'vitest'
import {
  computeSurfaceColors, deltaE2000, fillPolygon, hexToRgb, labToHex, labToSrgb, polygonArea, skipReasonText, srgbToLab,
  type PhotoRegions,
} from '../src/index.ts'
import { SAMPLE_ROOM, synthesizeRoomPhoto, type SyntheticPhotoOptions } from '../src/testing.ts'
import { robustLab } from '../src/colors.ts'
import { TARGET_DELTA_E, deltaToHex, naiveMean, rect, solid, surface } from './helpers.ts'

const colorsOf = (options: Partial<SyntheticPhotoOptions> = {}) => {
  const photo = synthesizeRoomPhoto({ ...SAMPLE_ROOM, ...options })
  return { photo, result: computeSurfaceColors({ imageId: 'p', pixels: photo.pixels, regions: photo.regions }) }
}

describe('색 변환', () => {
  it('sRGB를 Lab으로 바꾼다(D65)', () => {
    expect(srgbToLab(255, 255, 255)).toEqual({ l: 100, a: 0, b: 0 })
    expect(srgbToLab(0, 0, 0)).toEqual({ l: 0, a: 0, b: 0 })
    const red = srgbToLab(255, 0, 0)
    expect(red.l).toBeCloseTo(53.24, 1)
    expect(red.a).toBeCloseTo(80.09, 1)
    expect(red.b).toBeCloseTo(67.2, 1)
  })

  it('Lab에서 되돌린 색이 원래 8비트 색과 같다', () => {
    for (let r = 0; r < 256; r += 17) {
      for (let g = 0; g < 256; g += 17) {
        for (let b = 0; b < 256; b += 17) expect(labToSrgb(srgbToLab(r, g, b))).toEqual([r, g, b])
      }
    }
    expect(labToHex(srgbToLab(...hexToRgb('#B08A62')))).toBe('#b08a62')
  })

  it('색역 밖 Lab은 채널마다 잘라 낸다', () => {
    expect(labToSrgb({ l: 50, a: 120, b: -120 }).every((c) => c >= 0 && c <= 255)).toBe(true)
  })

  it('CIEDE2000이 표준 시험 값과 맞는다(Sharma 2005)', () => {
    const pairs: [number[], number[], number][] = [
      [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
      [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1.0],
      [[50, 2.5, 0], [73, 25, -18], 27.1492],
      [[50, 2.5, 0], [50, 0, -2.5], 4.3065],
      [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
      [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
    ]
    for (const [[l1, a1, b1], [l2, a2, b2], expected] of pairs) {
      expect(deltaE2000({ l: l1!, a: a1!, b: b1! }, { l: l2!, a: a2!, b: b2! })).toBeCloseTo(expected, 4)
    }
  })
})

describe('다각형 채우기', () => {
  const count = (polygon: { x: number; y: number }[], w = 10, h = 10) => {
    const seen = new Set<number>()
    const n = fillPolygon(polygon, w, h, (i) => seen.add(i))
    expect(seen.size).toBe(n)
    return seen
  }

  it('픽셀 가운데가 안에 든 픽셀만 고른다', () => {
    expect(count(rect(0, 0, 10, 10)).size).toBe(100)
    expect(count(rect(2, 3, 5, 7)).size).toBe(12)
    // 가운데(0.5)를 넘지 않는 가장자리는 들어가지 않는다
    expect(count(rect(0.6, 0.6, 2.4, 2.4)).size).toBe(1)
  })

  it('이미지 밖 부분은 잘라 낸다', () => {
    expect(count(rect(-100, -100, 5, 200)).size).toBe(50)
    expect(count(rect(20, 20, 30, 30)).size).toBe(0)
  })

  it('오목한 다각형과 꼭짓점이 행에 걸친 경우를 바르게 채운다', () => {
    // ㄷ자: 10×10에서 가운데 오른쪽 4×4를 판 모양
    const u = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 3 }, { x: 6, y: 3 }, { x: 6, y: 7 }, { x: 10, y: 7 }, { x: 10, y: 10 }, { x: 0, y: 10 }]
    const seen = count(u)
    expect(seen.size).toBe(84)
    expect(seen.has(5 * 10 + 8)).toBe(false)
    expect(polygonArea(u)).toBe(84)
    // 꼭짓점이 픽셀 가운데 높이에 놓인 마름모
    expect(count([{ x: 5, y: 0.5 }, { x: 9.5, y: 5.5 }, { x: 5, y: 9.5 }, { x: 0.5, y: 5.5 }]).size).toBe(41)
  })
})

describe('사진 한 장의 대표색 (M4-8 기준 1, 2)', () => {
  it('깨끗한 합성 사진에서 바닥·벽·천장 색이 정답색에 가깝다', () => {
    const { photo, result } = colorsOf()
    expect(result.skipped).toEqual([])
    expect(result.surfaces.map((s) => s.surface)).toEqual(['floor', 'wall', 'ceiling'])
    for (const s of result.surfaces) expect(deltaToHex(s.lab, photo.truth[s.surface])).toBeLessThan(TARGET_DELTA_E)
  })

  it.each<[string, Partial<SyntheticPhotoOptions>]>([
    ['그림자', { shadow: true }],
    ['강한 반사', { reflection: true }],
    ['빼지 않은 창 밖 하늘', { sky: true }],
    ['뺄 영역으로 짚은 가구', { furniture: true }],
    ['경계를 넘게 짚은 다각형', { sloppy: 4 }],
    ['모두 함께', { shadow: true, reflection: true, sky: true, furniture: true, sloppy: 3 }],
  ])('%s이(가) 섞여도 대표색이 크게 흔들리지 않는다', (_, options) => {
    const { photo, result } = colorsOf({ ...options, seed: 7 })
    expect(result.skipped).toEqual([])
    for (const s of result.surfaces) expect(deltaToHex(s.lab, photo.truth[s.surface])).toBeLessThan(TARGET_DELTA_E)
  })

  it('같은 방해 요소에서 단순 평균은 크게 흔들린다(방식이 의미 있는지 보는 기준선)', () => {
    const { photo, result } = colorsOf({ shadow: true, reflection: true, furniture: true, seed: 7 })
    const floorPolygon = photo.regions.surfaces.find((s) => s.surface === 'floor')!.polygon
    const mean = naiveMean(photo.pixels, floorPolygon)
    const floor = result.surfaces.find((s) => s.surface === 'floor')!
    expect(deltaToHex(mean, photo.truth.floor)).toBeGreaterThan(3 * deltaToHex(floor.lab, photo.truth.floor))
    expect(deltaToHex(mean, photo.truth.floor)).toBeGreaterThan(TARGET_DELTA_E * 2)
  })

  it('줄인 사진에서 받은 영역 좌표를 원래 사진 크기로 옮겨 돌려준다', () => {
    // 원래 사진 640×480, 서버가 160×120으로 줄여 보낸 영역, 색은 320×240으로 줄인 사본에서 잰다
    const original = synthesizeRoomPhoto({ ...SAMPLE_ROOM, width: 640, height: 480 })
    const sent = synthesizeRoomPhoto({ ...SAMPLE_ROOM, width: 160, height: 120 })
    const copy = synthesizeRoomPhoto({ ...SAMPLE_ROOM, width: 320, height: 240 })
    const result = computeSurfaceColors({
      imageId: 'p', pixels: copy.pixels, regions: sent.regions,
      regionsImage: { width: 160, height: 120 }, photo: { width: 640, height: 480 },
    })
    expect(result.image).toEqual({ width: 640, height: 480 })
    expect(result.surfaces).toHaveLength(3)
    for (const s of result.surfaces) expect(deltaToHex(s.lab, copy.truth[s.surface])).toBeLessThan(TARGET_DELTA_E)
    const originalPolygons = (surface: string) => original.regions.surfaces.filter((r) => r.surface === surface).map((r) => r.polygon)
    for (const s of result.surfaces) {
      expect(s.regions).toEqual(originalPolygons(s.surface))
      expect(s.region.every((p) => p.x <= 640 && p.y <= 480)).toBe(true)
    }
    expect(result.surfaces[0]!.region).toEqual(originalPolygons('floor')[0])
    // 건너뛴 면의 영역도 원래 사진 좌표다
    const skipped = computeSurfaceColors({
      imageId: 'p', pixels: copy.pixels, regions: { surfaces: [surface('ceiling', rect(-40, -30, -1, -1))], excludes: [] },
      regionsImage: { width: 160, height: 120 }, photo: { width: 640, height: 480 },
    }).skipped
    expect(skipped).toMatchObject([{ surface: 'ceiling', reason: 'outside', regions: [rect(-160, -120, -4, -4)] }])
  })

  it('크기를 주지 않으면 영역과 원래 사진 모두 픽셀 배열 크기로 본다', () => {
    const photo = synthesizeRoomPhoto({ ...SAMPLE_ROOM })
    const result = computeSurfaceColors({ imageId: 'p', pixels: photo.pixels, regions: photo.regions })
    expect(result.image).toEqual({ width: 320, height: 240 })
    expect(result.surfaces[0]!.region).toEqual(photo.regions.surfaces.find((s) => s.surface === 'floor')!.polygon)
  })

  it('픽셀이 많으면 고른 간격으로 뽑아도 같은 색에 가깝다', () => {
    const photo = synthesizeRoomPhoto({ ...SAMPLE_ROOM, shadow: true })
    const all = computeSurfaceColors({ imageId: 'p', pixels: photo.pixels, regions: photo.regions })
    const sampled = computeSurfaceColors({ imageId: 'p', pixels: photo.pixels, regions: photo.regions }, { maxSamples: 2000 })
    all.surfaces.forEach((s, i) => {
      expect(sampled.surfaces[i]!.pixels).toBe(s.pixels)
      expect(deltaE2000(sampled.surfaces[i]!.lab, s.lab)).toBeLessThan(1)
    })
  })

  /**
   * 밝기 한쪽 끝에 색조가 다른 픽셀이 절반 넘게 몰린 벽(뺄 영역에 넣지 않은 창 밖 하늘, 누런 그림자 등).
   * 자르지 않으면 a·b 중앙값이 그쪽으로 넘어간다. 그쪽 끝을 자르면 참 색이 과반이 된다.
   * 양쪽을 같은 비율로 자르면 반대쪽(참 색)도 같이 잘려 과반이 바뀌지 않으므로, 한쪽씩 켜서 각 자르기를 따로 본다.
   */
  const tinted = (side: 'bright' | 'dark') => {
    const pixels = solid(100, 100, [0, 0, 0])
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 100; x++) {
        // 52%는 섞인 색, 48%는 참 색(#b08a62 주변 밝기)
        const rgb = y < 52
          ? (side === 'bright' ? [160 + x % 10, 200 + x % 10, 240 + x % 10] : [50 + x % 10, 40 + x % 10, 10 + x % 10])
          : [176 + (x % 5) - 2, 138 + (x % 5) - 2, 98 + (x % 5) - 2]
        pixels.data.set([...rgb, 255], (y * 100 + x) * 4)
      }
    }
    return { imageId: 'p', pixels, regions: { surfaces: [surface('wall', rect(0, 0, 100, 100))], excludes: [] } }
  }

  it('밝은 쪽에 몰린 다른 색조(창 밖 하늘)는 밝은 쪽 자르기로 뺀다', () => {
    const input = tinted('bright')
    const wall = (options = {}) => computeSurfaceColors(input, options).surfaces[0]!
    // 기본 밝은 쪽 자르기만 켠 것과 모두 끈 것
    expect(deltaToHex(wall({ trimDark: 0 }).lab, '#b08a62')).toBeLessThan(TARGET_DELTA_E)
    expect(deltaToHex(wall({ trimDark: 0, trimBright: 0 }).lab, '#b08a62')).toBeGreaterThan(10)
  })

  it('어두운 쪽에 몰린 다른 색조(누런 그림자)는 어두운 쪽 자르기로 뺀다', () => {
    const input = tinted('dark')
    const wall = (options = {}) => computeSurfaceColors(input, options).surfaces[0]!
    // 기본 어두운 쪽 자르기만 켠 것과 모두 끈 것
    expect(deltaToHex(wall({ trimBright: 0 }).lab, '#b08a62')).toBeLessThan(TARGET_DELTA_E)
    expect(deltaToHex(wall({ trimDark: 0, trimBright: 0 }).lab, '#b08a62')).toBeGreaterThan(10)
  })

  it('짝수 개의 중앙값도 0.01 단위 값이라 여러 장 합칠 때 정수로 되돌려도 바뀌지 않는다', () => {
    // 가운데 두 값이 홀수만큼 차이 난다. 평균을 쓰면 0.005 단위가 되어 합친 값이 달라진다.
    const lab = robustLab(Int32Array.from([6000, 101, -203, 6001, 104, -200]), 0, 0)
    expect(lab).toEqual({ l: 60, a: 1.01, b: -2.03 })
    for (const v of [lab.l, lab.a, lab.b]) expect(Number.isInteger(Math.round(v * 100)) && Math.abs(v * 100 - Math.round(v * 100)) < 1e-9).toBe(true)
  })

  it('신뢰도는 그 면 다각형들의 confidence를 넓이로 가중한 평균이다', () => {
    const regions: PhotoRegions = {
      surfaces: [surface('wall', rect(0, 0, 30, 100), 1), surface('wall', rect(30, 0, 40, 100), 0.5)],
      excludes: [],
    }
    const result = computeSurfaceColors({ imageId: 'p', pixels: solid(100, 100, [200, 100, 50]), regions })
    expect(result.surfaces[0]).toMatchObject({ surface: 'wall', hex: '#c86432', confidence: 0.88, pixels: 4000, areaRatio: 0.4 })
  })

  it('두 면이 겹친 곳과 투명한 픽셀은 쓰지 않는다', () => {
    const pixels = solid(100, 100, [10, 10, 10])
    // 왼쪽 절반은 빨강, 오른쪽 절반은 반투명 파랑
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 100; x++) pixels.data.set(x < 50 ? [255, 0, 0, 255] : [0, 0, 255, 10], (y * 100 + x) * 4)
    }
    const regions: PhotoRegions = {
      surfaces: [surface('wall', rect(0, 0, 100, 100)), surface('floor', rect(0, 0, 30, 100))],
      excludes: [],
    }
    const result = computeSurfaceColors({ imageId: 'p', pixels, regions })
    const wall = result.surfaces.find((s) => s.surface === 'wall')!
    expect(wall).toMatchObject({ hex: '#ff0000', pixels: 2000 })
    expect(result.surfaces.find((s) => s.surface === 'floor')).toBeUndefined()
    expect(result.skipped).toMatchObject([{ surface: 'floor', reason: 'excluded', pixels: 0 }])
  })

  it('픽셀 배열의 길이가 크기와 맞지 않으면 오류다', () => {
    expect(() => computeSurfaceColors({ imageId: 'p', pixels: { data: new Uint8Array(10), width: 2, height: 2 }, regions: { surfaces: [], excludes: [] } }))
      .toThrow(/맞지 않는다/)
  })
})

describe('건너뛴 면 (M4-8 기준 4)', () => {
  const pixels = solid(200, 100, [120, 140, 160])

  it('이미지 밖 다각형은 outside로 건너뛰고 다른 면은 계산한다', () => {
    const regions: PhotoRegions = {
      surfaces: [surface('ceiling', rect(-500, -300, -10, -10)), surface('floor', rect(0, 50, 200, 100))],
      excludes: [],
    }
    const result = computeSurfaceColors({ imageId: 'p', pixels, regions })
    expect(result.surfaces.map((s) => s.surface)).toEqual(['floor'])
    expect(result.skipped).toEqual([{ surface: 'ceiling', reason: 'outside', pixels: 0, regions: [regions.surfaces[0]!.polygon] }])
    expect(skipReasonText('outside')).toContain('사진 밖')
  })

  it('대부분이 밖이고 안쪽 조각만 작게 걸치면 outside다', () => {
    const regions: PhotoRegions = { surfaces: [surface('wall', rect(-1000, -1000, 3, 3))], excludes: [] }
    expect(computeSurfaceColors({ imageId: 'p', pixels, regions }).skipped).toMatchObject([{ surface: 'wall', reason: 'outside', pixels: 9 }])
  })

  it('조금 밖으로 나간 다각형은 안쪽 부분으로 계산한다', () => {
    const regions: PhotoRegions = { surfaces: [surface('floor', rect(-20, 60, 220, 130))], excludes: [] }
    const result = computeSurfaceColors({ imageId: 'p', pixels, regions })
    expect(result.surfaces[0]).toMatchObject({ surface: 'floor', hex: '#788ca0', pixels: 8000 })
  })

  it('넓이가 너무 작으면 too-small, 뺄 영역 때문에 남은 것이 적으면 excluded다', () => {
    const regions: PhotoRegions = {
      surfaces: [surface('ceiling', rect(0, 0, 10, 10)), surface('wall', rect(0, 20, 200, 60))],
      excludes: [{ kind: 'furniture', polygon: rect(0, 20, 199, 60) }],
    }
    const result = computeSurfaceColors({ imageId: 'p', pixels, regions })
    expect(result.surfaces).toEqual([])
    expect(result.skipped.map((s) => [s.surface, s.reason, s.pixels])).toEqual([['wall', 'excluded', 40], ['ceiling', 'too-small', 100]])
  })

  it('최소 넓이는 픽셀 수와 이미지 넓이 비율 중 큰 쪽이다', () => {
    const regions: PhotoRegions = { surfaces: [surface('floor', rect(0, 0, 20, 20))], excludes: [] }
    expect(computeSurfaceColors({ imageId: 'p', pixels, regions }).surfaces).toHaveLength(1)
    expect(computeSurfaceColors({ imageId: 'p', pixels, regions }, { minPixels: 401 }).skipped).toHaveLength(1)
    expect(computeSurfaceColors({ imageId: 'p', pixels, regions }, { minPixels: 1, minAreaRatio: 0.03 }).skipped).toHaveLength(1)
  })
})
