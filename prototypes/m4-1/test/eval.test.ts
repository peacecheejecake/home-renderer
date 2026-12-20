// 실측 도구 전체를 가짜 응답으로 확인한다. 외부 요청은 없다(가짜 전송만 쓰고, 전역 fetch를 막는다).
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { Workspace } from '../src/manifest.ts'
import { compareWithApproved, formatPlan, makePlan, type EvalPlan } from '../src/plan.ts'
import {
  SYNTHETIC_HOUSE, addEntity, applyChanges, createAnthropicTransport, emptyScene, fakeMessage, loadCanvas, readImageInfo, synthesizeRoomPhoto,
  syntheticFloorplanResponse, syntheticRoomRegions, type AiTransport, type Scene,
} from '../src/product.ts'
import { RecordStore } from '../src/records.ts'
import { ApprovalError, recordsDir, runPlan } from '../src/run.ts'
import { scoreAll } from '../src/score/index.ts'
import { mergeTiles, refineWalls, register, transformResponse } from '../src/score/floorplan.ts'
import { tileBoxes } from '../src/images.ts'

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKE-test-only'
const realFetch = globalThis.fetch

before(() => {
  globalThis.fetch = (() => { throw new Error('시험 중 외부 요청') }) as typeof fetch
})
after(() => { globalThis.fetch = realFetch })

// ---- 합성 자료 ----

async function png(width: number, height: number, draw: (ctx: any) => void): Promise<Uint8Array> {
  const { createCanvas } = loadCanvas()
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  draw(ctx)
  return new Uint8Array(await canvas.encode('png'))
}

const FP = { width: 900, height: 600 }
const side = Math.min(FP.width, FP.height) * 0.8
const pxPerMm = side / SYNTHETIC_HOUSE.width
const origin = { x: (FP.width - side) / 2, y: (FP.height - SYNTHETIC_HOUSE.depth * pxPerMm) / 2 }

/** syntheticFloorplanResponse가 그리는 집과 같은 정답 장면 */
function truthScene(): Scene {
  let s = emptyScene()
  const put = (kind: any, e: any) => { s = applyChanges(s, addEntity(s, kind, e)) }
  put('levels', { id: 'L', name: '1층', elevation: 0, ceilingHeight: 2400 })
  const wall = (id: string, a: [number, number], b: [number, number], t: number) =>
    put('walls', { id, levelId: 'L', start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: t, provenance: { start: { source: 'document' }, end: { source: 'document' } } })
  wall('top', [0, 0], [9000, 0], 200)
  wall('right', [9000, 0], [9000, 6000], 200)
  wall('bottom', [9000, 6000], [0, 6000], 200)
  wall('left', [0, 6000], [0, 0], 200)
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

const screenshotResponse = (n: number) => ({
  screenshots: Array.from({ length: n }, (_, i) => ({ image: i, product: 'p1', box: { x: 10, y: 10, width: 200, height: 200 } })),
  products: [{
    key: 'p1', name: '식탁', category: 'table', brand: null, price: null, color: null, options: [],
    dimensions: [
      { image: 0, text: 'W120cm', value: 120, unit: 'cm', axis: 'width', scope: 'overall', label: null, option: null, confidence: 0.9 },
      { image: 0, text: 'D80cm', value: 80, unit: 'cm', axis: 'depth', scope: 'overall', label: null, option: null, confidence: 0.9 },
      { image: 1, text: '높이 750', value: 750, unit: null, axis: 'height', scope: 'overall', label: null, option: null, confidence: 0.8 },
    ],
    confidence: 0.9,
  }],
})

const partsResponse = {
  parts: [
    { type: 'box', name: '상판', x: { from: { ratio: 0, mm: 0 }, to: { ratio: 1, mm: 0 } }, y: { from: { ratio: 0, mm: 0 }, to: { ratio: 1, mm: 0 } }, z: { from: { ratio: 1, mm: -30 }, to: { ratio: 1, mm: 0 } }, color: null },
    { type: 'box', name: '다리', x: { from: { ratio: 0, mm: 0 }, to: { ratio: 0, mm: 50 } }, y: { from: { ratio: 0, mm: 0 }, to: { ratio: 0, mm: 50 } }, z: { from: { ratio: 0, mm: 0 }, to: { ratio: 1, mm: -30 } }, color: null },
  ],
  module: [], estimates: { width: null, depth: null, height: null }, confidence: 0.8,
}

const FULL_OUTPUT = 1200
const TILE_OUTPUT = 300

/** 요청(params)을 보고 기능에 맞는 가짜 응답 본문과 출력 토큰 수를 낸다 */
function fakeBody(params: any): { body: unknown; output: number } {
  const content = params.messages[0]!.content as any[]
  const images = content.filter((b) => b.type === 'image').map((b) => readImageInfo(new Uint8Array(Buffer.from(b.source.data, 'base64')))!)
  const schema = JSON.stringify(params.output_config?.format)
  // 조각(전체와 크기가 다른 평면도)은 빈 응답이다. 조각 좌표 옮기기는 아래 보조 함수 시험이 따로 본다.
  if (schema.includes('"walls"')) {
    const i = images[0]!
    return i.width === FP.width && i.height === FP.height
      ? { body: syntheticFloorplanResponse(i), output: FULL_OUTPUT }
      : { body: { dimensions: [], walls: [], openings: [], rooms: [], fixtures: [] }, output: TILE_OUTPUT }
  }
  if (schema.includes('"surfaces"')) return { body: syntheticRoomRegions(images[0]!, { furniture: true }), output: FULL_OUTPUT }
  if (schema.includes('"screenshots"')) return { body: screenshotResponse(images.length), output: FULL_OUTPUT }
  if (schema.includes('"estimates"')) return { body: partsResponse, output: FULL_OUTPUT }
  throw new Error('모르는 기능')
}

/** 보낸 이미지와 지시문을 보고 기능에 맞는 가짜 응답을 낸다. 호출 수와 받은 요청을 센다 */
function fakeTransport() {
  const seen: { model: string; text: string }[] = []
  const transport: AiTransport = {
    async createMessage(params) {
      seen.push({ model: params.model, text: JSON.stringify(params.system).slice(0, 40) })
      const { body, output } = fakeBody(params)
      return fakeMessage({ body, model: params.model, usage: { input_tokens: 3000, output_tokens: output } })
    },
    async countTokens() { return { input_tokens: 0 } },
  }
  return { transport, seen }
}

const near = (got: number, want: number) => assert.ok(Math.abs(got - want) < 1e-9, `${got} != ${want}`)

/** Messages API 스트리밍 응답(SSE) 한 벌 */
function sseResponse(model: string, text: string, output: number): Response {
  const events: [string, unknown][] = [
    ['message_start', { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: output } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  const body = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_test' } })
}

// ---- 작업 폴더 ----

let ws: Workspace
let tmp: string

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'm4-1-test-'))
  ws = { samples: join(tmp, 'samples'), dir: join(tmp, 'samples', 'm4-1') }
  mkdirSync(join(ws.dir, 'truth'), { recursive: true })
  writeFileSync(join(ws.samples, 'plan.png'), await png(FP.width, FP.height, (ctx) => {
    ctx.strokeStyle = '#000000'
    ctx.lineWidth = 6
    ctx.strokeRect(origin.x, origin.y, 9000 * pxPerMm, 6000 * pxPerMm)
  }))
  const photo = synthesizeRoomPhoto({ floor: '#b08a62', wall: '#e6dccb', ceiling: '#f4f2ee', furniture: true })
  const { createCanvas } = loadCanvas()
  const c = createCanvas(photo.pixels.width, photo.pixels.height)
  const ctx = c.getContext('2d')
  const data = ctx.createImageData(photo.pixels.width, photo.pixels.height)
  data.data.set(photo.pixels.data)
  ctx.putImageData(data, 0, 0)
  writeFileSync(join(ws.samples, 'room.png'), new Uint8Array(await c.encode('png')))
  writeFileSync(join(ws.samples, 'shot1.png'), await png(390, 844, () => {}))
  writeFileSync(join(ws.samples, 'shot2.png'), await png(390, 844, () => {}))
  writeFileSync(join(ws.samples, 'chair.png'), await png(400, 400, () => {}))

  writeFileSync(join(ws.dir, 'truth', 'scene.json'), JSON.stringify(truthScene()))
  const far = { x: origin.x + 9000 * pxPerMm, y: origin.y + 6000 * pxPerMm }
  writeFileSync(join(ws.dir, 'truth', 'plan.json'), JSON.stringify({
    scene: 'm4-1/truth/scene.json', levelId: 'L',
    registration: [{ plan: { x: 0, y: 0 }, pixel: origin }, { plan: { x: 9000, y: 6000 }, pixel: far }],
    dimensions: [{ valueMm: 9000 }, { valueMm: 5000 }, { valueMm: 4000 }, { valueMm: 6000 }, { valueMm: 9000 }],
  }))
  writeFileSync(join(ws.dir, 'truth', 'room.json'), JSON.stringify({ floor: '#b08a62', wall: '#e6dccb', ceiling: '#f4f2ee' }))
  writeFileSync(join(ws.dir, 'truth', 'shots.json'), JSON.stringify({ products: [{ images: [0, 1], width: 1200, depth: 800, height: 750 }] }))
  writeFileSync(join(ws.dir, 'cases.json'), JSON.stringify({
    version: 1,
    models: ['claude-sonnet-5-5', 'claude-opus-5-5'],
    featureModels: { SCREENSHOT: ['claude-sonnet-5-5'], PARTS: ['claude-sonnet-5-5'], PHOTO: ['claude-sonnet-5-5'] },
    cases: [
      { id: 'plan', feature: 'FLOORPLAN', image: 'plan.png', methods: ['full', 'tiles', 'refine'], truth: 'm4-1/truth/plan.json' },
      { id: 'room', feature: 'PHOTO', image: 'room.png', room: 'living', truth: 'm4-1/truth/room.json' },
      { id: 'shots', feature: 'SCREENSHOT', images: ['shot1.png', 'shot2.png'], truth: 'm4-1/truth/shots.json' },
      { id: 'chair', feature: 'PARTS', image: 'chair.png', item: { category: 'table', width: 1200, depth: 800, height: 750 } },
    ],
  }))
})

after(() => rmSync(tmp, { recursive: true, force: true }))

describe('계획과 승인', () => {
  test('계획은 파일별·기능별 호출 수와 최대 비용을 보이고, 같은 입력이면 해시가 같다', async () => {
    const plan = await makePlan(ws)
    // 평면도: 모델 2개 × (전체 1 + 조각 4), 사진·스크린샷·부품: 기본 모델 1회씩
    assert.equal(plan.calls.length, 2 * 5 + 3)
    assert.ok(plan.capMicroUsd > 0)
    assert.equal(plan.capMicroUsd, plan.calls.reduce((s, c) => s + c.maxMicroUsd, 0))
    const text = formatPlan(plan)
    assert.match(text, /plan\.png: 2회/)
    assert.match(text, /FLOORPLAN · claude-opus-5-5: 호출 5회/)
    assert.match(text, /전체: 호출 13회/)
    assert.equal((await makePlan(ws)).hash, plan.hash)
  })

  test('최대 비용은 공식 단가 × (입력 상한 + 최대 출력)이고 형식 재요청 1회를 넣는다', async () => {
    const plan = await makePlan(ws)
    const c = plan.calls.find((x) => x.feature === 'FLOORPLAN' && x.model === 'claude-sonnet-5-5' && x.part === 'full')!
    assert.equal(c.maxMicroUsd, 2 * (c.inputTokensUpper * 2 + c.maxOutputTokens * 10))
  })

  test('사례를 바꾸면 승인한 계획과 달라 아무것도 보내지 않는다', async () => {
    const approved = await makePlan(ws)
    const manifest = JSON.parse(readFileSync(join(ws.dir, 'cases.json'), 'utf8'))
    const changed = { ...manifest, featureModels: { ...manifest.featureModels, PARTS: ['claude-opus-5-5'] } }
    writeFileSync(join(ws.dir, 'cases.json'), JSON.stringify(changed))
    try {
      const { transport, seen } = fakeTransport()
      await assert.rejects(runPlan({ ws, approved, transport }), ApprovalError)
      assert.equal(seen.length, 0)
      const now = await makePlan(ws)
      assert.match(compareWithApproved(now, approved)!, /새 호출: chair\/claude-opus-5-5\/full/)
    } finally {
      writeFileSync(join(ws.dir, 'cases.json'), JSON.stringify(manifest))
    }
  })

  test('상한이 다음 호출의 최대 비용보다 작으면 보내기 전에 멈춘다', async () => {
    const approved = await makePlan(ws)
    const { transport, seen } = fakeTransport()
    const summary = await runPlan({ ws, approved, transport, capMicroUsd: 1 })
    assert.equal(seen.length, 0)
    assert.equal(summary.sent, 0)
    assert.ok(summary.stoppedAt)
  })

  test('승인 상한까지 이어 돌리고, 이미 기록한 호출은 다시 보내지 않는다', async () => {
    const approved: EvalPlan = await makePlan(ws)
    const first = approved.calls[0]!
    const partial = fakeTransport()
    const one = await runPlan({ ws, approved, transport: partial.transport, capMicroUsd: first.maxMicroUsd })
    assert.equal(one.sent, 1)
    assert.ok(one.spentMicroUsd <= one.capMicroUsd)
    const rest = fakeTransport()
    const all = await runPlan({ ws, approved, transport: rest.transport })
    assert.equal(all.stoppedAt, null)
    assert.equal(rest.seen.length, approved.calls.length - 1)
    assert.ok(all.spentMicroUsd <= approved.capMicroUsd)
    const again = fakeTransport()
    const none = await runPlan({ ws, approved, transport: again.transport })
    assert.equal(again.seen.length, 0)
    assert.equal(none.skipped, approved.calls.length)
  })

  test('실제 전송 경로로 보내도 키는 요청 머리글에만 실리고 기록과 진행 출력에는 없다', async () => {
    // 같은 사례를 새 작업 폴더에서 돌린다(앞 시험의 기록을 건너뛰지 않게)
    const ws2: Workspace = { samples: ws.samples, dir: join(ws.samples, 'm4-1-key') }
    mkdirSync(ws2.dir, { recursive: true })
    writeFileSync(join(ws2.dir, 'cases.json'), readFileSync(join(ws.dir, 'cases.json')))
    const keys: string[] = []
    const fetch = (async (_url: string, init: RequestInit) => {
      // 키가 실제로 요청 머리글에 실렸는지 본다(SDK 판에 따라 x-api-key나 authorization에 실린다)
      keys.push([...new Headers(init.headers).values()].some((v) => v.includes(FAKE_KEY)) ? FAKE_KEY : '')
      const params = JSON.parse(String(init.body))
      const { body, output } = fakeBody(params)
      return sseResponse(params.model, JSON.stringify(body), output)
    }) as unknown as typeof globalThis.fetch
    const transport = createAnthropicTransport({ apiKey: FAKE_KEY, fetch })!
    const logs: string[] = []
    const approved = await makePlan(ws2)
    const summary = await runPlan({ ws: ws2, approved, transport, log: (l) => logs.push(l) })
    assert.equal(summary.sent, approved.calls.length)
    assert.ok(keys.length >= approved.calls.length && keys.every((k) => k === FAKE_KEY))
    const files = readdirSync(recordsDir(ws2))
    assert.equal(files.length, approved.calls.length)
    for (const f of files) assert.ok(!readFileSync(join(recordsDir(ws2), f), 'utf8').includes(FAKE_KEY))
    assert.ok(logs.length > 0 && logs.every((l) => !l.includes(FAKE_KEY)))
    const report = await scoreAll(ws2)
    assert.ok(report.cases.every((c) => c.missing.length === 0 && c.failed.length === 0))
  })

  test('계획 파일의 상한을 고쳐도 다시 계산한 상한을 쓴다', async () => {
    const approved = await makePlan(ws)
    const store = new RecordStore(recordsDir(ws))
    const c = approved.calls[0]!
    const saved = store.get(c.key)!
    rmSync(join(recordsDir(ws), `${c.key}.json`))
    try {
      const { transport, seen } = fakeTransport()
      // 해시는 같고 capMicroUsd만 크게 고친 계획. 다른 호출은 모두 기록이 있어 쓴 금액이 거의 상한이다
      const forged = { ...approved, capMicroUsd: approved.capMicroUsd * 100 }
      const summary = await runPlan({ ws, approved: forged, transport })
      assert.equal(summary.capMicroUsd, approved.capMicroUsd)
      assert.equal(seen.length, 1)
    } finally {
      store.put(saved)
    }
  })
})

describe('채점(기록만으로)', () => {
  test('평면도: 정답 축척을 쓰면 벽·문·창·방·설비를 맞히고, 치수 8500은 틀린 읽기로 센다', async () => {
    const report = await scoreAll(ws)
    const plan = report.cases.find((c) => c.caseId === 'plan' && c.model === 'claude-sonnet-5-5')!
    assert.deepEqual(plan.missing, [])
    const full = plan.floorplan!.find((f) => f.method === 'full' && f.mode === 'calibrated')!.score!
    assert.equal(full.walls['150'].recall, 1)
    assert.equal(full.walls['150'].precision, 1)
    assert.equal(full.openings.recall, 1)
    assert.equal(full.rooms.found, 1)
    assert.equal(full.rooms.typeAccuracy, 1)
    assert.equal(full.fixtures.recall, 1)
    assert.equal(full.dimensions.readRecall, 4 / 5)
    assert.equal(full.editRatio, 0)
    const suggested = plan.floorplan!.find((f) => f.method === 'full' && f.mode === 'suggested')!.score!
    assert.ok(suggested.scale.errorPct !== null && suggested.scale.errorPct < 1, `축척 오차 ${suggested.scale.errorPct}`)
    const tiles = plan.floorplan!.find((f) => f.method === 'tiles' && f.mode === 'calibrated')!.score
    assert.deepEqual(tiles, full)
    assert.ok(plan.floorplan!.some((f) => f.method === 'refine'))
  })

  test('사진: 제품 색 계산의 ΔE2000이 작다', async () => {
    const report = await scoreAll(ws)
    const room = report.cases.find((c) => c.caseId === 'room')!
    for (const s of ['floor', 'wall', 'ceiling'] as const) assert.ok(room.photo!.deltaE[s]! < 3, `${s} ΔE ${room.photo!.deltaE[s]}`)
  })

  test('스크린샷: cm는 mm로 맞히고 단위 없는 높이는 되묻는다', async () => {
    const report = await scoreAll(ws)
    const shot = report.cases.find((c) => c.caseId === 'shots')!.screenshot!
    assert.equal(shot.groupingExact, true)
    const outcome = Object.fromEntries(shot.axes.map((a) => [a.axis, a.outcome]))
    assert.deepEqual(outcome, { width: 'correct', depth: 'correct', height: 'asked' })
    assert.equal(shot.partialAsOverall, 0)
  })

  test('부품: 제품 검사를 통과하고 사람이 볼 목록을 쓴다', async () => {
    const report = await scoreAll(ws)
    const parts = report.cases.find((c) => c.caseId === 'chair')!.parts!
    assert.equal(parts.passed, true)
    assert.equal(parts.rating, null)
    writeFileSync(join(ws.dir, 'ratings.json'), JSON.stringify({ 'chair/claude-sonnet-5-5': 3 }))
    assert.equal((await scoreAll(ws)).cases.find((c) => c.caseId === 'chair')!.parts!.rating, 3)
  })

  test('다시 채점해도 같은 점수이고 네트워크를 쓰지 않는다', async () => {
    const a = await scoreAll(ws)
    const b = await scoreAll(ws)
    assert.deepEqual(a, b)
    const row = (part: string) => a.cost.find((r) => r.feature === 'FLOORPLAN' && r.model === 'claude-sonnet-5-5' && r.part === part)!
    assert.equal(row('full').calls, 1)
    assert.equal(row('full').outputTokens.mean, FULL_OUTPUT)
    assert.equal(row('tile').calls, 4)
    assert.equal(row('tile').outputTokens.mean, TILE_OUTPUT)
    // 기능 1회: 조각 방식은 전체 1회 + 조각 4회
    const once = (input: number, output: number, inRate: number, outRate: number) => (input * inRate + output * outRate) / 1e6
    const use = (model: string, method: string) => a.perUse.find((r) => r.feature === 'FLOORPLAN' && r.model === model && r.method === method)!
    const sonnetFull = once(3000, FULL_OUTPUT, 2, 10)
    const sonnetTiles = sonnetFull + 4 * once(3000, TILE_OUTPUT, 2, 10)
    near(use('claude-sonnet-5-5', 'full').costUsd.mean, sonnetFull)
    near(use('claude-sonnet-5-5', 'tiles').costUsd.mean, sonnetTiles)
    assert.equal(use('claude-sonnet-5-5', 'tiles').outputTokens.mean, FULL_OUTPUT + 4 * TILE_OUTPUT)
    assert.equal(a.typicalOutputTokens.FLOORPLAN, FULL_OUTPUT)
    // 월 어림: 평면도 2회 + 사진·스크린샷·부품 10회씩(기본 monthlyUsage), 사진·스크린샷·부품은 sonnet만
    const monthly = (model: string, method: string) => a.monthly.find((m) => m.model === model && m.floorplanMethod === method)!
    near(monthly('claude-sonnet-5-5', 'full').typicalUsd, 2 * sonnetFull + 30 * sonnetFull)
    near(monthly('claude-sonnet-5-5', 'tiles').typicalUsd, 2 * sonnetTiles + 30 * sonnetFull)
    near(monthly('claude-opus-5-5', 'full').typicalUsd, 2 * once(3000, FULL_OUTPUT, 4, 20))
  })

  test('응답 없이 실패한 기록은 기록 없음이 아니라 실패로 알린다', async () => {
    const store = new RecordStore(recordsDir(ws))
    const plan = await makePlan(ws)
    const c = plan.calls.find((x) => x.feature === 'PARTS')!
    const saved = store.get(c.key)!
    store.put({ ...saved, messages: [], result: { ...saved.result, ok: false, errorKind: 'network', usage: [], costMicroUsd: 0 } })
    try {
      const report = await scoreAll(ws)
      const chair = report.cases.find((x) => x.caseId === 'chair')!
      assert.deepEqual(chair.missing, [])
      assert.deepEqual(chair.failed, ['full:network'])
    } finally {
      store.put(saved)
    }
  })

  test('기록이 없는 사례는 빠졌다고 알린다', async () => {
    const store = new RecordStore(recordsDir(ws))
    const plan = await makePlan(ws)
    const c = plan.calls.find((x) => x.feature === 'PHOTO')!
    const saved = store.get(c.key)!
    rmSync(join(recordsDir(ws), `${c.key}.json`))
    try {
      const report = await scoreAll(ws)
      assert.deepEqual(report.cases.find((x) => x.caseId === 'room')!.missing, ['full'])
    } finally {
      store.put(saved)
    }
  })
})

describe('평면도 보조 함수', () => {
  test('registration은 두 점으로 축척과 위치를 낸다', () => {
    const r = register([{ plan: { x: 0, y: 0 }, pixel: { x: 100, y: 50 } }, { plan: { x: 1000, y: 0 }, pixel: { x: 300, y: 50 } }], { x: 20, y: 10 })
    assert.equal(r.mmPerPixel, 5)
    assert.deepEqual(r.position, { x: -400, y: -200 })
    assert.ok(r.residualMm < 1e-9)
  })

  test('조각은 겹쳐 덮고, 안쪽 경계에 걸린 조각 벽은 버린다', () => {
    const boxes = tileBoxes({ width: 100, height: 80 }, 2, 2, 0.1)
    assert.equal(boxes.length, 4)
    assert.ok(boxes[0]!.x + boxes[0]!.width > boxes[1]!.x)
    const empty = { dimensions: [], walls: [], openings: [], rooms: [], fixtures: [] }
    const cut = { ...empty, walls: [{ start: { x: 10, y: 10 }, end: { x: 55, y: 10 }, thickness: 2, confidence: 0.9 }] }
    const merged = mergeTiles(empty, [{ response: cut, box: { x: 0, y: 0, width: 55, height: 44 } }], { width: 100, height: 80 })
    assert.equal(merged.walls.length, 0)
  })

  test('조각 좌표를 전체 좌표로 옮기면 전체 응답과 겹치는 것은 더하지 않고 새것만 더한다', () => {
    const full = syntheticFloorplanResponse(FP)
    const box = { x: 400, y: 250, width: 500, height: 350 }
    // 조각을 2배로 키워 보낸 응답을 흉내 낸다: 전체 좌표 → 조각 좌표(×2)
    const inTile = transformResponse(full, 2, 2, -box.x * 2, -box.y * 2)
    const extra = { ...inTile, rooms: [...inTile.rooms, { text: '다용도실', at: { x: 20, y: 20 }, type: 'utility' as const, confidence: 0.7 }] }
    const back = transformResponse(extra, 0.5, 0.5, box.x, box.y)
    const merged = mergeTiles(full, [{ response: back, box }], FP)
    assert.equal(merged.walls.length, full.walls.length)
    assert.equal(merged.dimensions.length, full.dimensions.length)
    assert.equal(merged.rooms.length, full.rooms.length + 1)
    assert.deepEqual(merged.rooms.at(-1)!.at, { x: 410, y: 260 })
  })

  test('화소 다듬기는 벽을 어두운 선 가운데로 옮긴다', () => {
    const width = 60
    const height = 60
    const data = new Uint8ClampedArray(width * height * 4).fill(255)
    for (let y = 0; y < height; y++) for (let x = 28; x <= 32; x++) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3)
    const r = refineWalls({ dimensions: [], openings: [], rooms: [], fixtures: [], walls: [{ start: { x: 25, y: 5 }, end: { x: 25, y: 55 }, thickness: 5, confidence: 1 }] }, { data, width, height })
    assert.ok(Math.abs(r.walls[0]!.start.x - 30) <= 0.5, `x=${r.walls[0]!.start.x}`)
  })
})
