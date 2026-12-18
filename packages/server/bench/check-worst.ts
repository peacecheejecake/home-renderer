/**
 * M3-7 기준 7: 방이 하는 유일한 계산인 checkBatch의 최악 시간을 한도 근처의 장면으로 잰다.
 * 사용: node bench/check-worst.ts
 * 결과는 limits.ts의 판단(주 스레드에서 돌리고 방마다 계산 예산을 둔다)의 근거다.
 */
import { checkBatch, emptyScene, type Scene, type WireChange } from '@home-renderer/scene-core'
import { ROOM_LIMITS } from '../src/rooms/limits.ts'
import { scanCost } from '../src/rooms/room.ts'

const L = 'level-1'
function base(): Scene {
  const s = emptyScene()
  s.levels[L] = { id: L, name: '1층', elevation: 0, ceilingHeight: 2300 }
  return s
}
const t = (name: string, scene: Scene, changes: unknown[], conditional = false) => {
  const json = JSON.stringify(changes)
  const t0 = performance.now()
  const parsed = JSON.parse(json)
  const t1 = performance.now()
  const cost = scanCost(scene, parsed)
  const out = checkBatch(scene, parsed as WireChange[], { conditional })
  const t2 = performance.now()
  const room = cost > ROOM_LIMITS.maxScanCost ? '방은 TOO_MANY로 거절' : '방도 검사'
  console.log(name, `bytes=${(json.length / 1e6).toFixed(2)}MB parse=${(t1 - t0).toFixed(1)} check=${(t2 - t1).toFixed(1)}ms`, out.ok ? 'ok' : out.rejection.code, `scan=${cost} ${room}`)
}

/** gen(n)이 만드는 묶음 중 방의 계산량 한도(maxScanCost) 안에서 가장 큰 것을 잰다. */
const atLimit = (name: string, scene: Scene, gen: (n: number) => unknown[]) => {
  let low = 1
  let high = 5000
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const changes = gen(mid)
    if (changes.length <= 5000 && scanCost(scene, changes) <= ROOM_LIMITS.maxScanCost) low = mid
    else high = mid - 1
  }
  t(`${name} (한도 안 최대 n=${low})`, scene, gen(low))
}

// A: 600 thick walls all overlapping (contacts ~180k), patch one
{
  const s = base()
  for (let i = 0; i < 600; i++) s.walls[`w${i}`] = { id: `w${i}`, levelId: L, start: { x: 0, y: i }, end: { x: 10000, y: i + 1 }, thickness: 2000 }
  t('A thick-overlap patch1', s, [{ type: 'patch', kind: 'walls', id: 'w0', set: { thickness: 2100 }, unset: [] }])
  const many = Array.from({ length: 5000 }, (_, i) => ({ type: 'patch', kind: 'walls', id: `w${i % 600}`, set: { thickness: 2000 + (i % 7) }, unset: [] }))
  t('A thick-overlap patch5000', s, many)
}
// B: 300 lines grid crossing (crossings big)
{
  const s = base()
  for (let i = 0; i < 300; i++) s.walls[`h${i}`] = { id: `h${i}`, levelId: L, start: { x: 0, y: i * 100 }, end: { x: 30000, y: i * 100 }, thickness: 100 }
  for (let i = 0; i < 300; i++) s.walls[`v${i}`] = { id: `v${i}`, levelId: L, start: { x: i * 100 + 50, y: -100 }, end: { x: i * 100 + 50, y: 30000 }, thickness: 100 }
  t('B grid 90k crossings patch1', s, [{ type: 'patch', kind: 'walls', id: 'h0', set: { thickness: 120 }, unset: [] }])
}
// C: 2000 entities; 5000 put/remove level pairs
{
  const s = base()
  for (let i = 0; i < 600; i++) s.walls[`w${i}`] = { id: `w${i}`, levelId: L, start: { x: i * 1000, y: 0 }, end: { x: i * 1000 + 900, y: 0 }, thickness: 100 }
  for (let i = 0; i < 1400; i++) s.openings[`o${i}`] = { id: `o${i}`, position: { wallId: `w${i % 600}`, x: 400, y: 0 }, kind: 'window', width: 300, height: 1000, sillHeight: 900 }
  const ch: unknown[] = []
  for (let i = 0; i < 2500; i++) {
    ch.push({ type: 'put', kind: 'levels', entity: { id: `L${i}`, name: 'x', elevation: 0, ceilingHeight: 2300 } })
    ch.push({ type: 'remove', kind: 'levels', id: `L${i}` })
  }
  t('C level put/remove x2500', s, ch)
  const ch2 = Array.from({ length: 5000 }, (_, i) => ({ type: 'remove', kind: 'walls', id: `w${i % 600}` }))
  t('C remove walls', s, ch2)
  const ch3 = Array.from({ length: 5000 }, (_, i) => ({ type: 'patch', kind: 'openings', id: `o${i % 1400}`, set: { width: 300 + (i % 5) }, unset: [] }))
  t('C patch openings x5000', s, ch3)
  t('C remove level', s, [{ type: 'remove', kind: 'levels', id: L }])
}
// D: big puts of placements w/o versions & large names
{
  const s = base()
  const ch = Array.from({ length: 5000 }, (_, i) => ({ type: 'put', kind: 'walls', entity: { id: `n${i}`, levelId: L, start: { x: i, y: 0 }, end: { x: i, y: 5000 }, thickness: 100 } }))
  t('D put 5000 walls', s, ch)
  const name = 'x'.repeat(700)
  const ch2 = Array.from({ length: 5000 }, (_, i) => ({ type: 'put', kind: 'levels', entity: { id: `q${i}`, name, elevation: 0, ceilingHeight: 2300 } }))
  t('D put 5000 levels long names', s, ch2)
}
// E: 같은 묶음에서 층을 만들고 벽 600개를 넣은 뒤 층을 지우기를 되풀이한다. 층을 지울 때마다 벽마다 문·창 1,400개를 훑는다.
{
  const s = base()
  for (let i = 0; i < 600; i++) s.walls[`w${i}`] = { id: `w${i}`, levelId: L, start: { x: i * 1000, y: 0 }, end: { x: i * 1000 + 900, y: 0 }, thickness: 100 }
  for (let i = 0; i < 1400; i++) s.openings[`o${i}`] = { id: `o${i}`, position: { wallId: `w${i % 600}`, x: 400, y: 0 }, kind: 'window', width: 300, height: 1000, sillHeight: 900 }
  const ch: unknown[] = []
  for (let cycle = 0; ch.length + 602 <= 5000; cycle++) {
    const level = `cycle${cycle}`
    ch.push({ type: 'put', kind: 'levels', entity: { id: level, name: 'x', elevation: 0, ceilingHeight: 2300 } })
    for (let i = 0; i < 600; i++) ch.push({ type: 'put', kind: 'walls', entity: { id: `${level}-w${i}`, levelId: level, start: { x: i * 1000, y: 5000 }, end: { x: i * 1000 + 900, y: 5000 }, thickness: 100 } })
    ch.push({ type: 'remove', kind: 'levels', id: level })
  }
  t('E level churn (8 cycles)', s, ch)
}
// F: 층과 그 층의 벽 하나를 넣고 층을 지우기를 되풀이한다. 층마다 문·창 1,400개를 한 번씩 훑는다.
{
  const s = base()
  for (let i = 0; i < 600; i++) s.walls[`w${i}`] = { id: `w${i}`, levelId: L, start: { x: i * 1000, y: 0 }, end: { x: i * 1000 + 900, y: 0 }, thickness: 100 }
  for (let i = 0; i < 1400; i++) s.openings[`o${i}`] = { id: `o${i}`, position: { wallId: `w${i % 600}`, x: 400, y: 0 }, kind: 'window', width: 300, height: 1000, sillHeight: 900 }
  const ch: unknown[] = []
  for (let cycle = 0; ch.length + 3 <= 5000; cycle++) {
    ch.push({ type: 'put', kind: 'levels', entity: { id: `f${cycle}`, name: 'x', elevation: 0, ceilingHeight: 2300 } })
    ch.push({ type: 'put', kind: 'walls', entity: { id: `f${cycle}-w`, levelId: `f${cycle}`, start: { x: 0, y: 5000 }, end: { x: 900, y: 5000 }, thickness: 100 } })
    ch.push({ type: 'remove', kind: 'levels', id: `f${cycle}` })
  }
  t('F level+wall churn x1666', s, ch)
}
// G: 배치 500개가 쓰는 가구 사본을 5,000번 지우려 한다. 지울 때마다 배치를 훑는다.
{
  const s = base()
  s.furnitureVersions.v = { id: 'v', furnitureId: 'f', name: '의자', category: 'chair', options: [], size: { width: 500, depth: 500, height: 800 }, estimated: { width: false, depth: false, height: false }, mount: 'floor', rug: false }
  for (let i = 0; i < 500; i++) {
    s.placements[`p${i}`] = { id: `p${i}`, levelId: L, name: '의자', position: { x: i * 10, y: 0, elevation: 0 }, rotation: 0, size: { width: 500, depth: 500, height: 800 }, item: { type: 'furniture', variantVersionId: 'v' } } as never
  }
  t('G remove used version x5000', s, Array.from({ length: 5000 }, () => ({ type: 'remove', kind: 'furnitureVersions', id: 'v' })))
}

// 한도 안에서 가장 무거운 묶음(방이 실제로 받는 것)
{
  const s = base()
  for (let i = 0; i < 600; i++) s.walls[`w${i}`] = { id: `w${i}`, levelId: L, start: { x: i * 1000, y: 0 }, end: { x: i * 1000 + 900, y: 0 }, thickness: 100 }
  for (let i = 0; i < 1400; i++) s.openings[`o${i}`] = { id: `o${i}`, position: { wallId: `w${i % 600}`, x: 400, y: 0 }, kind: 'window', width: 300, height: 1000, sillHeight: 900 }
  atLimit('F* level+wall churn', s, (n) => Array.from({ length: n }, (_, c) => [
    { type: 'put', kind: 'levels', entity: { id: `f${c}`, name: 'x', elevation: 0, ceilingHeight: 2300 } },
    { type: 'put', kind: 'walls', entity: { id: `f${c}-w`, levelId: `f${c}`, start: { x: 0, y: 5000 }, end: { x: 900, y: 5000 }, thickness: 100 } },
    { type: 'remove', kind: 'levels', id: `f${c}` },
  ]).flat())
  atLimit('C* level put/remove', s, (n) => Array.from({ length: n }, (_, c) => [
    { type: 'put', kind: 'levels', entity: { id: `L${c}`, name: 'x', elevation: 0, ceilingHeight: 2300 } },
    { type: 'remove', kind: 'levels', id: `L${c}` },
  ]).flat())
  atLimit('C* remove walls', s, (n) => Array.from({ length: n }, (_, i) => ({ type: 'remove', kind: 'walls', id: `w${i % 600}` })))
  atLimit('C* put/remove wall pairs', s, (n) => Array.from({ length: n }, (_, c) => [
    { type: 'put', kind: 'walls', entity: { id: `x${c}`, levelId: L, start: { x: 0, y: 7000 }, end: { x: 900, y: 7000 }, thickness: 100 } },
    { type: 'remove', kind: 'walls', id: `x${c}` },
  ]).flat())
}
{
  const s = base()
  s.furnitureVersions.v = { id: 'v', furnitureId: 'f', name: '의자', category: 'chair', options: [], size: { width: 500, depth: 500, height: 800 }, estimated: { width: false, depth: false, height: false }, mount: 'floor', rug: false }
  for (let i = 0; i < 500; i++) {
    s.placements[`p${i}`] = { id: `p${i}`, levelId: L, name: '의자', position: { x: i * 10, y: 0, elevation: 0 }, rotation: 0, size: { width: 500, depth: 500, height: 800 }, item: { type: 'furniture', variantVersionId: 'v' } } as never
  }
  atLimit('G* remove used version', s, (n) => Array.from({ length: n }, () => ({ type: 'remove', kind: 'furnitureVersions', id: 'v' })))
}
