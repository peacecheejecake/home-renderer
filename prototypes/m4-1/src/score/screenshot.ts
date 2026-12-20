import { readFileSync } from 'node:fs'
import { samplePath, type ScreenshotCase, type Workspace } from '../manifest.ts'
import { groupScreenshots, z, type ScreenshotReading } from '../product.ts'

/**
 * 스크린샷 채점(계획 M4-1 5번). 읽기 결과를 제품의 묶기·단위 처리(groupScreenshots)에 넣고 나온 양식 제안을 정답과 비교한다.
 * 축마다 결과를 나눈다:
 * - correct: 제안 값이 정답과 같다(정답이 없으면 제안도 없다)
 * - asked: 값을 채우지 않고 되물었다(단위 불분명 등. 잘못 넣지 않았으므로 안전). 선택지는 따로 보지 않는다
 * - wrong: 정답과 다른 값을 제안했다(조용히 틀림). 부분 치수를 전체로 오인한 경우도 여기다
 * - missing: 정답이 있는데 제안도 질문도 없다
 */
/** 정답 치수(mm). null이면 정답이 '치수 없음'(제안하면 틀림), 빠뜨리면 그 축은 채점하지 않는다 */
const axisValue = z.int().positive().nullable().optional()
export const screenshotTruthSchema = z.strictObject({
  products: z.array(z.strictObject({
    /** 이 상품의 스크린샷 번호(보낸 순서, 0부터) */
    images: z.array(z.int().min(0)).min(1),
    width: axisValue, depth: axisValue, height: axisValue,
    /** 내부 칸 등 부분 치수만 있는 상품(3872, 3874, 3875). 전체 치수 제안이 하나라도 있으면 오인이다 */
    partialOnly: z.boolean().default(false),
    /** 옵션별 치수(3877, 3878). 이 축이 옵션 값마다 정해진다 */
    options: z.array(z.strictObject({ axis: z.enum(['width', 'depth', 'height']), values: z.array(z.int().positive()).min(1) })).default([]),
  })).min(1),
})
export type ScreenshotTruth = z.infer<typeof screenshotTruthSchema>

export type AxisOutcome = 'correct' | 'asked' | 'wrong' | 'missing'

export interface ScreenshotScore {
  /** 정답 묶음과 같은 묶음인지(장 번호 집합이 모두 같음) */
  readonly groupingExact: boolean
  /** 장 쌍마다 같은 상품인지의 일치율 */
  readonly groupingPairAccuracy: number | null
  readonly axes: readonly { readonly product: number; readonly axis: string; readonly outcome: AxisOutcome; readonly got: number | null; readonly want: number | null }[]
  /** 부분 치수만 있는 상품에서 전체 치수를 제안한 수 */
  readonly partialAsOverall: number
  /** 정답 옵션별 치수 중 같은 축·같은 값 목록의 치수 옵션으로 제안된 비율 */
  readonly optionAccuracy: number | null
}

export function readScreenshotTruth(ws: Workspace, c: ScreenshotCase): ScreenshotTruth | null {
  return c.truth ? screenshotTruthSchema.parse(JSON.parse(readFileSync(samplePath(ws, c.truth), 'utf8'))) : null
}

export function scoreScreenshots(reading: ScreenshotReading, truth: ScreenshotTruth): ScreenshotScore {
  const grouping = groupScreenshots(reading)
  const count = reading.images.length
  const truthOf = new Map<number, number>()
  truth.products.forEach((p, i) => p.images.forEach((img) => truthOf.set(img, i)))
  const gotOf = new Map<number, number>()
  grouping.products.forEach((p, i) => p.images.forEach((img) => gotOf.set(img, i)))
  let pairs = 0
  let agree = 0
  for (let a = 0; a < count; a++) {
    for (let b = a + 1; b < count; b++) {
      pairs += 1
      const t = truthOf.has(a) && truthOf.get(a) === truthOf.get(b)
      const g = gotOf.has(a) && gotOf.get(a) === gotOf.get(b)
      if (t === g) agree += 1
    }
  }
  const key = (xs: readonly number[]) => [...xs].sort((x, y) => x - y).join(',')
  const truthSets = new Set(truth.products.map((p) => key(p.images)))
  const gotSets = new Set(grouping.products.map((p) => key(p.images)))
  const groupingExact = truthSets.size === gotSets.size && [...truthSets].every((s) => gotSets.has(s))

  const axes: { product: number; axis: string; outcome: AxisOutcome; got: number | null; want: number | null }[] = []
  let partialAsOverall = 0
  let optionTotal = 0
  let optionOk = 0
  truth.products.forEach((t, ti) => {
    // 정답 상품과 장이 가장 많이 겹치는 묶음
    let best: (typeof grouping.products)[number] | undefined
    let overlap = 0
    for (const g of grouping.products) {
      const o = g.images.filter((i) => t.images.includes(i)).length
      if (o > overlap) { best = g; overlap = o }
    }
    const drafts = best?.drafts ?? []
    const questions = best?.questions ?? []
    for (const axis of ['width', 'depth', 'height'] as const) {
      if (t.options.some((o) => o.axis === axis)) continue
      const draft = drafts.find((d) => d.field === `size.${axis}`)
      const got = draft ? (draft.value as { mm: number }).mm : null
      const question = questions.find((q) => q.target.kind === 'size' && q.target.axis === axis)
      const want = t[axis]
      if (t.partialOnly && got !== null) partialAsOverall += 1
      if (want === undefined) continue
      let outcome: AxisOutcome
      if (want === null) outcome = got === null ? 'correct' : 'wrong'
      else if (got === want) outcome = 'correct'
      else if (got !== null) outcome = 'wrong'
      else outcome = question ? 'asked' : 'missing'
      axes.push({ product: ti, axis, outcome, got, want })
    }
    const options = (drafts.find((d) => d.field === 'options')?.value ?? []) as { type: string; axis?: string; values?: number[] }[]
    for (const o of t.options) {
      optionTotal += 1
      const hit = options.find((x) => x.type === 'dimension' && x.axis === o.axis)
      if (hit && key(hit.values ?? []) === key(o.values)) optionOk += 1
    }
  })
  return {
    groupingExact,
    groupingPairAccuracy: pairs > 0 ? agree / pairs : null,
    axes,
    partialAsOverall,
    optionAccuracy: optionTotal > 0 ? optionOk / optionTotal : null,
  }
}
