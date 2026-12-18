import type { Confirm } from '@home-renderer/collab'
import type { Reject } from '@home-renderer/collab'
import type { Scene, WireChange } from '@home-renderer/scene-core'
import { afterEach, describe, expect, it } from 'vitest'
import { LEVEL, LiveClient, smallScene, sleep, startRooms, thickness, type RoomHarness } from './helpers.ts'

let r: RoomHarness
afterEach(async () => {
  await r?.close()
})

/** 두꺼운 벽 600개(선 한도)가 모두 서로 맞닿고 겹친다. 맞닿은 쌍 약 18만, 이미 한도를 넘은 장면이다. */
export function overlapScene(): Scene {
  const scene = smallScene()
  scene.walls = {}
  for (let i = 0; i < 600; i++) {
    scene.walls[`t${i}`] = { id: `t${i}`, levelId: LEVEL, start: { x: 0, y: i }, end: { x: 10_000, y: i + 1 }, thickness: 2000 }
  }
  return scene
}

/** 요소 한도(2,000)를 채운 장면: 벽 600개와 문·창 1,400개. 벽을 지울 때마다 checkBatch가 문·창을 모두 훑는다. */
export function crowdedScene(): Scene {
  const scene = smallScene()
  scene.walls = {}
  for (let i = 0; i < 600; i++) {
    scene.walls[`w${i}`] = { id: `w${i}`, levelId: LEVEL, start: { x: i * 1000, y: 0 }, end: { x: i * 1000 + 900, y: 0 }, thickness: 100 }
  }
  for (let i = 0; i < 1400; i++) {
    scene.openings[`o${i}`] = { id: `o${i}`, position: { wallId: `w${i % 600}`, x: 400, y: 0 }, kind: 'window', width: 300, height: 1000, sillHeight: 900 }
  }
  return scene
}

/** 벽을 넣었다 지우기를 n번. 지울 때마다 문·창 1,400개를 훑는다(bench/check-worst.ts의 C*). */
const churn = (n: number, tag: string): WireChange[] => Array.from({ length: n }, (_, c): WireChange[] => [
  { type: 'put', kind: 'walls', entity: { id: `${tag}-${c}`, levelId: LEVEL, start: { x: 0, y: 7000 }, end: { x: 900, y: 7000 }, thickness: 100 } },
  { type: 'remove', kind: 'walls', id: `${tag}-${c}` },
]).flat()

const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)]!

describe('기준 7: 한 방의 무거운 계산이 다른 방을 멈추지 않는다', () => {
  for (const [name, scene, batch] of [
    ['맞닿은 쌍 18만의 장면에 두께 변경 5,000개', overlapScene, (n: number) => Array.from({ length: 5000 }, (_, i) => thickness(`t${i % 600}`, 2000 + ((i + n) % 7)))],
    ['요소 한도를 채운 장면에 계산량 한도 직전의 벽 넣고 지우기', crowdedScene, (n: number) => churn(420, `n${n}`)],
  ] as const) {
    // 시간을 재는 시험이라 다른 패키지의 시험과 함께 돌면 CPU를 나눠 쓰는 만큼 흔들린다. 한 번 넘쳐도 다시 재서 판정한다.
    it(`${name}: 계속 보내도 다른 방의 확정은 300ms 안이고, 그 방은 예산만큼 늦춰진다`, { retry: 2, timeout: 40_000 }, async () => {
      r = await startRooms()
      const other = await r.f.owner.request('POST', '/api/spaces', { json: { name: '무거운 집' } })
      const heavySpace = other.data.id as string
      expect(await r.manager.createWorkingCopy(heavySpace, 'main', scene())).toBe(true)

      const heavy = await LiveClient.open(r.f.owner, r.path('main', heavySpace))
      const light = await LiveClient.open(r.f.writer, r.path())
      await heavy.hello()
      await light.hello()

      const started = performance.now()
      for (let n = 1; n <= 20; n++) heavy.submit(batch(n))
      const heavyFinished = heavy.result(20, heavy.clientId, 30_000).then(() => performance.now() - started)

      const latencies: number[] = []
      while (performance.now() - started < 2500) {
        const sent = performance.now()
        const { opNo } = light.submit([thickness('w1', 100 + (light.opNo % 50))])
        await light.result(opNo, light.clientId, 5000)
        latencies.push(performance.now() - sent)
        await sleep(20)
      }
      const heavyDone = await heavyFinished

      expect((heavy.confirms() as Confirm[]).length).toBe(20)
      if (process.env.ROOM_REPORT) console.log({ name, n: latencies.length, p95: p95(latencies), max: Math.max(...latencies), heavyDone })
      expect(latencies.length).toBeGreaterThan(20)
      expect(p95(latencies)).toBeLessThan(300)
      // 최대는 무거운 묶음 하나(검사와 저장)를 기다린 경우다. 시험 클라이언트도 같은 프로세스라 여유를 둔다.
      expect(Math.max(...latencies)).toBeLessThan(500)
      // 묶음 20개의 계산(하나에 수십 ms)이 계산 예산(25%) 때문에 그보다 길게 퍼진다.
      expect(heavyDone).toBeGreaterThan(1500)
    })
  }

  it('지우기 계산량이 한도를 넘는 묶음은 검사하지 않고 TOO_MANY로 거절하며 연결은 유지한다', { retry: 2 }, async () => {
    r = await startRooms()
    const other = await r.f.owner.request('POST', '/api/spaces', { json: { name: '무거운 집' } })
    await r.manager.createWorkingCopy(other.data.id, 'main', crowdedScene())
    const heavy = await LiveClient.open(r.f.owner, r.path('main', other.data.id))
    await heavy.hello()
    const started = performance.now()
    heavy.submit(churn(2500, 'over'))
    expect(((await heavy.result(1)) as Reject).rejection).toMatchObject({ code: 'TOO_MANY', index: null })
    expect(performance.now() - started).toBeLessThan(200)
    heavy.submit(churn(10, 'ok'))
    expect(await heavy.result(2)).toMatchObject({ type: 'confirm' })
  })
})
