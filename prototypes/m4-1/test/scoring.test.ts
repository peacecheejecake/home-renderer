// 채점 함수를 일부러 틀린 초안·응답으로 확인한다. 기대값은 손으로 센 값이다.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  addEntity, applyChanges, computeSurfaceColors, deltaE2000, emptyScene, hexToRgb, srgbToLab, synthesizeRoomPhoto, type Scene,
} from '../src/product.ts'
import { floorplanTruthSchema, scoreDraft } from '../src/score/floorplan.ts'
import { scorePhoto } from '../src/score/photo.ts'
import { screenshotTruthSchema, scoreScreenshots } from '../src/score/screenshot.ts'

/** 9000×6000 집: 벽 6, 문·창 3, 방 3, 설비 1 (eval.test.ts의 정답과 같다) */
function truthScene(): Scene {
  let s = emptyScene()
  const put = (kind: any, e: any) => { s = applyChanges(s, addEntity(s, kind, e)) }
  put('levels', { id: 'L', name: '1층', elevation: 0, ceilingHeight: 2400 })
  const doc = { start: { source: 'document' }, end: { source: 'document' } }
  const wall = (id: string, a: [number, number], b: [number, number], t: number, provenance?: object) =>
    put('walls', { id, levelId: 'L', start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: t, ...(provenance && { provenance }) })
  wall('top', [0, 0], [9000, 0], 200, doc)
  wall('right', [9000, 0], [9000, 6000], 200, doc)
  wall('bottom', [9000, 6000], [0, 6000], 200, doc)
  wall('left', [0, 6000], [0, 0], 200, doc)
  wall('mid', [5000, 0], [5000, 6000], 120)
  wall('split', [5000, 3000], [9000, 3000], 120)
  put('openings', { id: 'd1', position: { wallId: 'mid', x: 5000, y: 1500 }, kind: 'door', width: 900, height: 2100, sillHeight: 0 })
  put('openings', { id: 'w1', position: { wallId: 'top', x: 2500, y: 0 }, kind: 'window', width: 1500, height: 1200, sillHeight: 900 })
  put('openings', { id: 's1', position: { wallId: 'split', x: 6200, y: 3000 }, kind: 'sliding-door', width: 800, height: 2100, sillHeight: 0 })
  put('rooms', { id: 'r1', levelId: 'L', name: '거실', type: 'living', anchor: { x: 2500, y: 3000 } })
  put('rooms', { id: 'r2', levelId: 'L', name: '침실', type: 'bedroom', anchor: { x: 7000, y: 1500 } })
  put('rooms', { id: 'r3', levelId: 'L', name: '욕실', type: 'bathroom', anchor: { x: 7000, y: 4500 } })
  put('fixtures', { id: 'f1', levelId: 'L', name: '변기', kind: 'toilet', position: { x: 8400, y: 5500, elevation: 0 }, rotation: 0, size: { width: 400, depth: 600, height: 400 } })
  return s
}

const P = (x: number, y: number) => ({ x, y })
const add = (kind: string, entity: object) => ({ type: 'add', kind, entity })

/**
 * 일부러 틀린 초안(draftFloorplan 결과 모양)
 * - 벽: top을 200mm 아래로(150 실패, 300 성공), right·bottom·left·mid 맞음, split 없음, 없는 벽 하나 더
 * - 문·창: 문 자리에 창(무리 틀림), 창 맞음, 미닫이 자리에 통로(같은 문 무리라 맞음)
 * - 방: 거실 맞음, 침실을 '안방'으로(이름 틀림, 종류 맞음), 욕실 종류를 utility로(종류 틀림)
 * - 설비: 변기 맞음, 없는 세면대 하나 더
 * - 치수: 읽은 값 9000, 5000, 4000, 6000, 8500. 계산한 값 3000. 축척 10.5(정답 10)
 */
function wrongDraft() {
  return {
    scale: { status: 'suggested', suggested: 10.5, mmPerPixel: 10.5 },
    dimensions: [
      ...[9000, 5000, 4000, 6000, 8500].map((v, i) => ({ id: `d${i}`, text: String(v), valueMm: v, source: 'ai', status: 'used', confidence: 1 })),
      { id: 'c', text: '', valueMm: 3000, source: 'document', status: 'other', confidence: 1 },
    ],
    suggestions: {
      id: 's',
      items: [
        add('walls', { start: P(0, 200), end: P(9000, 200) }),
        add('walls', { start: P(9000, 0), end: P(9000, 6000) }),
        add('walls', { start: P(0, 6000), end: P(9000, 6000) }),
        add('walls', { start: P(0, 0), end: P(0, 6000) }),
        add('walls', { start: P(5000, 0), end: P(5000, 6000) }),
        add('walls', { start: P(1000, 1000), end: P(2000, 1000) }),
        add('openings', { kind: 'window', position: { wallId: '', x: 5000, y: 1500 } }),
        add('openings', { kind: 'window', position: { wallId: '', x: 2500, y: 0 } }),
        add('openings', { kind: 'passage', position: { wallId: '', x: 6200, y: 3000 } }),
        add('rooms', { name: '거실', type: 'living', anchor: P(2500, 3000) }),
        add('rooms', { name: '안방', type: 'bedroom', anchor: P(7000, 1500) }),
        add('rooms', { name: '욕실', type: 'utility', anchor: P(7000, 4500) }),
        add('fixtures', { kind: 'toilet', position: { x: 8400, y: 5500, elevation: 0 } }),
        add('fixtures', { kind: 'washbasin', position: { x: 1000, y: 5000, elevation: 0 } }),
      ],
    },
  } as never
}

describe('평면도 채점', () => {
  const truth = floorplanTruthSchema.parse({
    scene: 'x', levelId: 'L',
    registration: [{ plan: P(0, 0), pixel: P(0, 0) }, { plan: P(10, 0), pixel: P(1, 0) }],
    dimensions: [{ valueMm: 9000 }, { valueMm: 5000 }, { valueMm: 4000 }, { valueMm: 6000 }, { valueMm: 9000 }, { valueMm: 3000, hidden: true }],
  })
  const s = scoreDraft(wrongDraft(), truthScene(), truth, 10)

  test('축척 오차는 백분율이다', () => assert.equal(s.scale.errorPct, 5))

  test('벽: 200mm 어긋난 벽은 150에서 빠지고 300에서 맞는다. 없는 벽은 정밀도를 낮춘다', () => {
    assert.deepEqual(s.walls['150'], { recall: 4 / 6, precision: 4 / 6 })
    assert.deepEqual(s.walls['300'], { recall: 5 / 6, precision: 5 / 6 })
    assert.equal(s.walls.documentedRecall150, 3 / 4)
    assert.equal(s.walls.truth, 6)
    assert.equal(s.walls.draft, 6)
  })

  test('문·창: 무리(문·창)가 틀리면 맞힌 것이 아니다', () => {
    assert.deepEqual({ recall: s.openings.recall, precision: s.openings.precision }, { recall: 2 / 3, precision: 2 / 3 })
  })

  test('치수: 읽은 값은 다중집합으로, 가려진 값은 계산한 값으로 맞춘다', () => {
    assert.deepEqual(s.dimensions, { readRecall: 4 / 5, readPrecision: 4 / 5, hiddenComputed: 1 })
  })

  test('방: 이름과 종류를 따로 센다', () => {
    assert.deepEqual(s.rooms, { found: 1, nameAccuracy: 2 / 3, typeAccuracy: 2 / 3 })
  })

  test('설비: 없는 설비는 정밀도를 낮춘다', () => assert.deepEqual(s.fixtures, { recall: 1, precision: 1 / 2 }))

  test('고칠 수 / 정답 요소 수', () => {
    // 벽 (6-4)+(6-4)=4, 문·창 (3-2)+(3-2)=2, 방 종류 1 + 이름 1 = 2, 설비 0+(2-1)=1 → 9 / (6+3+3+1)
    assert.equal(s.editRatio, 9 / 13)
  })
})

describe('스크린샷 채점', () => {
  const dim = (image: number, value: number, unit: string | null, axis: string, scope: string, option: string | null = null) =>
    ({ image, text: `${value}${unit ?? ''}`, value, unit, axis, scope, label: scope === 'part' ? '내부 칸' : null, option, confidence: 0.9 })
  const product = (key: string, name: string, category: string, dimensions: object[], options: object[] = []) =>
    ({ key, name, category, brand: null, price: null, color: null, options, dimensions, confidence: 0.9 })
  // 장 0: 식탁(폭 맞음, 깊이 틀림, 높이 없음), 장 1·2: 수납장(부분 치수만인데 폭을 전체로 제안), 장 3: 옵션별 폭
  const reading = {
    version: 1,
    images: [0, 1, 2, 3].map(() => ({ width: 1000, height: 2000 })),
    screenshots: [
      { image: 0, product: 'a', box: null }, { image: 1, product: 'b', box: null }, { image: 2, product: 'b', box: null }, { image: 3, product: 'c', box: null },
    ],
    products: [
      product('a', '식탁', 'table', [dim(0, 1200, 'mm', 'width', 'overall'), dim(0, 600, 'mm', 'depth', 'overall')]),
      product('b', '수납장', 'cabinet', [dim(1, 400, 'mm', 'width', 'overall'), dim(2, 300, 'mm', 'height', 'part')]),
      product('c', '아일랜드', 'table', [dim(3, 1200, 'mm', 'width', 'overall', '1200'), dim(3, 1500, 'mm', 'width', 'overall', '1500')],
        [{ name: '사이즈', values: ['1200', '1500'] }]),
    ],
  } as never

  test('축마다 맞음·틀림·없음을 나누고, 부분 치수만 있는 상품의 전체 치수 제안을 센다', () => {
    const truth = screenshotTruthSchema.parse({
      products: [
        { images: [0], width: 1200, depth: 650, height: 750 },
        { images: [1, 2], partialOnly: true, width: null, depth: null, height: null },
        { images: [3], options: [{ axis: 'width', values: [1200, 1500] }, { axis: 'height', values: [700, 750] }] },
      ],
    })
    const s = scoreScreenshots(reading, truth)
    assert.equal(s.groupingExact, true)
    assert.equal(s.groupingPairAccuracy, 1)
    const byKey = Object.fromEntries(s.axes.map((a) => [`${a.product}.${a.axis}`, a.outcome]))
    assert.deepEqual(byKey, {
      '0.width': 'correct', '0.depth': 'wrong', '0.height': 'missing',
      '1.width': 'wrong', '1.depth': 'correct', '1.height': 'correct',
    })
    assert.equal(s.partialAsOverall, 1)
    assert.equal(s.optionAccuracy, 1 / 2)
  })

  test('묶음이 정답과 다르면 쌍 일치율이 내려간다', () => {
    const truth = screenshotTruthSchema.parse({ products: [{ images: [0, 1] }, { images: [2] }, { images: [3] }] })
    const s = scoreScreenshots(reading, truth)
    assert.equal(s.groupingExact, false)
    // 쌍 6개 중 (0,1)과 (1,2)가 어긋난다
    assert.equal(s.groupingPairAccuracy, 4 / 6)
  })
})

describe('사진 채점', () => {
  test('ΔE2000은 계산한 색과 정답 색의 차이다', () => {
    const photo = synthesizeRoomPhoto({ floor: '#b08a62', wall: '#e6dccb', ceiling: '#f4f2ee', noise: 0 })
    const colors = computeSurfaceColors({ imageId: 'p', pixels: photo.pixels, regions: photo.regions })
    const lab = (h: string) => { const [r, g, b] = hexToRgb(h); return srgbToLab(r, g, b) }
    const s = scorePhoto(colors, { floor: '#808080', wall: '#e6dccb', ceiling: null })
    const want = deltaE2000(lab('#808080'), colors.surfaces.find((x) => x.surface === 'floor')!.lab)
    assert.ok(want > 15)
    assert.equal(s.deltaE.floor, Math.round(want * 100) / 100)
    assert.ok(s.deltaE.wall! < 1)
    assert.equal(s.deltaE.ceiling, null)
  })
})
