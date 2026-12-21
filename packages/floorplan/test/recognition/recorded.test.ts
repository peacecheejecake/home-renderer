import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PRICE_TABLE, createAiRunner, type AiRequest, type AiTransport } from '@home-renderer/ai'
import { roomRegions, validateScene } from '@home-renderer/scene-core'
import { defaultSelection, draftFloorplan, floorplanRequestSpec, type FloorplanResponse } from '../../src/recognition/index.ts'
import { applyAll, LEVEL, ROOMS, innerArea, sceneWith } from './helpers.ts'

type Name = 'clean' | 'occluded' | 'scribbled'
const fixture = (path: string) => new URL(`../fixtures/recognition/${path}`, import.meta.url)
const record = (name: Name) => JSON.parse(readFileSync(fixture(`recorded/${name}.json`), 'utf8'))

async function run(name: Name) {
  const r = record(name)
  const png = new Uint8Array(readFileSync(fixture(`drawings/${name}.png`)))
  const sent = r.request.image.sent as { width: number; height: number }
  let i = 0
  const transport: AiTransport = {
    async createMessage() {
      const next = r.messages[i++]
      if (!next) throw new Error('기록에 남은 응답이 없다')
      return structuredClone(next.message)
    },
    async countTokens() { throw new Error('기록 재생에서는 토큰을 세지 않는다') },
  }
  const request: AiRequest<FloorplanResponse> = {
    feature: floorplanRequestSpec.feature,
    system: floorplanRequestSpec.system,
    text: floorplanRequestSpec.buildUser({ image: sent }),
    images: [{ mediaType: 'image/png', data: png }],
    schema: floorplanRequestSpec.schema,
    check: floorplanRequestSpec.check,
    maxOutputTokens: floorplanRequestSpec.maxOutputTokens,
  }
  const result = await createAiRunner({ transport, prices: DEFAULT_PRICE_TABLE }).run(request, { model: r.model })
  if (!result.ok) throw new Error(result.error.kind)
  const scene = sceneWith()
  const draft = draftFloorplan({ scene, levelId: LEVEL, response: result.value, image: sent, calibrated: false, id: name })
  const applied = applyAll(scene, draft.suggestions)
  return { r, png, result, scene, draft, applied, selected: defaultSelection(scene, draft) }
}

/** 도면에 그린 벽 중심선(픽셀). 장면 좌표는 배경 원점 0, 10mm/픽셀이라 ×10이다 */
const TRUE_WALLS: [number, number, number, number][] = [
  [100, 100, 1000, 100], [1000, 100, 1000, 700], [100, 700, 1000, 700], [100, 100, 100, 700],
  [520, 100, 520, 700], [100, 400, 520, 400], [380, 100, 380, 400], [520, 430, 1000, 430], [760, 430, 760, 700],
]
const near = (a: { x: number; y: number }, x: number, y: number) => Math.hypot(a.x - x * 10, a.y - y * 10) <= 150

type Run = Awaited<ReturnType<typeof run>>

/** 세 도면 공통: 같은 집이 된다 */
function expectHouse({ r, png, result, draft, applied, selected }: Run) {
  // 기록은 저장소의 도면 파일과 같은 이미지로 만든 것이다.
  expect(createHash('sha256').update(png).digest('hex')).toBe(r.request.image.sha256)
  expect(r.model).toBe('claude-sonnet-5-5')
  // 제품 실행 함수로 다시 돌려도 호출 수와 비용이 기록과 같다.
  expect(result.calls).toBe(r.result.calls)
  expect(result.costMicroUsd).toBe(r.result.costMicroUsd)
  expect(selected.sort()).toEqual(draft.suggestions.items.map((i) => i.id).sort())
  expect(applied.skipped).toEqual([])
  const after = applied.scene
  expect(validateScene(after).filter((i) => i.severity === 'error')).toEqual([])
  expect(draft.scale.status).toBe('suggested')
  expect(Math.abs(draft.scale.mmPerPixel - 10)).toBeLessThan(0.1)
  // 벽: 그린 벽 9개가 모두 150mm 안에서 맞고, 그 밖의 벽(낙서 선 등)은 없다.
  const walls = Object.values(after.walls)
  expect(walls).toHaveLength(TRUE_WALLS.length)
  for (const [x1, y1, x2, y2] of TRUE_WALLS) {
    const hit = walls.some((w) => (near(w.start, x1, y1) && near(w.end, x2, y2)) || (near(w.start, x2, y2) && near(w.end, x1, y1)))
    expect(hit, `벽 ${x1},${y1}-${x2},${y2}`).toBe(true)
  }
  const regions = roomRegions(after, LEVEL).regions
  const rooms = Object.values(after.rooms)
  expect(rooms.map((room) => [room.name, room.type]).sort()).toEqual(ROOMS.map((room) => [room.name, room.type]).sort())
  for (const expected of ROOMS) {
    const room = rooms.find((x) => x.name === expected.name)!
    const area = regions.get(room.id)?.area
    expect(area, `${expected.name} 영역이 닫힌다`).toBeDefined()
    expect(Math.abs(area! - innerArea(expected)) / innerArea(expected), expected.name).toBeLessThan(0.04)
  }
  expect(Object.keys(after.openings)).toHaveLength(7)
  expect(Object.keys(after.fixtures).length).toBeGreaterThanOrEqual(3)
}

/**
 * 직접 만든 도면 3종(fixtures/recognition/drawings)을 실제 Claude API(claude-sonnet-5-5, 지시문 2판)로 보낸 기록이다.
 * 기록은 prototypes/m4-1/src/record-drawings.ts로 만들었고, 제품 실행 함수로 다시 돌려 후처리까지 거친다. 네트워크를 쓰지 않는다.
 * 손으로 만든 응답(replay.test.ts)과 달리 실제 모델은 낙서를 벽·방·설비로 읽지 않았고, 덧쓴 치수는 값을 비워 두었다.
 * 지시문 판이 올라도 이 기록은 그대로 둔다(그 판의 응답으로 후처리를 시험한다). 다시 만들려면 유료 호출과 사용자 승인이 필요하다.
 */
describe('실제 API 기록 재현 (M4-6 기준 7)', () => {
  it('깨끗한 도면', async () => {
    const got = await run('clean')
    expectHouse(got)
    expect(got.draft.notices).toEqual([])
    expect(got.draft.chains.map((c) => c.status)).toEqual(['ok', 'ok', 'ok', 'ok'])
    expect(got.draft.dimensions.every((d) => d.source === 'ai')).toBe(true)
  })

  it('치수가 가려진 도면: 가린 치수 3개를 사슬로 계산한다', async () => {
    const got = await run('occluded')
    expectHouse(got)
    const computed = got.draft.dimensions.filter((d) => d.source === 'document').map((d) => d.valueMm).sort()
    expect(computed).toEqual([1400, 2700, 6000])
    expect(got.draft.notices.map((n) => n.code)).toEqual(['CHAIN_COMPUTED', 'CHAIN_COMPUTED', 'CHAIN_COMPUTED'])
    // 인쇄가 끊긴 y=430 벽이 한 줄로 이어진다.
    const y = Object.values(got.applied.scene.walls).filter((w) => w.start.y === w.end.y && Math.abs(w.start.y - 4300) <= 150)
    expect(y).toHaveLength(1)
  })

  it('낙서가 있는 도면: 낙서는 초안에 들어오지 않고 덧쓴 치수는 사슬로 계산한다', async () => {
    const got = await run('scribbled')
    expectHouse(got)
    const response = got.result.value
    // 낙서 글자는 방이 아니고, 거실에 그린 변기 모양은 설비가 아니다.
    expect(response.rooms).toHaveLength(6)
    expect(response.fixtures.filter((f) => f.kind === 'toilet')).toHaveLength(1)
    // 2400에 줄을 긋고 3400을 덧쓴 치수는 읽지 않고(값 없음) 아래 사슬에서 2400으로 계산한다.
    const computed = got.draft.dimensions.filter((d) => d.source === 'document').map((d) => d.valueMm)
    expect(computed).toEqual([2400])
    expect(got.draft.chains.find((c) => c.chain === 'bottom')?.status).toBe('computed')
  })
})
