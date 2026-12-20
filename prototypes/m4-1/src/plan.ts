import { readFileSync, writeFileSync } from 'node:fs'
import { sha256 } from './images.ts'
import { readManifest, type Workspace } from './manifest.ts'
import { DEFAULT_PRICE_TABLE, microUsdToUsd, priceFor, type PriceTable } from './product.ts'
import { buildAllCalls, type PlannedCall } from './requests.ts'

/**
 * 실행 계획(승인 대상). 보낼 파일, 호출 수, 모델, 공식 가격표와 최대 출력으로 낸 최대 비용을 담는다.
 * 사용자가 이 계획을 승인하면 그 파일을 run에 넘긴다. run은 계획을 다시 만들어 해시가 다르면 멈춘다
 * (사례·파일·지시문·모델·가격·최대 출력 중 하나라도 바뀌면 다르다).
 */
export interface EvalPlan {
  readonly version: 1
  readonly hash: string
  readonly prices: { readonly version: string; readonly source: string; readonly models: PriceTable['models'] }
  /** 전체 상한(마이크로달러). 모든 호출의 최대 비용 합이다 */
  readonly capMicroUsd: number
  readonly calls: readonly PlannedCall[]
}

function planHash(calls: readonly PlannedCall[], prices: PriceTable): string {
  const used = [...new Set(calls.map((c) => c.model))].sort()
  return sha256(JSON.stringify({
    prices: { version: prices.version, models: Object.fromEntries(used.map((m) => [m, priceFor(prices, m)])) },
    calls: [...calls].sort((a, b) => a.key.localeCompare(b.key)).map((c) => [c.key, c.caseId, c.part, c.model, c.maxOutputTokens, c.maxMicroUsd, c.images]),
  }))
}

export async function makePlan(ws: Workspace, prices: PriceTable = DEFAULT_PRICE_TABLE): Promise<EvalPlan> {
  const manifest = readManifest(ws)
  for (const m of new Set([...manifest.models, ...Object.values(manifest.featureModels).flat()])) {
    if (!priceFor(prices, m)) throw new Error(`가격표에 없는 모델이다: ${m}`)
  }
  const calls = (await buildAllCalls(ws, manifest, prices)).map((c): PlannedCall => ({
    key: c.key, caseId: c.caseId, feature: c.feature, model: c.model, part: c.part, images: c.images,
    inputTokensUpper: c.inputTokensUpper, maxOutputTokens: c.maxOutputTokens, maxMicroUsd: c.maxMicroUsd,
  }))
  const used = [...new Set(calls.map((c) => c.model))].sort()
  return {
    version: 1,
    hash: planHash(calls, prices),
    prices: { version: prices.version, source: prices.source, models: Object.fromEntries(used.map((m) => [m, priceFor(prices, m)!])) },
    capMicroUsd: calls.reduce((s, c) => s + c.maxMicroUsd, 0),
    calls,
  }
}

export function writePlan(path: string, plan: EvalPlan): void {
  writeFileSync(path, JSON.stringify(plan, null, 1))
}

export function readPlan(path: string): EvalPlan {
  const plan = JSON.parse(readFileSync(path, 'utf8')) as EvalPlan
  if (plan.version !== 1 || typeof plan.hash !== 'string' || !Array.isArray(plan.calls)) throw new Error('계획 파일 형식이 아니다')
  return plan
}

const usd = (micro: number) => `$${microUsdToUsd(micro).toFixed(4)}`

/** 승인 요청에 그대로 붙일 수 있는 글. 파일별, 기능·모델별 호출 수와 최대 비용 */
export function formatPlan(plan: EvalPlan): string {
  const lines: string[] = []
  lines.push(`계획 해시: ${plan.hash}`)
  lines.push(`가격표: ${plan.prices.version} (${plan.prices.source})`)
  for (const [m, p] of Object.entries(plan.prices.models)) lines.push(`  ${m}: 입력 $${p.input}/MTok, 출력 $${p.output}/MTok`)
  lines.push('')
  lines.push('보낼 파일(파일마다 보내는 크기와 호출 수):')
  const files = new Map<string, { sent: Set<string>; calls: number }>()
  for (const c of plan.calls) {
    for (const i of c.images) {
      const e = files.get(i.name) ?? { sent: new Set<string>(), calls: 0 }
      e.sent.add(`${i.sent.width}x${i.sent.height}`)
      e.calls += 1
      files.set(i.name, e)
    }
  }
  for (const [name, e] of [...files].sort(([a], [b]) => a.localeCompare(b))) lines.push(`  ${name}: ${e.calls}회, 보내는 크기 ${[...e.sent].join(', ')}`)
  lines.push('')
  lines.push('기능 · 모델별:')
  const groups = new Map<string, { calls: number; micro: number; maxOut: number }>()
  for (const c of plan.calls) {
    const k = `${c.feature} · ${c.model}`
    const g = groups.get(k) ?? { calls: 0, micro: 0, maxOut: c.maxOutputTokens }
    g.calls += 1
    g.micro += c.maxMicroUsd
    groups.set(k, g)
  }
  for (const [k, g] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  ${k}: 호출 ${g.calls}회(최대 출력 ${g.maxOut} 토큰), 최대 ${usd(g.micro)}`)
  }
  lines.push('')
  lines.push('사례별:')
  const cases = new Map<string, { calls: number; micro: number; parts: Set<string> }>()
  for (const c of plan.calls) {
    const k = `${c.caseId} · ${c.model}`
    const g = cases.get(k) ?? { calls: 0, micro: 0, parts: new Set<string>() }
    g.calls += 1
    g.micro += c.maxMicroUsd
    g.parts.add(c.part)
    cases.set(k, g)
  }
  for (const [k, g] of cases) lines.push(`  ${k}: ${g.calls}회(${[...g.parts].join(', ')}), 최대 ${usd(g.micro)}`)
  lines.push('')
  lines.push(`전체: 호출 ${plan.calls.length}회, 최대 ${usd(plan.capMicroUsd)} (형식 불일치 재요청 1회까지 넣은 상한. 일시 오류 재시도는 요금이 없다)`)
  return lines.join('\n')
}

/** 승인한 계획과 지금 계획이 같은지. 다르면 이유를 돌려준다 */
export function compareWithApproved(current: EvalPlan, approved: EvalPlan): string | null {
  if (current.hash === approved.hash) return null
  const a = new Set(approved.calls.map((c) => c.key))
  const b = new Set(current.calls.map((c) => c.key))
  const added = current.calls.filter((c) => !a.has(c.key)).map((c) => `${c.caseId}/${c.model}/${c.part}`)
  const removed = approved.calls.filter((c) => !b.has(c.key)).map((c) => `${c.caseId}/${c.model}/${c.part}`)
  return `승인한 계획(${approved.hash.slice(0, 12)})과 지금 계획(${current.hash.slice(0, 12)})이 다르다.`
    + (added.length ? ` 새 호출: ${added.join(', ')}.` : '')
    + (removed.length ? ` 빠진 호출: ${removed.join(', ')}.` : '')
    + (!added.length && !removed.length ? ' 가격표나 최대 비용이 바뀌었다.' : '')
}
