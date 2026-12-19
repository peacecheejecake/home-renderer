import { describe, expect, it } from 'vitest'
import { roomRegions, validateScene, type Room } from '@home-renderer/scene-core'
import { createFakeRecognizer, defaultSelection, draftFloorplan, type FloorplanDraft } from '../../src/recognition/index.ts'
import { applyAll, LEVEL, recording, sceneWith } from './helpers.ts'

/**
 * 직접 만든 도면 3종의 기록 응답으로 처음부터 끝까지 돌린다(기준 7).
 * 세 도면은 같은 집이다: 실제 축척 10mm/픽셀, 바깥 벽 두께 200mm, 안 벽 120mm, 방 6개.
 * 기록은 실제 API를 부르지 않고 만든 가짜 응답이다(좌표에 몇 픽셀씩 흔들림을 넣었다).
 */
const ROOMS: { name: string; type: Room['type']; rect: [number, number, number, number]; walls: [number, number, number, number] }[] = [
  // rect: 중심선 기준 x1, x2, y1, y2(픽셀), walls: 왼쪽, 오른쪽, 위, 아래 벽 두께(mm)
  { name: '안방', type: 'bedroom', rect: [100, 380, 100, 400], walls: [200, 120, 200, 120] },
  { name: '드레스 룸', type: 'dressing', rect: [380, 520, 100, 400], walls: [120, 120, 200, 120] },
  { name: '침실1', type: 'bedroom', rect: [100, 520, 400, 700], walls: [200, 120, 120, 200] },
  { name: '거실', type: 'living', rect: [520, 1000, 100, 430], walls: [120, 200, 200, 120] },
  { name: '욕실 2', type: 'bathroom', rect: [520, 760, 430, 700], walls: [120, 120, 120, 200] },
  { name: '주방', type: 'kitchen', rect: [760, 1000, 430, 700], walls: [120, 200, 120, 200] },
]
const innerArea = ({ rect: [x1, x2, y1, y2], walls: [l, r, t, b] }: (typeof ROOMS)[number]) =>
  ((x2 - x1) * 10 - (l + r) / 2) * ((y2 - y1) * 10 - (t + b) / 2)

async function run(name: 'clean' | 'occluded' | 'scribbled') {
  const { response, image } = recording(name)
  // 배경은 깔기만 하고 축척을 맞추지 않은 상태(그림 폭을 10m로 본 어림값)다.
  const scene = sceneWith()
  const recognized = await createFakeRecognizer(response, { image }).recognize({ imageId: 'plan', image: { width: 1200, height: 900 } })
  const draft = draftFloorplan({ scene, levelId: LEVEL, response: recognized.response, image: recognized.image, calibrated: false, id: name })
  const applied = applyAll(scene, draft.suggestions)
  // 기본 선택만 적용해도 같은 집이 된다(기록 도면에는 기존 벽도, 닫히지 않은 방도 없다).
  const selected = defaultSelection(scene, draft)
  expect(selected.sort()).toEqual(draft.suggestions.items.map((i) => i.id).sort())
  return { draft, applied, scene: applied.scene }
}

function expectHouse(draft: FloorplanDraft, scene: ReturnType<typeof sceneWith>, skipped: unknown[]) {
  expect(skipped).toEqual([])
  expect(validateScene(scene).filter((i) => i.severity === 'error')).toEqual([])
  expect(draft.scale.status).toBe('suggested')
  expect(Math.abs(draft.scale.mmPerPixel - 10)).toBeLessThan(0.1)
  // 벽은 기운 낙서 선을 빼면 모두 수평·수직이다.
  const tilted = Object.values(scene.walls).filter((w) => w.start.x !== w.end.x && w.start.y !== w.end.y)
  expect(tilted.every((w) => (w.provenance?.start?.confidence ?? 1) < 0.5)).toBe(true)
  const regions = roomRegions(scene, LEVEL).regions
  const rooms = Object.values(scene.rooms)
  expect(rooms.map((r) => [r.name, r.type]).sort()).toEqual(ROOMS.map((r) => [r.name, r.type]).sort())
  for (const expected of ROOMS) {
    const room = rooms.find((r) => r.name === expected.name)!
    const area = regions.get(room.id)?.area
    expect(area, `${expected.name} 영역이 닫힌다`).toBeDefined()
    expect(Math.abs(area! - innerArea(expected)) / innerArea(expected), expected.name).toBeLessThan(0.04)
  }
  expect(Object.keys(scene.openings)).toHaveLength(7)
  expect(Object.keys(scene.fixtures).length).toBeGreaterThanOrEqual(3)
}

describe('기록 응답 재현 (기준 7)', () => {
  it('깨끗한 도면', async () => {
    const { draft, applied, scene } = await run('clean')
    expectHouse(draft, scene, applied.skipped)
    expect(draft.notices).toEqual([])
    expect(draft.chains.map((c) => c.status)).toEqual(['ok', 'ok', 'ok', 'ok'])
    // 치수 사슬로 세로 벽 간격이 표기 그대로(2800, 1400, 4800) 맞는다.
    const xs = [...new Set(Object.values(scene.walls).filter((w) => w.start.x === w.end.x).map((w) => w.start.x))].sort((a, b) => a - b)
    expect(xs.slice(1).map((x, i) => x - xs[i]!)).toEqual([2800, 1400, 2400, 2400])
  })

  it('치수가 가려진 도면(줄여 보낸 이미지의 응답)', async () => {
    const { draft, applied, scene } = await run('occluded')
    expectHouse(draft, scene, applied.skipped)
    const computed = draft.dimensions.filter((d) => d.source === 'document').map((d) => [d.id, d.valueMm])
    expect(computed).toEqual([['t2', 1400], ['l0', 6000], ['r2', 2700]])
    expect(draft.notices.map((n) => n.code)).toEqual(['CHAIN_COMPUTED', 'CHAIN_COMPUTED', 'CHAIN_COMPUTED'])
    // 끊겨 보인 벽이 한 줄로 이어진다.
    const y = Object.values(scene.walls).filter((w) => w.start.y === w.end.y && w.start.y > 4200 && w.start.y < 4400)
    expect(new Set(y.map((w) => w.start.y)).size).toBe(1)
  })

  it('낙서가 있는 도면', async () => {
    const { draft, applied, scene } = await run('scribbled')
    expectHouse(draft, scene, applied.skipped)
    const codes = draft.notices.map((n) => n.code)
    expect(draft.notices).toContainEqual(expect.objectContaining({ code: 'DIMENSION_MISMATCH', dimension: 'b2', valueMm: 3400 }))
    expect(draft.chains.find((c) => c.chain === 'bottom')?.status).toBe('mismatch')
    expect(codes).toContain('WALL_DROPPED')
    expect(draft.notices).toContainEqual(expect.objectContaining({ code: 'ROOM_DUPLICATE' }))
    // 거실에 잘못 읽힌 변기 기호 때문에 거실의 신뢰도가 낮아진다.
    const living = Object.values(scene.rooms).find((r) => r.name === '거실')!
    expect(living.provenance?.type?.confidence).toBeLessThan(0.5)
    // 낙서 선은 낮은 신뢰도의 초안으로 남아 2D에서 구분해 보인다(FP-6).
    expect(Object.values(scene.walls).some((w) => (w.provenance?.start?.confidence ?? 1) < 0.3)).toBe(true)
  })
})
