// 직접 만든 도면 기록 도구를 가짜 전송으로 확인한다. 실제 요청은 없다(전역 fetch를 막는다).
// 기록은 임시 폴더에 쓴다. 저장소의 기록 폴더는 건드리지 않는다.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, afterEach, before, describe, test } from 'node:test'
import { createFakeTransport, fakeApiError, fakeMessage, instantSleep } from '../../../packages/ai/src/testing.ts'
import { floorplanRequestSpec } from '../../../packages/floorplan/src/recognition/index.ts'
import { DRAWING_NAMES } from '../src/drawings.ts'
import { syntheticFloorplanResponse } from '../src/product.ts'
import {
  DEFAULT_CAP_USD, DRAWINGS, RECORD_MODEL, REPO_ROOT, assertSendable, buildDrawingCalls, keepMessage, planDrawings, readRecord, recordPath, sendDrawings,
} from '../src/record-drawings.ts'

const realFetch = globalThis.fetch
const dirs: string[] = []
before(() => {
  globalThis.fetch = (() => { throw new Error('시험 중 외부 요청') }) as typeof fetch
})
after(() => { globalThis.fetch = realFetch })
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** 저장소의 도면 세 장만 옮긴 임시 저장소 */
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'm4-records-'))
  dirs.push(root)
  for (const name of DRAWING_NAMES) {
    const to = join(root, DRAWINGS[name])
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(join(REPO_ROOT, DRAWINGS[name]), to)
  }
  return root
}

const IMAGE = { width: 1200, height: 900 }
const good = (requestId = 'req_secret_header') => fakeMessage({ body: syntheticFloorplanResponse(IMAGE), usage: { input_tokens: 7800, output_tokens: 4900 }, requestId })

describe('보낼 파일', () => {
  test('저장소 밖과 samples/ 아래는 거절한다', () => {
    const root = tempRoot()
    mkdirSync(join(root, 'samples'), { recursive: true })
    writeFileSync(join(root, 'samples', 'plan.png'), 'x')
    assert.throws(() => assertSendable(root, 'samples/plan.png'), /samples/)
    assert.throws(() => assertSendable(root, './samples/../samples/plan.png'), /samples/)
    assert.throws(() => assertSendable(root, 'SAMPLES/plan.png'), /samples/)
    assert.throws(() => assertSendable(root, 'Samples/plan.png'), /samples/)
    assert.throws(() => assertSendable(root, '../outside.png'), /저장소 밖/)
    assert.throws(() => assertSendable(root, '/etc/hosts'), /저장소 밖/)
    // 링크로 samples를 가리켜도 실제 경로로 거절한다.
    symlinkSync(join(root, 'samples', 'plan.png'), join(root, 'link.png'))
    assert.throws(() => assertSendable(root, 'link.png'), /samples/)
    assert.equal(assertSendable(root, DRAWINGS.clean), DRAWINGS.clean)
  })

  test('고정한 세 장은 모두 저장소 안의 1200×900 PNG다', async () => {
    const calls = await buildDrawingCalls(REPO_ROOT)
    assert.deepEqual(calls.map((c) => c.name), ['clean', 'occluded', 'scribbled'])
    for (const c of calls) {
      assert.ok(!c.file.startsWith('samples'))
      assert.equal(c.call.model, RECORD_MODEL)
      assert.equal(c.call.feature, 'FLOORPLAN')
      assert.deepEqual(c.call.images[0]!.sent, IMAGE)
      // 제품과 같은 지시문·최대 출력이다.
      assert.equal(c.call.request.system, floorplanRequestSpec.system)
      assert.equal(c.call.request.maxOutputTokens, floorplanRequestSpec.maxOutputTokens)
    }
    assert.equal(RECORD_MODEL, 'claude-sonnet-5-5')
    assert.equal(new Set(calls.map((c) => c.call.key)).size, 3)
  })

  test('미리보기는 상한 안이고 네트워크를 쓰지 않는다', async () => {
    const { plan } = await planDrawings(tempRoot())
    assert.equal(plan.capMicroUsd, DEFAULT_CAP_USD * 1_000_000)
    assert.ok(plan.lines.every((l) => !l.recorded))
    assert.ok(plan.totalMaxMicroUsd > 0 && plan.totalMaxMicroUsd <= plan.capMicroUsd)
  })

  test('저장소의 기록은 지금 도면·지시문으로 만든 요청과 해시가 같다', async () => {
    // 그림이나 지시문을 바꾸면 여기서 드러난다(기록은 다시 만들지 않으면 그대로 시험에 쓰인다).
    const { plan } = await planDrawings(REPO_ROOT)
    assert.ok(plan.lines.every((l) => l.recorded))
    assert.equal(plan.totalMaxMicroUsd, 0)
  })
})

describe('보내기(가짜 전송)', () => {
  test('세 장을 보내 기록하고, 기록에는 자격·머리글·이미지·지시문이 없다', async () => {
    const root = tempRoot()
    const fake = createFakeTransport([good(), good(), good()])
    const s = await sendDrawings({ root, transport: fake, sleep: instantSleep() })
    assert.deepEqual({ sent: s.sent, skipped: s.skipped, stopped: s.stopped }, { sent: 3, skipped: 0, stopped: null })
    assert.equal(fake.sent.length, 3)
    assert.equal(fake.sent[0]!.model, 'claude-sonnet-5-5')
    for (const name of DRAWING_NAMES) {
      const text = readFileSync(recordPath(root, name), 'utf8')
      const record = readRecord(root, name)!
      assert.equal(record.model, 'claude-sonnet-5-5')
      assert.equal(record.promptVersion, floorplanRequestSpec.promptVersion)
      assert.equal(record.result.ok, true)
      assert.equal(record.messages.length, 1)
      assert.ok(record.result.usage.length > 0)
      assert.ok(!text.includes('req_secret_header'))
      assert.ok(!/authorization|x-api-key|sk-ant/i.test(text))
      assert.ok(!text.includes(floorplanRequestSpec.system.slice(0, 40)))
      const imageBase64 = readFileSync(join(root, DRAWINGS[name])).toString('base64')
      assert.ok(!text.includes(imageBase64.slice(100, 200)))
      // 기록한 응답은 제품 검사를 그대로 통과한다.
      const body = JSON.parse((record.messages[0]!.message.content[0] as { text: string }).text)
      assert.equal(floorplanRequestSpec.parse(body, record.request.image.sent).ok, true)
    }
    // 다시 돌리면 보내지 않는다.
    const again = createFakeTransport([])
    const s2 = await sendDrawings({ root, transport: again })
    assert.deepEqual({ sent: s2.sent, skipped: s2.skipped }, { sent: 0, skipped: 3 })
    assert.equal(again.sent.length, 0)
  })

  test('최대 비용 합이 상한을 넘으면 하나도 보내지 않는다', async () => {
    const root = tempRoot()
    const fake = createFakeTransport([])
    const s = await sendDrawings({ root, transport: fake, capMicroUsd: 500_000 })
    assert.equal(s.stopped, 'cap')
    assert.equal(fake.sent.length, 0)
    assert.ok(DRAWING_NAMES.every((n) => !existsSync(recordPath(root, n))))
  })

  test('자격 오류면 기록하지 않고 멈춘다', async () => {
    const root = tempRoot()
    const fake = createFakeTransport([fakeApiError(401, { type: 'authentication_error' })])
    const s = await sendDrawings({ root, transport: fake, sleep: instantSleep() })
    assert.equal(s.stopped, 'clean')
    assert.equal(s.sent, 0)
    assert.equal(fake.sent.length, 1)
    assert.ok(!existsSync(recordPath(root, 'clean')))
  })

  test('형식이 맞지 않아 다시 요청한 응답은 둘 다 기록한다', async () => {
    const root = tempRoot()
    const fake = createFakeTransport([fakeMessage({ text: '{"walls": 1}' }), good(), good(), good()])
    await sendDrawings({ root, transport: fake, sleep: instantSleep() })
    const record = readRecord(root, 'clean')!
    assert.equal(record.messages.length, 2)
    assert.equal(record.result.ok, true)
    assert.equal(record.result.calls, 2)
  })
})

test('남기는 메시지 칸은 응답 본문과 사용량뿐이다', () => {
  const m = { ...good(), extra: 'x', container: null } as never
  const kept = keepMessage(m) as unknown as Record<string, unknown>
  assert.deepEqual(Object.keys(kept).sort(), ['content', 'id', 'model', 'role', 'stop_details', 'stop_reason', 'stop_sequence', 'type', 'usage'])
})
