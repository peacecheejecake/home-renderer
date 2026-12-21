import {
  addEntity, applyChanges, applySceneSuggestions, emptyScene, moveLine, roomRegions, updateEntity, validateScene, type Scene,
} from '@home-renderer/scene-core'
import { FLOORPLAN_RESPONSE_VERSION, type FloorplanResponse } from '@home-renderer/floorplan/recognition'
import { syntheticFloorplanResponse } from '@home-renderer/floorplan/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { floorplanFeature, floorplanSuggestionSet, isCalibrated, SCALE_WARNING, type FloorplanDetails } from '../src/state/ai/floorplan.ts'
import { AI_FEATURE_VIEWS } from '../src/state/ai/features.ts'
import type { AiRequest } from '../src/state/ai/jobs.ts'
import {
  applySuggestions, loadSuggestions, missingRequired, saveSuggestions, splitChanges, suggestionRows, valueText, LIVE_BATCH_BYTES,
  type SavedSuggestions,
} from '../src/state/ai/suggestions.ts'
import { LOW_CONFIDENCE, LOW_CONFIDENCE_BY_KIND, alwaysReview, isLowConfidence, uncertainEmphasis } from '../src/state/ai/uncertain.ts'
import { placeUnderlay } from '../src/state/guide.ts'

const LEVEL = 'level-1'
const IMAGE = { width: 1200, height: 900 }
const IMAGE_ID = 'a'.repeat(64)

/** 층 하나에 1200×900 평면도 그림을 깐(축척을 맞추지 않은) 장면 */
function sceneWithPlan(imageId = IMAGE_ID): Scene {
  let scene = emptyScene()
  scene = applyChanges(scene, addEntity(scene, 'levels', { id: LEVEL, name: '1층', elevation: 0, ceilingHeight: 2400 }))
  return applyChanges(scene, placeUnderlay(scene, LEVEL, { imageId, ...IMAGE }))
}

const request = (imageId = IMAGE_ID): AiRequest => ({ feature: 'FLOORPLAN', home: { kind: 'local', homeId: 'h' }, images: [imageId] })
/** 서버가 줄여 보낸 크기(600×450)로 답한 결과 */
const result = (response: FloorplanResponse = syntheticFloorplanResponse({ width: 600, height: 450 })) => ({
  version: FLOORPLAN_RESPONSE_VERSION, image: { width: 600, height: 450 }, original: IMAGE, hash: IMAGE_ID, response,
})
const open = (scene: Scene, raw: unknown = result(), req: AiRequest | null = request()): SavedSuggestions =>
  ({ jobId: 'job', applied: [], ...floorplanSuggestionSet(raw, { scene, jobId: 'job', request: req }) })
const chosen = (scene: Scene, saved: SavedSuggestions) => suggestionRows(scene, saved).filter((r) => r.selected).map((r) => r.item.id)

beforeEach(() => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k),
  })
})

describe('평면도 인식 결과를 제안으로(M4-7 기준 1~3)', () => {
  it('앱 기능 표에 있고, 줄여 보낸 좌표를 배경 크기로 늘려 축척과 초안을 제안한다', () => {
    expect(AI_FEATURE_VIEWS.FLOORPLAN).toBe(floorplanFeature)
    const scene = sceneWithPlan()
    const saved = open(scene)
    const details = saved.details as FloorplanDetails
    expect(details.levelId).toBe(LEVEL)
    expect(details.scale.status).toBe('suggested')
    // 9000mm 집이 짧은 변(900픽셀)의 80%에 그려졌다: 9000 / 720 = 12.5mm/픽셀
    expect(details.scale.mmPerPixel).toBeCloseTo(12.5, 1)
    expect(details.dimensions.filter((d) => d.status === 'used')).toHaveLength(4)
    expect(saved.required).toEqual([{ id: 'scale', warning: SCALE_WARNING }])
    expect(saved.unselected).toEqual([])
    // 평면도 그림 제안은 축척으로 보인다.
    const scale = saved.suggestions.items.find((i) => i.id === 'scale')!
    expect(valueText(scale.type === 'update' && scale.value)).toMatch(/^축척 12\.\d+mm\/픽셀$/)
    // 기본 선택만 적용해도 방 세 개가 계산된다.
    const applied = applySuggestions(scene, saved, chosen(scene, saved)).result
    expect(applied.skipped).toEqual([])
    expect(roomRegions(applied.scene, LEVEL).regions.size).toBe(3)
    expect(validateScene(applied.scene).filter((i) => i.severity === 'error')).toEqual([])
  })

  it('축척을 빼고 다른 것을 고르면 경고한다. 아무것도 고르지 않았거나 축척을 고르면 경고하지 않는다', () => {
    const scene = sceneWithPlan()
    const saved = open(scene)
    const rows = suggestionRows(scene, saved)
    const all = new Set(chosen(scene, saved))
    expect(missingRequired(saved, rows, all)).toEqual([])
    const withoutScale = new Set([...all].filter((id) => id !== 'scale'))
    expect(missingRequired(saved, rows, withoutScale)).toEqual([SCALE_WARNING])
    expect(missingRequired(saved, rows, new Set())).toEqual([])
  })

  it('저장했다가 다시 읽어도 기본 선택 제외, 경고, 평면도 내용이 남는다', () => {
    const scene = sceneWithPlan()
    const saved = open(scene)
    saveSuggestions(saved, 'device')
    expect(loadSuggestions('job', 'device')).toEqual(saved)
  })

  it('사용자가 맞춘 축척이 있으면 그것을 쓰고 비교만 보인다. 앞선 인식의 축척 제안을 받은 것도 맞춘 것으로 본다', () => {
    const plain = sceneWithPlan()
    expect(isCalibrated(plain.levels[LEVEL]!)).toBe(false)
    const underlay = plain.levels[LEVEL]!.underlay!
    const calibrated = applyChanges(plain, updateEntity(plain, 'levels', LEVEL, { underlay: { ...underlay, mmPerPixel: 12 } }))
    expect(isCalibrated(calibrated.levels[LEVEL]!)).toBe(true)
    const saved = open(calibrated)
    expect((saved.details as FloorplanDetails).scale).toMatchObject({ status: 'calibrated', mmPerPixel: 12 })
    expect(saved.suggestions.items.some((i) => i.id === 'scale')).toBe(false)
    expect(saved.required).toEqual([])
    expect((saved.details as FloorplanDetails).notices.map((n) => n.code)).toContain('SCALE_DIFFERS')

    const fromAi = applySceneSuggestions(plain, open(plain).suggestions, ['scale']).scene
    // 어림값 위에 받은 축척은 사용자 값으로 남는다(M4-4). 다시 인식하면 비교만 한다.
    expect(fromAi.levels[LEVEL]!.provenance).toBeUndefined()
    expect(isCalibrated(fromAi.levels[LEVEL]!)).toBe(true)
    expect((open(fromAi).details as FloorplanDetails).scale.status).toBe('calibrated')
  })

  it('다른 기기에서 시작한 작업은 이미지 해시로 층을 찾고, 그사이 그림을 바꿨으면 알린다', () => {
    const scene = sceneWithPlan(`${IMAGE_ID}:plan`)
    expect((open(scene, result(), null).details as FloorplanDetails).levelId).toBe(LEVEL)
    const changed = sceneWithPlan('b'.repeat(64))
    expect(() => open(changed, result(), null)).toThrow(/어느 층에도 없습니다/)
    expect(() => open(changed)).toThrow(/어느 층에도 없습니다/)
  })

  it('형식이 다르거나 범위를 벗어난 결과는 읽지 않는다', () => {
    const scene = sceneWithPlan()
    expect(() => open(scene, { ...result(), version: 99 })).toThrow(/읽을 수 없는 형식/)
    expect(() => open(scene, result(syntheticFloorplanResponse({ width: 2000, height: 2000 })))).toThrow(/읽지 못했습니다/)
    expect(() => open(scene, null)).toThrow()
  })

  it('기존 사용자 벽과 겹치는 초안 벽은 이미 있음으로 고르지 않고, 거기 붙을 문은 사용자 벽에 붙인다', () => {
    let scene = sceneWithPlan()
    const saved0 = open(scene)
    // 기본 선택을 한 번 적용한 장면을 사용자 것으로 만든다(출처 기록을 지운다).
    const once = applySceneSuggestions(scene, saved0.suggestions, ['scale', 'wall-4']).scene
    const wall = Object.values(once.walls)[0]!
    scene = applyChanges(scene, updateEntity(scene, 'levels', LEVEL, { underlay: once.levels[LEVEL]!.underlay! }))
    scene = applyChanges(scene, addEntity(scene, 'walls', { id: 'mine', levelId: LEVEL, start: wall.start, end: wall.end, thickness: 120 }))
    const saved = open(scene)
    const rows = suggestionRows(scene, saved)
    const mine = rows.find((r) => r.item.id === 'wall-4')!
    expect([mine.note, mine.selected]).toEqual(['이미 있음', false])
    const door = rows.find((r) => r.item.id === 'opening-0')!
    expect(door.selected).toBe(true)
    expect(door.item).toMatchObject({ type: 'add', entity: { position: { wallId: 'mine' } } })
    expect(saved.depends).toEqual([{ id: 'opening-0', kind: 'walls', target: 'mine', fields: { start: wall.start, end: wall.end } }])

    // 적용 전에 사용자가 그 벽을 옮기면 '그사이 바뀜'이고 골라도 적용하지 않는다.
    const moved = applyChanges(scene, updateEntity(scene, 'walls', 'mine', { thickness: 150 }))
    expect(suggestionRows(moved, saved).find((r) => r.item.id === 'opening-0')!.status).toBe('ready')
    const away = applyChanges(scene, moveLine(scene, 'walls', 'mine', { x: 0, y: 3000 }))
    const row = suggestionRows(away, saved).find((r) => r.item.id === 'opening-0')!
    expect([row.status, row.selected]).toEqual(['changed', false])
    const tried = applySuggestions(away, saved, ['opening-0']).result
    expect(tried.applied).toEqual([])
    expect(tried.skipped).toEqual([{ item: 'opening-0', reason: 'CHANGED' }])
    expect(tried.changes).toEqual([])
    // 지우면 '대상 없음'이다.
    const removed = applyChanges(scene, [{ type: 'remove', kind: 'walls', id: 'mine' }])
    expect(suggestionRows(removed, saved).find((r) => r.item.id === 'opening-0')!.status).toBe('gone')
    // 저장했다 다시 읽어도 기준이 남는다.
    saveSuggestions(saved, 'device')
    expect(loadSuggestions('job', 'device')!.depends).toEqual(saved.depends)
  })
})

describe('신뢰도 낮음 표시(M4-7 기준 4)', () => {
  it('받은 요소 가운데 신뢰도가 낮은 것만 표시하고, 사용자가 고치면 사라진다', () => {
    const scene = sceneWithPlan()
    const saved = open(scene)
    const after = applySuggestions(scene, saved, chosen(scene, saved)).result.scene
    const marks = uncertainEmphasis(after, LEVEL)
    // 시험 응답에서 신뢰도 0.4인 벽, 0.3인 미닫이문, 그리고 신뢰도와 관계없이 늘 표시하는 설비(변기 0.8)
    expect(marks.map((m) => [m.kind, m.id, m.tone]).sort()).toEqual([
      ['fixtures', 'job.fixture-0', 'uncertain'], ['openings', 'job.opening-2', 'uncertain'], ['walls', 'job.wall-5', 'uncertain'],
    ])
    // 벽 두께를 고치면 그 벽만 사라진다.
    const edited = applyChanges(after, updateEntity(after, 'walls', 'job.wall-5', { thickness: 150 }))
    expect(uncertainEmphasis(edited, LEVEL).map((m) => m.id).sort()).toEqual(['job.fixture-0', 'job.opening-2'])
    // 다른 층에서는 보이지 않는다.
    expect(uncertainEmphasis(after, 'other')).toEqual([])
  })

  it('기준은 종류마다 다르다: 벽 0.7, 문·창 0.4, 방 0.5, 설비는 늘(M4-1 보고서 5.4)', () => {
    expect(LOW_CONFIDENCE_BY_KIND).toEqual({ walls: 0.7, openings: 0.4, dividers: 0.5, rooms: 0.5, fixtures: Infinity })
    expect([isLowConfidence('walls', 0.69), isLowConfidence('walls', 0.7)]).toEqual([true, false])
    expect([isLowConfidence('openings', 0.39), isLowConfidence('openings', 0.4), isLowConfidence('openings', 0.5)]).toEqual([true, false, false])
    expect([isLowConfidence('rooms', 0.49), isLowConfidence('rooms', 0.5)]).toEqual([true, false])
    expect([isLowConfidence('fixtures', 0), isLowConfidence('fixtures', 1)]).toEqual([true, true])
    // 종류별 기준이 없는 것(축척 등)은 기본 기준을 쓴다.
    expect(LOW_CONFIDENCE).toBe(0.6)
    expect([isLowConfidence('levels', 0.59), isLowConfidence('levels', 0.6)]).toEqual([true, false])
    // 사진 색 필드는 방 기준(0.5, 평면도 방 이름 읽기의 근거)이 아니라 기본 기준이다. 면별 색 요약(PhotoColorReview)과 제안 행이 같은 판정을 쓴다.
    for (const field of ['floorColor', 'wallColor', 'ceilingColor']) {
      expect([isLowConfidence('rooms', 0.55, field), isLowConfidence('rooms', 0.6, field)]).toEqual([true, false])
    }
    expect([isLowConfidence('rooms', 0.55), isLowConfidence('rooms', 0.55, 'name')]).toEqual([false, false])
    expect([alwaysReview('fixtures'), alwaysReview('walls')]).toEqual([true, false])

    // 장면 표시도 같은 기준을 쓴다. 0.6인 벽은 이제 표시하고, 0.5인 문과 0.6인 방은 표시하지 않는다.
    const base = syntheticFloorplanResponse({ width: 600, height: 450 })
    const response: FloorplanResponse = {
      ...base,
      walls: base.walls.map((w) => ({ ...w, confidence: 0.6 })),
      openings: base.openings.map((o) => ({ ...o, confidence: 0.5 })),
      rooms: base.rooms.map((r, i) => ({ ...r, confidence: i === 0 ? 0.45 : 0.6 })),
      fixtures: base.fixtures.map((f) => ({ ...f, confidence: 1 })),
    }
    const scene = sceneWithPlan()
    const saved = open(scene, result(response))
    const after = applySuggestions(scene, saved, chosen(scene, saved)).result.scene
    const kinds = uncertainEmphasis(after, LEVEL).map((m) => m.kind)
    expect(kinds.filter((k) => k === 'walls').length).toBe(Object.keys(after.walls).length)
    expect(kinds.filter((k) => k === 'openings')).toEqual([])
    expect(kinds.filter((k) => k === 'rooms')).toEqual(['rooms'])
    expect(kinds.filter((k) => k === 'fixtures').length).toBe(Object.keys(after.fixtures).length)
  })

  it('AI가 만든 방에 신뢰도 0.55인 사진 색을 받으면 색 필드 기준(0.6)으로 표시한다', () => {
    const scene = sceneWithPlan()
    const saved = open(scene)
    const after = applySuggestions(scene, saved, chosen(scene, saved)).result.scene
    const room = Object.values(after.rooms).find((r) => r.name === '거실')!
    expect(uncertainEmphasis(after, LEVEL).some((m) => m.id === room.id)).toBe(false)
    const colored = { ...after, rooms: { ...after.rooms, [room.id]: {
      ...room, floorColor: '#aabbcc', provenance: { ...room.provenance, floorColor: { source: 'ai' as const, confidence: 0.55 } },
    } } }
    expect(uncertainEmphasis(colored, LEVEL).some((m) => m.id === room.id)).toBe(true)
  })

  it('표시는 장면에 따로 남지 않는다. 받은 장면에 더해진 것은 출처 기록뿐이다', () => {
    const scene = sceneWithPlan()
    const saved = open(scene)
    const after = applySuggestions(scene, saved, chosen(scene, saved)).result.scene
    const wall = after.walls['job.wall-5']!
    expect(Object.keys(wall).sort()).toEqual(['end', 'id', 'levelId', 'provenance', 'start', 'thickness'])
    expect(Object.values(wall.provenance!)).toEqual(Array(4).fill({ source: 'ai', confidence: 0.4 }))
  })
})

describe('큰 초안(M4-7 기준 5)', () => {
  it('벽 220개 초안도 공동 편집 묶음 한도 안에서 적용된다', () => {
    const walls: FloorplanResponse['walls'] = []
    for (let i = 0; i <= 10; i++) {
      for (let j = 0; j < 10; j++) {
        walls.push({ start: { x: 100 + j * 90, y: 50 + i * 75 }, end: { x: 190 + j * 90, y: 50 + i * 75 }, thickness: 10, confidence: 0.9 })
        walls.push({ start: { x: 100 + i * 90, y: 50 + j * 75 }, end: { x: 100 + i * 90, y: 125 + j * 75 }, thickness: 10, confidence: 0.9 })
      }
    }
    const response: FloorplanResponse = { dimensions: [], walls, openings: [], rooms: [], fixtures: [] }
    const scene = sceneWithPlan()
    const saved = open(scene, { ...result(response), image: IMAGE })
    const ids = chosen(scene, saved)
    expect(ids.length).toBeGreaterThanOrEqual(200)
    const { result: applied } = applySuggestions(scene, saved, ids)
    expect(applied.skipped).toEqual([])
    expect(Object.keys(applied.scene.walls).length).toBeGreaterThanOrEqual(200)
    const parts = splitChanges(applied.changes)
    expect(parts).toHaveLength(1)
    expect(new TextEncoder().encode(JSON.stringify(parts[0])).length).toBeLessThan(LIVE_BATCH_BYTES)
    // 한도가 작으면 순서를 지켜 나누고, 나눈 묶음을 차례로 적용하면 같은 장면이 된다.
    const small = splitChanges(applied.changes, 20_000)
    expect(small.length).toBeGreaterThan(1)
    expect(small.reduce((s, part) => applyChanges(s, part), scene)).toEqual(applied.scene)
  })
})
