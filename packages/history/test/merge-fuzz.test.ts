import { sameEntity } from '@home-renderer/scene-core'
import { describe, expect, it } from 'vitest'
import { planMerge } from '../src/core.ts'
import { crissCross } from './merge-support/crisscross.ts'
import { branches, checkProperties, openEndsByChoice } from './merge-support/properties.ts'
import { makeRng } from './merge-support/rng.ts'

/**
 * 병합 무작위 성질 시험(M5-3 기준 2). 정해 둔 시드와, 돌릴 때마다 다른 시드 몇 개를 함께 돌린다.
 * 실패하면 메시지의 시드로 `node test/merge-support/fuzz.ts --seed N --verbose`를 돌려 같은 결과를 본다.
 * 길게 돌릴 때는 같은 파일을 --from, --to로 쓴다(M5-3 결과는 m5.md 10장).
 */

const STEPS = 12
/** 이번 실행만의 시드. 시험마다 다른 경우를 조금씩 더 본다. */
const RANDOM_START = 100_000 + Math.floor(Math.random() * 1_000_000)

function propertiesHold(seed: number) {
  const { base, ours, theirs } = branches(seed, STEPS)
  const failures = checkProperties(base, ours, theirs, makeRng(seed * 31)).failures
  expect(failures, `시드 ${seed}(node test/merge-support/fuzz.ts --seed ${seed} --verbose)`).toEqual([])
}

describe('병합 성질(무작위)', () => {
  it('같은 시드는 같은 장면을 만든다', () => {
    expect(sameEntity(branches(7, STEPS).theirs, branches(7, STEPS).theirs)).toBe(true)
  })

  it('시제품에서 찾은 시드(130, 255, 2874)의 회귀 시험', () => {
    for (const seed of [130, 255, 2874]) propertiesHold(seed)
  })

  it('시드 1~150에서 모든 성질이 성립한다', () => {
    for (let seed = 1; seed <= 150; seed++) propertiesHold(seed)
  }, 30_000)

  it(`이번 실행의 무작위 시드 ${RANDOM_START}부터 30개에서 모든 성질이 성립한다`, () => {
    for (let seed = RANDOM_START; seed < RANDOM_START + 30; seed++) propertiesHold(seed)
  }, 30_000)
})

describe('기하 묶음(무작위 모서리·벽 이동)', () => {
  it('어느 쪽을 골라도 새 OPEN_END가 없다(시드 1~150, 시제품의 회귀 시드 221·368·1217·1520·1684·1746)', () => {
    for (const seed of [221, 368, 1217, 1520, 1684, 1746]) {
      for (let i = 0; i < 10; i++) expect(openEndsByChoice(...three(seed), makeRng(seed * 100 + i)).fresh, `시드 ${seed}`).toBe(0)
    }
    for (let seed = 1; seed <= 150; seed++) {
      expect(openEndsByChoice(...three(seed), makeRng(seed)).fresh, `시드 ${seed}`).toBe(0)
    }
  }, 30_000)
})

describe('기하 묶음을 넓히는 문제(회귀 시드)', () => {
  const structural = (seed: number) => {
    const { base, ours, theirs } = branches(seed, STEPS)
    return planMerge(base, ours, theirs).conflicts.filter((c) => c.reason === 'structure').flatMap((c) => c.issues!.map((i) => i.code))
  }

  it('필드별로 합치면 선이 겹치게 되는 묶음은 전체를 묻는다(시드 48, 64, 74)', () => {
    for (const seed of [48, 64, 74]) expect(structural(seed), `시드 ${seed}`).toEqual(['OVERLAPPING_LINES'])
  })

  it('이미 한 끝이 열린 선의 다른 끝이 새로 열리는 것도 묶음 전체를 묻는다(시드 394, 1798)', () => {
    // 열린 끝을 선 단위로만 비교하면 두 시드 모두 이 문제를 놓친다(1798은 충돌이 하나도 없다).
    for (const seed of [394, 1798]) expect(structural(seed), `시드 ${seed}`).toEqual(['OPEN_END'])
  })
})

function three(seed: number) {
  const { base, ours, theirs } = branches(seed, 6, 'geometry')
  return [base, ours, theirs] as const
}

describe('엇갈린 병합', () => {
  it('두 브랜치가 서로를 병합한 뒤 다시 병합하면 가상 조상을 써서 변경을 조용히 잃지 않는다(시드 1~25)', async () => {
    for (let seed = 1; seed <= 25; seed++) {
      const out = await crissCross(seed)
      expect(out.candidates, `시드 ${seed}`).toBe(2)
      expect(out.virtual).toBe(true)
      expect(out.lost, `시드 ${seed}`).toEqual([])
    }
  }, 30_000)
})
