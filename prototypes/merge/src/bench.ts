import os from 'node:os'
import { changesBetween } from './batch.ts'
import { diffScenes } from './diff.ts'
import { editScene } from './edits.ts'
import { newIssues } from './issues.ts'
import { chooseAll, planMerge } from './merge.ts'
import { makeRng, seedIds } from './rng.ts'
import { applyChanges, checkBatch, findStoredSceneProblem, removeEntity, updateEntity, validateScene, type Scene } from './sc.ts'
import { entityCount, gridHouse } from './scenes.ts'

/**
 * 완료 기준 4: 차이 계산, 병합, 검사 시간.
 *   node src/bench.ts
 * 각 항목을 runs번 재고 중앙값과 최댓값(ms)을 낸다.
 */
const round = (n: number) => Math.round(n * 100) / 100

function time<T>(runs: number, fn: () => T): { p50: number; max: number; value: T } {
  const samples: number[] = []
  let value!: T
  for (let i = 0; i < runs; i++) {
    const t = performance.now()
    value = fn()
    samples.push(performance.now() - t)
  }
  samples.sort((a, b) => a - b)
  return { p50: round(samples[Math.floor(samples.length / 2)]!), max: round(samples.at(-1)!), value }
}

/** 모든 가구를 양쪽이 다르게 옮긴 장면(차이가 가장 큰 경우) */
function moveAll(scene: Scene, dx: number): Scene {
  let s = scene
  for (const p of Object.values(scene.placements)) {
    s = applyChanges(s, updateEntity(s, 'placements', p.id, { position: { ...p.position, x: p.position.x + dx } }))
  }
  return s
}

/** 저장 한도(요소 2000개)를 꽉 채운 격자 집: 방 100개, 벽 220개, 문·창 220개, 나머지 가구 */
function storedLimitScene(): Scene {
  let s = gridHouse(10, 10, 15)
  const extra = entityCount(s) - 2000
  const ids = Object.keys(s.placements).sort().slice(0, Math.max(0, extra))
  for (const id of ids) s = applyChanges(s, removeEntity(s, 'placements', id))
  return s
}

function measure(label: string, base: Scene, ours: Scene, theirs: Scene, runs: number) {
  const diff = time(runs, () => diffScenes(base, ours))
  const plan = time(runs, () => planMerge(base, ours, theirs))
  const resolve = time(runs, () => plan.value.resolve())
  const result = resolve.value.scene
  const vO = time(Math.min(runs, 5), () => validateScene(ours))
  const vT = time(Math.min(runs, 5), () => validateScene(theirs))
  const vR = time(Math.min(runs, 5), () => validateScene(result))
  const fresh = time(runs, () => newIssues([...vO.value, ...vT.value], vR.value))
  const batch = time(runs, () => checkBatch(ours, changesBetween(ours, result)))
  const ok = batch.value.ok ? 'ok' : batch.value.rejection.code
  // 충돌을 모두 보내는 쪽으로 고르면 받는 쪽 작업본에서 바꿀 것이 가장 많다.
  const theirsResult = plan.value.resolve(chooseAll(plan.value, 'theirs')).scene
  const theirsChanges = changesBetween(ours, theirsResult)
  const batchTheirs = time(runs, () => checkBatch(ours, changesBetween(ours, theirsResult)))
  const t = (m: { p50: number; max: number }) => ({ p50: m.p50, max: m.max })
  return {
    장면: label,
    요소: entityCount(base),
    '차이 항목': diff.value.length,
    충돌: plan.value.conflicts.length,
    '차이 계산(조상→받는 쪽)': t(diff),
    '병합 계획': t(plan),
    '결과 만들기': t(resolve),
    '검사 validateScene 세 번(받는 쪽, 보내는 쪽, 결과)': { p50: round(vO.p50 + vT.p50 + vR.p50), max: round(vO.max + vT.max + vR.max) },
    '새 문제 비교': t(fresh),
    '묶음 확정(changesBetween + checkBatch)': { ...t(batch), 결과: ok, 변경수: changesBetween(ours, result).length },
    '묶음 확정(모두 보내는 쪽)': { ...t(batchTheirs), 결과: batchTheirs.value.ok ? 'ok' : batchTheirs.value.rejection.code, 변경수: theirsChanges.length },
    '새 구조 문제': fresh.value.length,
  }
}

function main() {
  const rng = makeRng(42)
  seedIds(rng)
  const small = gridHouse(5, 1, 10)
  const big = storedLimitScene()
  console.log(`환경: ${os.cpus()[0]?.model ?? os.arch()}, ${os.cpus().length}코어, ${os.platform()} ${os.arch()}, Node ${process.version}`)
  console.log(`작은 장면: 방 ${Object.keys(small.rooms).length}, 가구 ${Object.keys(small.placements).length}, 요소 ${entityCount(small)}`)
  console.log(`큰 장면: 방 ${Object.keys(big.rooms).length}, 벽 ${Object.keys(big.walls).length}, 문·창 ${Object.keys(big.openings).length}, 가구 ${Object.keys(big.placements).length}, 요소 ${entityCount(big)}, 한도 문제 ${findStoredSceneProblem(big)}`)
  const rows = [
    measure('방 5·가구 50, 양쪽 무작위 편집 20번', small, editScene(small, rng, 20), editScene(small, rng, 20), 50),
    measure('방 5·가구 50, 양쪽이 가구 50개를 모두 옮김', small, moveAll(small, 50), moveAll(small, -50), 50),
    measure('요소 2000, 양쪽 무작위 편집 20번', big, editScene(big, rng, 20), editScene(big, rng, 20), 10),
    measure('요소 2000, 양쪽이 가구 전부를 옮김', big, moveAll(big, 50), moveAll(big, -50), 10),
  ]
  for (const row of rows) console.log(JSON.stringify(row))
}

main()
