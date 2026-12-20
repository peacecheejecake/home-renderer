/**
 * M5-6 기준 7: 병합 계산(planMerge, 결과, checkMerge의 validateScene 세 번, changesBetween)의 최악 시간을 잰다.
 * 사용: node bench/merge-worst.ts
 * 결과는 병합 계산을 작업자 스레드로 보내는 판단(history/merge-runner.ts)의 근거다.
 */
import { checkMerge, planMerge } from '@home-renderer/history/core'
import { changesBetween, emptyScene, validateScene, type Scene } from '@home-renderer/scene-core'

const L = 'level-1'
const clone = (s: Scene): Scene => structuredClone(s)
function base(): Scene {
  const s = emptyScene()
  s.levels[L] = { id: L, name: '1층', elevation: 0, ceilingHeight: 2300 }
  return s
}

function measure(name: string, b: Scene, ours: Scene, theirs: Scene) {
  const t0 = performance.now()
  const plan = planMerge(b, ours, theirs)
  const t1 = performance.now()
  const choices = Object.fromEntries(plan.conflicts.map((c) => [c.key, 'theirs' as const]))
  const res = plan.resolve(choices)
  const t2 = performance.now()
  if (res.status !== 'ok') throw new Error('unresolved')
  const check = checkMerge(ours, theirs, res.scene)
  const t3 = performance.now()
  const changes = changesBetween(ours, res.scene)
  const t4 = performance.now()
  const v0 = performance.now(); validateScene(ours); const v1 = performance.now()
  console.log(name, `plan=${(t1 - t0).toFixed(1)} resolve=${(t2 - t1).toFixed(1)} check=${(t3 - t2).toFixed(1)} (validate 하나 ${(v1 - v0).toFixed(1)}) changes=${(t4 - t3).toFixed(1)}ms`,
    `conflicts=${plan.conflicts.length} changes=${changes.length} issues=${check.structural.length + check.review.length}`)
}

// A: 두꺼운 벽 600개가 모두 겹친다(접촉 수가 많다). 양쪽이 서로 다른 벽 두께를 바꾼다.
{
  const s = base()
  for (let i = 0; i < 600; i++) s.walls[`w${i}`] = { id: `w${i}`, levelId: L, start: { x: 0, y: i }, end: { x: 10000, y: i + 1 }, thickness: 2000 }
  const o = clone(s); const t = clone(s)
  for (let i = 0; i < 600; i += 2) o.walls[`w${i}`]!.thickness = 2100
  for (let i = 1; i < 600; i += 2) t.walls[`w${i}`]!.thickness = 2200
  measure('A 겹친 두꺼운 벽 600', s, o, t)
}
// C: 겹친 가구 1,999개(가구 충돌 검사)
{
  const s = base()
  s.furnitureVersions.v = { id: 'v', furnitureId: 'f', name: '의자', category: 'chair', options: [], size: { width: 500, depth: 500, height: 800 }, estimated: { width: false, depth: false, height: false }, mount: 'floor', rug: false }
  for (let i = 0; i < 1998; i++) {
    s.placements[`p${i}`] = { id: `p${i}`, levelId: L, name: '의자', position: { x: (i % 40) * 100, y: Math.floor(i / 40) * 100, elevation: 0 }, rotation: 0, size: { width: 500, depth: 500, height: 800 }, item: { type: 'furniture', variantVersionId: 'v' } } as never
  }
  const o = clone(s); const t = clone(s)
  for (let i = 0; i < 1998; i += 2) (o.placements[`p${i}`] as { rotation: number }).rotation = 90
  for (let i = 1; i < 1998; i += 2) (t.placements[`p${i}`] as { rotation: number }).rotation = 45
  measure('C 겹친 가구 1998', s, o, t)
}
// D: 벽 600개와 문·창 1,400개. 한쪽은 모두 지우고 한쪽은 문·창을 고친다(삭제 충돌 많음).
{
  const s = base()
  for (let i = 0; i < 600; i++) s.walls[`w${i}`] = { id: `w${i}`, levelId: L, start: { x: i * 1000, y: 0 }, end: { x: i * 1000 + 900, y: 0 }, thickness: 100 }
  for (let i = 0; i < 1399; i++) s.openings[`o${i}`] = { id: `o${i}`, position: { wallId: `w${i % 600}`, x: i % 600 * 1000 + 450, y: 0 }, kind: 'window', width: 100, height: 1000, sillHeight: 900 }
  const o = clone(s); const t = clone(s)
  for (let i = 0; i < 600; i++) delete o.walls[`w${i}`]
  for (let i = 0; i < 1399; i++) delete o.openings[`o${i}`]
  for (let i = 0; i < 1399; i++) t.openings[`o${i}`]!.height = 1100
  measure('D 전부 지움 대 문·창 고침', s, o, t)
}
// E: 긴 벽 하나에 문·창 1,399개가 한곳에 겹친다. 양쪽이 벽의 다른 끝을 옮긴다(기하 묶음에 문·창이 모두 든다).
{
  const s = base()
  s.walls.w = { id: 'w', levelId: L, start: { x: 0, y: 0 }, end: { x: 100000, y: 0 }, thickness: 100 }
  for (let i = 0; i < 1399; i++) s.openings[`o${i}`] = { id: `o${i}`, position: { wallId: 'w', x: 50000, y: 0 }, kind: 'window', width: 800, height: 1000, sillHeight: 900 }
  const o = clone(s); const t = clone(s)
  o.walls.w!.start = { x: 10, y: 0 }
  t.walls.w!.end = { x: 99990, y: 0 }
  measure('E 한곳에 겹친 문·창 1399', s, o, t)
  const c0 = performance.now(); structuredClone(s); console.log('장면 복사', (performance.now() - c0).toFixed(1), 'ms')
}
