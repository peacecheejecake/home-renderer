import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PartsCase, Workspace } from '../manifest.ts'
import { partsPlan, z, type PartsResponse } from '../product.ts'
import type { Replayed } from '../replay.ts'
import { partsItem } from '../requests.ts'

/**
 * 부품 제안 채점(계획 M4-1 5번 끝). 검사 통과율은 제품의 partsPlan(부품 형식, 모든 크기에서 범위 안·뒤집힘 없음)으로 잰다.
 * '알아볼 만함'(1: 알아볼 수 없음, 2: 대략 비슷함, 3: 알아볼 만함)은 사람이 본다. 사람이 볼 부품 목록을 review/에 쓰고,
 * 점수는 ratings.json({"사례/모델": 1|2|3})에서 읽는다.
 */
export const ratingsSchema = z.record(z.string(), z.union([z.literal(1), z.literal(2), z.literal(3)]))

export interface PartsScore {
  readonly passed: boolean
  readonly rejected: readonly string[]
  readonly parts: number
  readonly rating: 1 | 2 | 3 | null
}

export function scoreParts(ws: Workspace, c: PartsCase, replayed: Replayed): PartsScore {
  const result = replayed.finished as { response: PartsResponse }
  const plan = partsPlan(partsItem(c), result.response)
  const id = `${c.id}/${replayed.call.model}`
  const review = join(ws.dir, 'review')
  mkdirSync(review, { recursive: true })
  writeFileSync(join(review, `${c.id}--${replayed.call.model}.json`), JSON.stringify({ case: id, parts: plan.parts, rejected: plan.rejected }, null, 1))
  const path = join(ws.dir, 'ratings.json')
  const ratings = existsSync(path) ? ratingsSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) : {}
  return { passed: plan.rejected.length === 0, rejected: plan.rejected.map((r) => r.kind), parts: plan.parts.length, rating: ratings[id] ?? null }
}
