import { makeChoice, type Commit, type MergeConflict } from '@home-renderer/history/core'
import { emptyScene, type Scene, type WireChange } from '@home-renderer/scene-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MergeWorkers, MergeRunnerError, inProcessMergeRunner, type MergeRunner } from '../../src/history/merge-runner.ts'
import type { Browser } from '../helpers.ts'
import { LiveClient, sleep } from '../rooms/helpers.ts'
import { newRequestId, startHistory, type HistoryHarness } from './helpers.ts'

/**
 * M5-6 기준 7: 무거운 병합 계산(계획, 검사)이 다른 방을 멈추지 않는다.
 * 최악의 장면: 긴 벽 하나에 문·창 1,399개가 한곳에 겹친다(저장 한도 안). 병합 검사(validateScene 세 번과 새 문제 비교)가
 * 개발용 Mac에서 2초를 넘는다(bench/merge-worst.ts의 E). 계산을 작업자 스레드에서 하므로 그동안 다른 방의 확정이 300ms 안이다.
 */
const L = 'level-1'
function worstScene(openings = 1399): Scene {
  const s = emptyScene()
  s.levels[L] = { id: L, name: '1층', elevation: 0, ceilingHeight: 2300 }
  s.walls.w = { id: 'w', levelId: L, start: { x: 0, y: 0 }, end: { x: 100000, y: 0 }, thickness: 100 }
  s.walls.light = { id: 'light', levelId: L, start: { x: 0, y: 5000 }, end: { x: 3000, y: 5000 }, thickness: 100 }
  for (let i = 0; i < openings; i++) {
    s.openings[`o${i}`] = { id: `o${i}`, position: { wallId: 'w', x: 50000, y: 0 }, kind: 'window', width: 800, height: 1000, sillHeight: 900 }
  }
  return s
}

const move = (field: 'start' | 'end', x: number): WireChange => ({ type: 'patch', kind: 'walls', id: 'w', set: { [field]: { x, y: 0 } }, unset: [] })

let t: HistoryHarness
let runner: MergeRunner | null = null
afterEach(async () => {
  await t?.close()
  await runner?.close()
  runner = null
})

async function tab(b: Browser, branchId: string) {
  const client = await LiveClient.open(b, t.live(branchId))
  await client.hello()
  return client
}

async function prepare() {
  const room = (await t.manager.open(t.f.spaceId, 'main'))!
  await room.replace('merge', () => ({ scene: worstScene(), write: () => ({ result: undefined }) }))
  const base = (await t.commit(t.f.owner, '처음')).data.commit as Commit
  const branch = async (name: string) =>
    (await t.f.owner.request('POST', t.api('/branches'), { json: { name, from: base.id, requestId: newRequestId() } })).data.branch.id as string
  const source = await branch('벽 끝')
  const other = await branch('다른 방')
  const onSource = await tab(t.f.owner, source)
  const edit = async (client: LiveClient, changes: WireChange[]) => {
    const sent = client.submit(changes)
    expect((await client.result(sent.opNo, client.clientId, 10_000)).type).toBe('confirm')
  }
  await edit(onSource, [move('start', 10)])
  const sourceHead = (await t.commit(t.f.owner, '벽 시작 옮김', { branchId: source })).data.commit as Commit
  const onMain = await tab(t.f.owner, 'main')
  await edit(onMain, [move('end', 99990)])
  // '다른 방'에 병합할 가벼운 브랜치: 벽 하나를 더한다.
  const small = await branch('가벼운 안')
  const onSmall = await tab(t.f.owner, small)
  await edit(onSmall, [{ type: 'put', kind: 'walls', entity: { id: 'extra', levelId: L, start: { x: 0, y: 9000 }, end: { x: 3000, y: 9000 }, thickness: 100 } }])
  const smallHead = (await t.commit(t.f.owner, '벽 하나', { branchId: small })).data.commit as Commit
  const light = await tab(t.f.writer, other)
  return {
    base, source, sourceHead, other, small, smallHead, light,
    close: () => { for (const c of [onSource, onMain, onSmall, light]) c.socket.close() },
  }
}

/** fn이 도는 동안 다른 방(브랜치)에서 20ms마다 편집해 확정까지 걸린 시간의 최댓값 */
async function lightLatency(light: LiveClient, fn: () => Promise<unknown>) {
  let stop = false
  const times: number[] = []
  const loop = (async () => {
    let n = 0
    while (!stop) {
      const started = performance.now()
      const sent = light.submit([{ type: 'patch', kind: 'walls', id: 'light', set: { thickness: 100 + (++n % 50) }, unset: [] }])
      const result = await light.result(sent.opNo, light.clientId, 30_000)
      expect(result.type).toBe('confirm')
      times.push(performance.now() - started)
      await sleep(20)
    }
  })()
  const started = performance.now()
  const value = await fn()
  const ms = performance.now() - started
  stop = true
  await loop
  return { value, ms, max: Math.max(...times), count: times.length }
}

describe('무거운 병합 계산이 다른 방을 멈추지 않는다(M5-6 기준 7)', () => {
  it('최악의 장면에서 미리보기와 병합을 하는 동안 다른 방의 확정이 300ms 안이다', { timeout: 120_000, retry: 2 }, async () => {
    runner = new MergeWorkers()
    t = await startHistory({ merges: runner })
    const { base, source, sourceHead, light, close } = await prepare()
    const shown = await lightLatency(light, () => t.f.owner.request('POST', t.api('/branches/main/merge/preview'), { json: { source: { branchId: source } } }))
    const preview = (shown.value as { data: { conflicts: MergeConflict[]; outcome: unknown } }).data
    if (process.env.ROOM_REPORT) console.log('미리보기', Math.round(shown.ms), 'ms, 다른 방 최대', Math.round(shown.max), 'ms', shown.count, '번')
    expect(shown.max).toBeLessThan(300)
    expect(shown.count).toBeGreaterThan(3)
    // 양쪽이 벽의 다른 끝을 옮겨 문·창이 벽 밖으로 나가는지 보는 기하 묶음이 생긴다. 고를 것이 있으면 보내는 쪽으로 고른다.
    const choices = preview.conflicts.map((c) => makeChoice(c, 'theirs'))
    const merged = await lightLatency(light, () => t.f.owner.request('POST', t.api('/branches/main/merge'), {
      json: { source: { branchId: source }, sourceHead: sourceHead.id, expectedHead: base.id, choices, requestId: newRequestId() },
    }))
    if (process.env.ROOM_REPORT) console.log('병합', Math.round(merged.ms), 'ms, 다른 방 최대', Math.round(merged.max), 'ms')
    expect((merged.value as { status: number }).status).toBe(201)
    expect(merged.max).toBeLessThan(300)
    close()
  })

  it('다른 곳의 무거운 미리보기가 도는 동안 이 방의 병합 계산은 그 뒤에 줄 서지 않는다', { timeout: 120_000, retry: 2 }, async () => {
    runner = new MergeWorkers()
    t = await startHistory({ merges: runner })
    const { base, source, other, small, smallHead, light, close } = await prepare()
    const heavy = t.f.owner.request('POST', t.api('/branches/main/merge/preview'), { json: { source: { branchId: source } } })
    await sleep(300)
    const merged = await lightLatency(light, () => t.f.owner.request('POST', t.api(`/branches/${other}/merge`), {
      json: { source: { branchId: small }, sourceHead: smallHead.id, expectedHead: base.id, choices: [], requestId: newRequestId() },
    }))
    if (process.env.ROOM_REPORT) console.log('무거운 미리보기 중 다른 방 병합', Math.round(merged.ms), 'ms, 그 방 최대', Math.round(merged.max), 'ms')
    expect((merged.value as { status: number }).status).toBe(201)
    expect(merged.max).toBeLessThan(300)
    expect(merged.ms).toBeLessThan(1000)
    expect((await heavy).status).toBe(200)
    close()
  })

  it('줄에서 기다린 시간도 한도에 든다', { timeout: 60_000 }, async () => {
    const workers = new MergeWorkers({ checkMs: 20_000, computeMs: 200 })
    runner = workers
    const scene = worstScene()
    const moved = structuredClone(scene)
    moved.walls.w!.end = { x: 99990, y: 0 }
    // 무거운 검사가 하나뿐인 미리보기 스레드를 잡는다. 검사 자체의 결과는 이 시험의 대상이 아니다.
    // 부하 때는 스레드를 띄우는 시간과 검사가 길어져 검사 한도(20초)를 넘을 수 있으므로 TIMEOUT도 받는다.
    let slowDone = false
    const slow = workers.check({ ours: scene, theirs: scene, result: moved })
      .then(() => 'ok', (error: MergeRunnerError) => error.code)
      .finally(() => { slowDone = true })
    await sleep(50)
    // 줄에서 기다리다 한도를 넘어 TIMEOUT이고(차례를 얻은 뒤의 한도가 아니다), 앞의 검사가 끝나기를 기다리지 않았다.
    // 걸린 시간을 절대값으로 재면 부하 때 이벤트 루프가 늦어 흔들리므로 무엇이 먼저 끝났는지로 본다.
    await expect(workers.compute({ base: scene, ours: scene, theirs: scene, choices: [] }, 'preview'))
      .rejects.toMatchObject({ code: 'TIMEOUT', message: expect.stringContaining('차례를 기다림') })
    expect(slowDone).toBe(false)
    expect(['ok', 'TIMEOUT']).toContain(await slow)
  })

  it('스레드를 띄우는 시간은 한도에 넣지 않는다', { timeout: 60_000 }, async () => {
    const workers = new MergeWorkers({ checkMs: 1000 })
    runner = workers
    // 개발용 Mac에서 검사에 수십 ms 걸리는 장면. 띄우는 시간이 한도에 들면 남은 한도가 0이라 이 검사가 끝나기 전에 TIMEOUT이다.
    const scene = worstScene(200)
    const moved = structuredClone(scene)
    moved.walls.w!.end = { x: 99990, y: 0 }
    // 미리보기 줄은 미리 띄우지 않으므로 이 요청이 새 스레드를 띄운다. 띄우는 데 10초가 걸린 것처럼 시계를 민다
    // (부하 때 실제로 수 초 걸린다). 요청이 스레드를 기다리기 시작한 뒤, 스레드가 준비되기 전에 민다.
    const realNow = performance.now.bind(performance)
    let shift = 0
    vi.spyOn(performance, 'now').mockImplementation(() => realNow() + shift)
    try {
      const checked = workers.check({ ours: scene, theirs: scene, result: moved })
      setImmediate(() => { shift = 10_000 })
      expect(await checked).toEqual(await inProcessMergeRunner().check({ ours: scene, theirs: scene, result: moved }))
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('작업자는 한도를 넘으면 스레드째 끝내고 다음 요청은 새 스레드로 한다', { timeout: 60_000 }, async () => {
    const workers = new MergeWorkers({ checkMs: 300 })
    runner = workers
    const scene = worstScene()
    const moved = structuredClone(scene)
    moved.walls.w!.end = { x: 99990, y: 0 }
    await expect(workers.check({ ours: scene, theirs: scene, result: moved })).rejects.toMatchObject({ code: 'TIMEOUT' })
    const small = emptyScene()
    expect(await workers.check({ ours: small, theirs: small, result: small })).toEqual({ check: { structural: [], review: [] }, diff: [] })
    expect(new MergeRunnerError('BUSY', 'x').code).toBe('BUSY')
    // 같은 스레드 계산과 같은 결과다.
    const input = { base: scene, ours: moved, theirs: scene, choices: [] }
    expect(await workers.compute(input, 'room')).toEqual(await inProcessMergeRunner().compute(input, 'room'))
  })
})
