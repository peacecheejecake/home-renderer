import { describe, expect, it } from 'vitest'
import {
  addEntity, applyChanges, applySceneSuggestions, doorSwing, openingSpan, planToUnderlay, reviewSceneSuggestions, roomRegions,
  validateScene,
  type Point, type Scene,
} from '@home-renderer/scene-core'
import { defaultSelection, draftFloorplan, type DraftInput, type FloorplanResponse } from '../../src/recognition/index.ts'
import { applyAll, LEVEL, sceneWith } from './helpers.ts'

const IMAGE = { width: 1200, height: 900 }

/** 4000×3000mm 방 하나(축척 10mm/픽셀). 벽은 (100,100)~(500,400) 픽셀이다. */
function room(over: Partial<FloorplanResponse> = {}): FloorplanResponse {
  const w = (sx: number, sy: number, ex: number, ey: number) => ({ start: { x: sx, y: sy }, end: { x: ex, y: ey }, thickness: 15, confidence: 0.9 })
  const d = (id: string, v: number | null, sx: number, sy: number, ex: number, ey: number) => ({
    id, text: v === null ? '' : String(v), valueMm: v, start: { x: sx, y: sy }, end: { x: ex, y: ey }, chain: null, role: 'part' as const, confidence: 0.9,
  })
  return {
    dimensions: [d('top', 4000, 100, 60, 500, 60), d('left', 3000, 60, 100, 60, 400), d('bottom', 4000, 100, 440, 500, 440)],
    walls: [w(102, 101, 498, 99), w(501, 98, 499, 402), w(497, 400, 101, 401), w(99, 399, 100, 102)],
    openings: [],
    rooms: [{ text: '거실', at: { x: 300, y: 250 }, type: 'living', confidence: 0.9 }],
    fixtures: [],
    ...over,
  }
}

const draft = (scene: Scene, response: FloorplanResponse, extra: Partial<DraftInput> = {}) =>
  draftFloorplan({ scene, levelId: LEVEL, response, image: IMAGE, calibrated: false, id: 's', ...extra })

const door = (center: Point, width: number, confidence = 0.8) =>
  ({ kind: 'door' as const, center, width, hinge: null, opensToward: null, confidence })

describe('축척 제안과 좌표', () => {
  it('맞추지 않은 배경이면 치수로 낸 축척으로 좌표를 바꾸고 배경 축척을 document 출처로 제안한다', () => {
    const result = draft(sceneWith(), room())
    expect(result.scale).toEqual({ status: 'suggested', mmPerPixel: 10, suggested: 10 })
    const scale = result.suggestions.items.find((i) => i.id === 'scale')
    expect(scale).toMatchObject({ type: 'update', kind: 'levels', field: 'underlay', source: 'document', value: { mmPerPixel: 10 } })
    const walls = result.suggestions.items.filter((i) => i.kind === 'walls')
    // 위 벽 (102,101)~(498,99)픽셀은 10mm/픽셀로 y=1000에 바로 서고, 끝은 왼쪽(x≈99.5픽셀)·오른쪽(x=500픽셀) 벽에 붙는다.
    expect(walls[0]).toMatchObject({ entity: { start: { x: 995, y: 1000 }, end: { x: 5000, y: 1000 } } })
  })

  it('맞추지 않은 배경이면 축척 항목이 기본으로 골라지고, 기본 선택만 적용해도 초안이 배경 그림 위에 맞는다', () => {
    const scene = sceneWith()
    const result = draft(scene, room({ openings: [door({ x: 300, y: 100 }, 90)] }))
    expect(result.required).toEqual(['scale'])
    const reviewed = reviewSceneSuggestions(scene, result.suggestions).find((r) => r.item.id === 'scale')!
    expect(reviewed).toMatchObject({ status: 'ready', userValue: false, selected: true })
    const selected = defaultSelection(scene, result)
    expect(selected).toContain('scale')
    const after = applySceneSuggestions(scene, result.suggestions, selected).scene
    const underlay = after.levels[LEVEL]!.underlay!
    expect(underlay.mmPerPixel).toBe(10)
    // 응답 픽셀 (102,101)~(498,99) 등은 보정 뒤에도 배경 픽셀로 1픽셀 안에 있다.
    const corners = Object.values(after.walls).flatMap((w) => [w.start, w.end]).map((p) => planToUnderlay(underlay, p))
    for (const p of corners) {
      expect(Math.min(...[99.5, 500].map((x) => Math.abs(p.x - x)))).toBeLessThanOrEqual(1)
      expect(Math.min(...[100, 400].map((y) => Math.abs(p.y - y)))).toBeLessThanOrEqual(1)
    }
    const opening = planToUnderlay(underlay, Object.values(after.openings)[0]!.position)
    expect(opening).toEqual({ x: 300, y: 100 })
  })

  it('사용자가 맞춘 축척이 있으면 그것을 쓰고 제안은 비교로만 보인다', () => {
    const result = draft(sceneWith({ mmPerPixel: 12 }), room(), { calibrated: true })
    expect(result.scale).toEqual({ status: 'calibrated', mmPerPixel: 12, suggested: 10 })
    expect(result.suggestions.items.some((i) => i.id === 'scale')).toBe(false)
    expect(result.required).toEqual([])
    expect(result.notices).toContainEqual(expect.objectContaining({ code: 'SCALE_DIFFERS', suggested: 10, current: 12 }))
    const scene = sceneWith({ mmPerPixel: 12 })
    const after = applySceneSuggestions(scene, result.suggestions, defaultSelection(scene, result)).scene
    expect(after.levels[LEVEL]).toEqual(scene.levels[LEVEL])
    const wall = Object.values(after.walls).find((w) => w.start.y === w.end.y && w.start.y < 2000)!
    expect(wall.start.y).toBe(1200)
    // 비슷하면 알리지 않는다.
    expect(draft(sceneWith({ mmPerPixel: 10.1 }), room(), { calibrated: true }).notices.map((n) => n.code)).not.toContain('SCALE_DIFFERS')
    // 비교 기준은 축척 무리의 허용 차이와 같다(기본 3%, scaleTolerance로 바꾸면 함께 바뀐다).
    const codes = (mmPerPixel: number, options?: DraftInput['options']) =>
      draft(sceneWith({ mmPerPixel }), room(), { calibrated: true, ...(options && { options }) }).notices.map((n) => n.code)
    expect(codes(10.35)).toContain('SCALE_DIFFERS')
    expect(codes(10.35, { scaleTolerance: 0.04 })).not.toContain('SCALE_DIFFERS')
  })

  it('치수가 모자라면 축척을 제안하지 않고 수동 축척(FP-3)을 안내한다. 좌표는 지금 배경 축척으로 바꾼다', () => {
    const result = draft(sceneWith({ mmPerPixel: 8 }), room({ dimensions: room().dimensions.slice(0, 1) }))
    expect(result.scale).toEqual({ status: 'manual', mmPerPixel: 8 })
    expect(result.notices).toContainEqual(expect.objectContaining({ code: 'SCALE_MANUAL', reason: 'few' }))
    expect(result.suggestions.items.some((i) => i.id === 'scale')).toBe(false)
    const wrong = room({ dimensions: room().dimensions.map((d, i) => ({ ...d, valueMm: [4000, 5000, 7000][i]! })) })
    expect(draft(sceneWith(), wrong).notices).toContainEqual(expect.objectContaining({ code: 'SCALE_MANUAL', reason: 'disagree' }))
    // 사용자가 맞춘 축척이 있으면 안내하지 않는다.
    expect(draft(sceneWith(), wrong, { calibrated: true }).notices.map((n) => n.code)).not.toContain('SCALE_MANUAL')
  })

  it('틀린 치수를 알린다', () => {
    const response = room({ dimensions: [...room().dimensions, { ...room().dimensions[0]!, id: 'bad', text: '4500', valueMm: 4500 }] })
    const result = draft(sceneWith(), response)
    expect(result.notices).toContainEqual(expect.objectContaining({ code: 'DIMENSION_MISMATCH', dimension: 'bad', expectedMm: 4000 }))
    expect(result.dimensions.find((d) => d.id === 'bad')!.status).toBe('mismatch')
    expect(result.dimensions.find((d) => d.id === 'top')!.status).toBe('used')
  })

  it('배경의 위치와 축척을 바꾸면 결과 좌표가 같이 움직인다 (기준 6)', () => {
    const wallsOf = (scene: Scene, calibrated: boolean) => {
      const result = draft(scene, room(), { calibrated })
      return result.suggestions.items.flatMap((i) => (i.type === 'add' && i.kind === 'walls'
        ? [[i.entity.start, i.entity.end].map((p) => planToUnderlay(result.underlay, p as Point))] : []))
    }
    const base = wallsOf(sceneWith({ position: { x: 0, y: 0 }, mmPerPixel: 10 }), true)
    for (const underlay of [{ position: { x: 5000, y: -2000 }, mmPerPixel: 10 }, { position: { x: -333, y: 777 }, mmPerPixel: 23.7 }]) {
      for (const calibrated of [true, false]) {
        const moved = wallsOf(sceneWith(underlay), calibrated)
        moved.flat().forEach((p, i) => {
          // 평면 좌표는 mm 정수로 반올림하므로 픽셀로는 1/축척 안에서 같다.
          expect(Math.abs(p.x - base.flat()[i]!.x)).toBeLessThanOrEqual(0.5)
          expect(Math.abs(p.y - base.flat()[i]!.y)).toBeLessThanOrEqual(0.5)
        })
      }
    }
    // 축척을 제안하면 위치만 옮겨도 평면 좌표가 정확히 그만큼 옮겨진다.
    const a = draft(sceneWith({ position: { x: 0, y: 0 } }), room()).suggestions.items
    const b = draft(sceneWith({ position: { x: 5000, y: -2000 } }), room()).suggestions.items
    a.forEach((item, i) => {
      if (item.type !== 'add' || item.kind !== 'walls') return
      const other = b[i] as typeof item
      expect(other.entity.start).toEqual({ x: (item.entity.start as Point).x + 5000, y: (item.entity.start as Point).y - 2000 })
    })
  })

  it('줄여 보낸 이미지의 응답은 배경 크기로 늘려 쓴다', () => {
    const half = (p: Point) => ({ x: p.x / 2, y: p.y / 2 })
    const full = room({ openings: [door({ x: 300, y: 100 }, 90)], fixtures: [{ kind: 'toilet', box: { x: 120, y: 120, width: 40, height: 60 }, confidence: 0.7 }] })
    const small: FloorplanResponse = {
      dimensions: full.dimensions.map((d) => ({ ...d, start: half(d.start), end: half(d.end) })),
      walls: full.walls.map((w) => ({ ...w, start: half(w.start), end: half(w.end), thickness: w.thickness / 2 })),
      openings: full.openings.map((o) => ({ ...o, center: half(o.center), width: o.width / 2 })),
      rooms: full.rooms.map((r) => ({ ...r, at: half(r.at) })),
      fixtures: full.fixtures.map((f) => ({ ...f, box: { x: f.box.x / 2, y: f.box.y / 2, width: f.box.width / 2, height: f.box.height / 2 } })),
    }
    const strip = (result: ReturnType<typeof draft>) => result.suggestions.items.map(({ evidence: _, ...rest }) => rest)
    expect(strip(draft(sceneWith(), small, { image: { width: 600, height: 450 } }))).toEqual(strip(draft(sceneWith(), full)))
  })

  it('층이나 배경이 없으면 거절한다', () => {
    expect(() => draft(sceneWith(), room(), { levelId: 'none' })).toThrow(/층/)
    expect(() => draft(sceneWith(), room(), { levelId: 'constructor' })).toThrow(/층/)
    const scene = sceneWith()
    const bare = { ...scene, levels: { [LEVEL]: { ...scene.levels[LEVEL]!, underlay: undefined } } } as unknown as Scene
    expect(() => draft(bare, room())).toThrow(/배경/)
  })
})

describe('문·창 (기준 4)', () => {
  const applied = (response: FloorplanResponse) => {
    const result = draft(sceneWith(), response)
    return { result, scene: applyAll(sceneWith(), result.suggestions).scene }
  }

  it('가장 가까운 초안 벽에 붙는다', () => {
    const { scene } = applied(room({ openings: [door({ x: 300, y: 108 }, 90), { ...door({ x: 493, y: 250 }, 120), kind: 'window' }] }))
    const [top, right] = Object.values(scene.openings)
    expect(scene.walls[top!.position.wallId]!.start.y).toBe(1000)
    expect(top!.position).toMatchObject({ x: 3000, y: 1000 })
    expect(top).toMatchObject({ width: 900, height: 2100, sillHeight: 0 })
    expect(scene.walls[right!.position.wallId]!.start.x).toBe(5000)
    expect(right).toMatchObject({ kind: 'window', width: 1200, height: 1200, sillHeight: 900 })
  })

  it('벽 밖으로 나가지 않는다', () => {
    const { scene } = applied(room({ openings: [door({ x: 495, y: 100 }, 90), door({ x: 300, y: 400 }, 600)] }))
    expect(Object.values(scene.openings)).toHaveLength(2)
    for (const opening of Object.values(scene.openings)) {
      const wall = scene.walls[opening.position.wallId]!
      const span = openingSpan(wall, opening)
      expect(span.offset).toBeGreaterThanOrEqual(0)
      expect(span.offset + span.width).toBeLessThanOrEqual(Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y))
    }
  })

  it('붙일 벽이 없으면 버리고 알린다', () => {
    const { result, scene } = applied(room({ openings: [door({ x: 300, y: 250 }, 90), door({ x: 300, y: 101 }, 90)] }))
    expect(Object.values(scene.openings)).toHaveLength(1)
    expect(result.notices).toContainEqual(expect.objectContaining({ code: 'OPENING_DROPPED', opening: 0, reason: 'NO_WALL' }))
  })

  it('같은 벽에서 겹치면 신뢰도가 높은 것만 남긴다', () => {
    const { result, scene } = applied(room({ openings: [door({ x: 300, y: 100 }, 90, 0.5), door({ x: 340, y: 100 }, 90, 0.9)] }))
    expect(Object.values(scene.openings).map((o) => o.position.x)).toEqual([3400])
    expect(result.notices).toContainEqual(expect.objectContaining({ code: 'OPENING_DROPPED', opening: 0, reason: 'OVERLAP' }))
  })

  it('여닫이문의 경첩과 열리는 쪽을 벽 기준으로 바꾼다', () => {
    for (const [hinge, toward] of [[{ x: 260, y: 100 }, { x: 300, y: 200 }], [{ x: 340, y: 100 }, { x: 300, y: 200 }], [{ x: 260, y: 100 }, { x: 300, y: 60 }]] as const) {
      const { scene } = applied(room({ openings: [{ ...door({ x: 300, y: 100 }, 80), hinge, opensToward: toward }] }))
      const opening = Object.values(scene.openings)[0]!
      const swing = doorSwing(scene.walls[opening.position.wallId]!, opening)!
      // 경첩은 짚은 쪽 끝에 있고, 열린 문짝 끝은 열리는 쪽에 있다.
      expect(Math.sign(swing.hinge.x - 3000)).toBe(Math.sign(hinge.x * 10 - 3000))
      expect(Math.sign(swing.open.y - 1000)).toBe(Math.sign(toward.y * 10 - 1000))
    }
  })
})

describe('방 (RM-4, 기준 5)', () => {
  it('새 방은 영역이 닫히고 사전으로 종류를 정한다', () => {
    const result = draft(sceneWith(), room({ rooms: [{ text: '침실 2', at: { x: 300, y: 250 }, type: 'other', confidence: 0.8 }] }))
    const scene = applyAll(sceneWith(), result.suggestions).scene
    const [made] = Object.values(scene.rooms)
    expect(made).toMatchObject({ name: '침실 2', type: 'bedroom', provenance: { type: { source: 'ai', confidence: 0.8 } } })
    expect(roomRegions(scene, LEVEL).regions.get(made!.id)?.area).toBeGreaterThan(11_000_000)
  })

  it('사전에 없으면 Claude가 짐작한 종류를 쓴다', () => {
    const result = draft(sceneWith(), room({ rooms: [{ text: '취미실', at: { x: 300, y: 250 }, type: 'study', confidence: 0.6 }] }))
    expect(result.suggestions.items.find((i) => i.kind === 'rooms')).toMatchObject({ entity: { type: 'study', name: '취미실' } })
  })

  it('설비 기호가 사전 결과와 부딪치면 신뢰도를 낮추고, 맞으면 그대로 둔다', () => {
    const toilet = { kind: 'toilet' as const, box: { x: 120, y: 120, width: 40, height: 60 }, confidence: 0.7 }
    const conflict = draft(sceneWith(), room({ fixtures: [toilet] }))
    expect(conflict.suggestions.items.find((i) => i.kind === 'rooms')!.confidence).toBeCloseTo(0.45)
    expect(conflict.notices).toContainEqual(expect.objectContaining({ code: 'ROOM_FIXTURE_CONFLICT', room: 0, fixtureTypes: ['bathroom'] }))
    const agree = draft(sceneWith(), room({ fixtures: [toilet], rooms: [{ text: '욕실', at: { x: 300, y: 250 }, type: 'bathroom', confidence: 0.9 }] }))
    expect(agree.suggestions.items.find((i) => i.kind === 'rooms')!.confidence).toBe(0.9)
    expect(agree.notices.map((n) => n.code)).not.toContain('ROOM_FIXTURE_CONFLICT')
    // 다른 방의 설비는 보지 않는다(세면대는 어느 방에나 있다).
    const other = draft(sceneWith(), room({ fixtures: [{ ...toilet, kind: 'washbasin' }] }))
    expect(other.suggestions.items.find((i) => i.kind === 'rooms')!.confidence).toBe(0.9)
  })

  it('한 영역에 이름이 둘이면 신뢰도가 높은 것만 쓴다', () => {
    const result = draft(sceneWith(), room({ rooms: [
      { text: '낙서', at: { x: 200, y: 200 }, type: 'other', confidence: 0.2 },
      { text: '거실', at: { x: 300, y: 250 }, type: 'living', confidence: 0.9 },
    ] }))
    expect(result.suggestions.items.filter((i) => i.kind === 'rooms').map((i) => i.id)).toEqual(['room-1'])
    expect(result.notices).toContainEqual(expect.objectContaining({ code: 'ROOM_DUPLICATE', room: 0, kept: 1 }))
  })

  it('닫히지 않은 곳의 이름은 알리고 그대로 제안한다', () => {
    const result = draft(sceneWith(), room({ rooms: [{ text: '현관', at: { x: 700, y: 250 }, type: 'entrance', confidence: 0.9 }] }))
    expect(result.notices).toContainEqual(expect.objectContaining({ code: 'ROOM_NOT_CLOSED', room: 0 }))
    expect(result.suggestions.items.find((i) => i.kind === 'rooms')).toMatchObject({ type: 'add', entity: { anchor: { x: 7000, y: 2500 } } })
    // 적용하면 ROOM_NOT_ENCLOSED 오류가 생기므로 기본으로 고르지 않는다.
    expect(result.unselected).toEqual(['room-0'])
    const scene = sceneWith()
    const selected = defaultSelection(scene, result)
    expect(selected).not.toContain('room-0')
    expect(validateScene(applySceneSuggestions(scene, result.suggestions, selected).scene).filter((i) => i.severity === 'error')).toEqual([])
  })

  it('이미 있는 방이면 이름·종류 제안이 되고, 사용자가 정한 값은 고르지 않은 상태다', () => {
    // 사용자가 그린 같은 방(벽과 방 '작업실', 종류 other)
    let scene = sceneWith({ mmPerPixel: 10 })
    const corners = [{ x: 1000, y: 1000 }, { x: 5000, y: 1000 }, { x: 5000, y: 4000 }, { x: 1000, y: 4000 }]
    corners.forEach((start, i) => {
      scene = applyChanges(scene, addEntity(scene, 'walls', { id: `w${i}`, levelId: LEVEL, start, end: corners[(i + 1) % 4]!, thickness: 150 }))
    })
    scene = applyChanges(scene, addEntity(scene, 'rooms', { id: 'r', levelId: LEVEL, name: '작업실', type: 'other', anchor: { x: 2000, y: 2000 } }))
    const result = draft(scene, room({ openings: [door({ x: 300, y: 100 }, 90)] }), { calibrated: true })
    const updates = result.suggestions.items.filter((i) => i.kind === 'rooms')
    expect(updates.map((u) => [u.type, u.type === 'update' && u.target, u.type === 'update' && u.field])).toEqual([['update', 'r', 'name'], ['update', 'r', 'type']])
    const reviewed = reviewSceneSuggestions(scene, result.suggestions)
    expect(reviewed.filter((r) => r.item.kind === 'rooms').map((r) => [r.userValue, r.selected])).toEqual([[true, false], [true, false]])
    // 기본으로 고른 것만 적용해도 사용자 방은 그대로다. 기존 벽과 같은 자리의 초안 벽은 고르지 않을 목록에 있다.
    expect(result.existing).toEqual(['wall-0', 'wall-1', 'wall-2', 'wall-3'])
    // 그 벽에 붙을 문은 같은 자리의 사용자 벽(w0)에 다시 붙여 고른 상태로 둔다.
    expect(result.unselected).toEqual(result.existing)
    expect(result.suggestions.items.find((i) => i.id === 'opening-0')).toMatchObject({
      type: 'add', entity: { position: { wallId: 'w0', x: 3000, y: 1000 }, width: 900 },
    })
    expect(result.suggestions.items.find((i) => i.id === 'opening-0')).not.toHaveProperty('refs')
    expect(result.notices).toContainEqual(expect.objectContaining({ code: 'OPENING_REATTACHED', opening: 0, wall: 'w0' }))
    const selected = defaultSelection(scene, result)
    expect(selected.filter((id) => !id.startsWith('room-'))).toEqual(['opening-0'])
    const applied = applySceneSuggestions(scene, result.suggestions, selected)
    expect(applied.skipped).toEqual([])
    const after = applied.scene
    expect(after.rooms.r).toEqual(scene.rooms.r)
    expect(after.walls).toEqual(scene.walls)
    expect(Object.values(after.openings)).toMatchObject([{ position: { wallId: 'w0' }, width: 900 }])
    expect(validateScene(after).filter((i) => i.severity === 'error')).toEqual([])
  })

  it('사용자 벽에 이미 같은 자리의 문이 있으면 다시 붙이지 않고 초안 벽에 둔 채 고르지 않는다', () => {
    let scene = sceneWith({ mmPerPixel: 10 })
    const corners = [{ x: 1000, y: 1000 }, { x: 5000, y: 1000 }, { x: 5000, y: 4000 }, { x: 1000, y: 4000 }]
    corners.forEach((start, i) => {
      scene = applyChanges(scene, addEntity(scene, 'walls', { id: `w${i}`, levelId: LEVEL, start, end: corners[(i + 1) % 4]!, thickness: 150 }))
    })
    scene = applyChanges(scene, addEntity(scene, 'openings', {
      id: 'd', position: { wallId: 'w0', x: 3200, y: 1000 }, kind: 'door', width: 800, height: 2100, sillHeight: 0,
    }))
    const result = draft(scene, room({ openings: [door({ x: 300, y: 100 }, 90), door({ x: 150, y: 100 }, 60, 0.4)] }), { calibrated: true })
    // 첫 문은 사용자 문과 겹치고, 둘째 문(x 1200~1800mm)은 빈 자리라 사용자 벽에 붙는다.
    expect(result.unselected).toEqual([...result.existing, 'opening-0'])
    expect(result.suggestions.items.find((i) => i.id === 'opening-0')).toMatchObject({ refs: { wallId: 'wall-0' } })
    expect(result.suggestions.items.find((i) => i.id === 'opening-1')).toMatchObject({ entity: { position: { wallId: 'w0' } } })
    const applied = applySceneSuggestions(scene, result.suggestions, defaultSelection(scene, result))
    expect(applied.skipped).toEqual([])
    expect(Object.keys(applied.scene.openings).sort()).toEqual(['d', 's.opening-1'])
    expect(validateScene(applied.scene).filter((i) => i.severity === 'error')).toEqual([])
  })

  it('읽은 방 이름의 숨은·방향 문자를 지우고 방 이름, 근거, 알림 문장에 정리한 글을 쓴다', () => {
    // 도면 글자에 방향 문자(U+202E)와 폭 없는 문자, 태그 문자를 섞어 '실침'처럼 보이게 하는 경우
    const tags = String.fromCodePoint(0xe0049, 0xe0067)
    const text = '\u202e침\u200b실\u3164 2' + tags
    const toilet = { kind: 'toilet' as const, box: { x: 120, y: 120, width: 40, height: 60 }, confidence: 0.7 }
    const result = draft(sceneWith(), room({ fixtures: [toilet], rooms: [{ text, at: { x: 300, y: 250 }, type: 'other', confidence: 0.8 }] }))
    const made = result.suggestions.items.find((i) => i.kind === 'rooms')!
    // 정리한 글로 사전을 찾아 침실이 된다.
    expect(made).toMatchObject({ entity: { name: '침실 2', type: 'bedroom' }, evidence: { text: '침실 2' } })
    const notice = result.notices.find((n) => n.code === 'ROOM_FIXTURE_CONFLICT')!
    expect(notice.message).toContain("'침실 2' 안의")
    const unclosed = draft(sceneWith(), room({ rooms: [{ text: '현관\u202e\u2066', at: { x: 700, y: 250 }, type: 'entrance', confidence: 0.9 }] }))
    expect(unclosed.notices.find((n) => n.code === 'ROOM_NOT_CLOSED')!.message).toBe("'현관' 둘레의 벽이 닫히지 않았습니다.")
  })

  it('숨은 글자뿐인 방 이름은 종류 이름으로 대신하고, 긴 이름은 코드 포인트 기준 50자로 자른다', () => {
    const blank = draft(sceneWith(), room({ rooms: [{ text: '\u3164\u115f\uffa0', at: { x: 300, y: 250 }, type: 'study', confidence: 0.6 }] }))
    expect(blank.suggestions.items.find((i) => i.kind === 'rooms')).toMatchObject({ entity: { name: '서재', type: 'study' } })
    const long = draft(sceneWith(), room({ rooms: [{ text: '가'.repeat(49) + '😀😀', at: { x: 300, y: 250 }, type: 'other', confidence: 0.6 }] }))
    const made = long.suggestions.items.find((i) => i.kind === 'rooms')!
    const name = String(made.type === 'add' ? made.entity.name : '')
    expect(Array.from(name)).toHaveLength(50)
    expect(/\p{Cs}/u.test(name)).toBe(false)
  })

  it('읽은 치수 글의 숨은·방향 문자를 지우고 알림 문장, 치수 목록, 축척 근거에 정리한 글을 쓴다', () => {
    const dims = room().dimensions.map((d) => ({ ...d, text: `\u202e${d.text}\u200b` }))
    const response = room({ dimensions: [...dims, { ...dims[0]!, id: 'bad', text: '45\u202e00\u2066', valueMm: 4500 }] })
    const result = draft(sceneWith(), response)
    expect(result.notices.find((n) => n.code === 'DIMENSION_MISMATCH')!.message).toContain("치수 '4500'가")
    expect(result.dimensions.map((d) => d.text)).toEqual(['4000', '3000', '4000', '4500'])
    expect(result.suggestions.items.find((i) => i.id === 'scale')!.evidence).toMatchObject({ text: '4000, 3000, 4000' })
  })
})

describe('설비', () => {
  it('상자를 평면 좌표의 설비로 제안한다', () => {
    const result = draft(sceneWith(), room({ fixtures: [{ kind: 'kitchen-sink', box: { x: 120, y: 300, width: 80, height: 60 }, confidence: 0.6 }] }))
    expect(result.suggestions.items.find((i) => i.kind === 'fixtures')).toMatchObject({
      type: 'add', source: 'ai', confidence: 0.6,
      entity: { kind: 'kitchen-counter', name: '싱크대', position: { x: 1600, y: 3300, elevation: 0 }, size: { width: 800, depth: 600 }, rotation: 0 },
    })
  })
})
