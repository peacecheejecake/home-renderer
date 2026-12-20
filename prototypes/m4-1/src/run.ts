import { join } from 'node:path'
import { readManifest, type Workspace } from './manifest.ts'
import { compareWithApproved, makePlan, type EvalPlan } from './plan.ts'
import { DEFAULT_PRICE_TABLE, createAiRunner, microUsdToUsd, type AiTransport, type PriceTable } from './product.ts'
import { RecordStore, recordingTransport, type CallRecord } from './records.ts'
import { buildAllCalls, type BuiltCall } from './requests.ts'

export class ApprovalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ApprovalError'
  }
}

export interface RunOptions {
  readonly ws: Workspace
  /** 사용자가 승인한 계획 */
  readonly approved: EvalPlan
  /** 실제 전송. CLI는 ANTHROPIC_API_KEY로만 만든다. 시험은 가짜를 넘긴다 */
  readonly transport: AiTransport
  /** 승인한 상한보다 낮게 더 묶을 때(마이크로달러) */
  readonly capMicroUsd?: number
  readonly prices?: PriceTable
  readonly log?: (line: string) => void
}

export interface RunSummary {
  readonly sent: number
  readonly skipped: number
  readonly spentMicroUsd: number
  readonly capMicroUsd: number
  /** 상한 때문에 멈췄으면 그 호출 */
  readonly stoppedAt: string | null
}

export const recordsDir = (ws: Workspace) => join(ws.dir, 'records')

/** 기록이 지금 비용 장부에 넣을 금액. 비용이 확실하지 않으면 그 호출의 최대 비용으로 본다 */
export function recordCost(record: CallRecord, maxMicroUsd: number): number {
  return record.result.uncertainCost ? Math.max(record.result.costMicroUsd, maxMicroUsd) : record.result.costMicroUsd
}

/** 다시 보내도 되는 기록: 응답 없이 실패했고 요금이 확실히 없었던 것(연결 실패, 요청 한도 등) */
const retryable = (r: CallRecord) => !r.result.ok && r.messages.length === 0 && r.result.costMicroUsd === 0 && !r.result.uncertainCost

/**
 * 승인한 계획대로 보낸다.
 * - 계획을 다시 만들어 승인한 것과 해시가 다르면 아무것도 보내지 않고 멈춘다.
 * - 이미 기록이 있는 호출은 보내지 않는다(이어 돌리기).
 * - 보내기 전마다 '지금까지 쓴 금액 + 이 호출의 최대 비용'이 상한을 넘으면 멈춘다. 그래서 실제 비용은 상한을 넘지 않는다.
 */
export async function runPlan(o: RunOptions): Promise<RunSummary> {
  const prices = o.prices ?? DEFAULT_PRICE_TABLE
  const log = o.log ?? (() => {})
  const current = await makePlan(o.ws, prices)
  const diff = compareWithApproved(current, o.approved)
  if (diff) throw new ApprovalError(diff)
  // 해시가 같음을 확인했으므로 다시 계산한 합을 쓴다. 계획 파일의 capMicroUsd는 해시에 들지 않아 고쳐져 있을 수 있다.
  const cap = Math.min(current.capMicroUsd, o.capMicroUsd ?? Infinity)
  const store = new RecordStore(recordsDir(o.ws))
  const calls: BuiltCall[] = await buildAllCalls(o.ws, readManifest(o.ws), prices)

  let spent = 0
  for (const c of calls) {
    const r = store.get(c.key)
    if (r) spent += recordCost(r, c.maxMicroUsd)
  }
  let sent = 0
  let skipped = 0
  for (const c of calls) {
    const existing = store.get(c.key)
    if (existing && !retryable(existing)) {
      skipped += 1
      continue
    }
    if (spent + c.maxMicroUsd > cap) {
      log(`상한에서 멈춤: ${c.caseId}/${c.model}/${c.part}. 쓴 금액 $${microUsdToUsd(spent).toFixed(4)}, 이 호출 최대 $${microUsdToUsd(c.maxMicroUsd).toFixed(4)}, 상한 $${microUsdToUsd(cap).toFixed(4)}`)
      return { sent, skipped, spentMicroUsd: spent, capMicroUsd: cap, stoppedAt: `${c.caseId}/${c.model}/${c.part}` }
    }
    const { transport, messages } = recordingTransport(o.transport)
    // 재시도·형식 재요청·취소 규칙은 제품 실행 함수 그대로다. 기록에는 키·지시문·이미지를 넣지 않는다(실행 함수의 log도 그렇다).
    const runner = createAiRunner({ transport, prices })
    const started = performance.now()
    const result = await runner.run(c.request, { model: c.model })
    const record: CallRecord = {
      version: 1, key: c.key, caseId: c.caseId, feature: c.feature, model: c.model, part: c.part,
      messages,
      result: {
        ok: result.ok, errorKind: result.ok ? null : result.error.kind, calls: result.calls, usage: result.usage,
        costMicroUsd: result.costMicroUsd, uncertainCost: result.uncertainCost, elapsedMs: Math.round(performance.now() - started),
      },
      at: new Date().toISOString(),
    }
    store.put(record)
    if (existing) spent -= recordCost(existing, c.maxMicroUsd)
    spent += recordCost(record, c.maxMicroUsd)
    sent += 1
    log(`${c.caseId}/${c.model}/${c.part}: ${result.ok ? '성공' : `실패(${result.ok ? '' : result.error.kind})`}, $${microUsdToUsd(result.costMicroUsd).toFixed(4)}, ${record.result.elapsedMs}ms`)
    if (!result.ok && (result.error.kind === 'auth' || result.error.kind === 'no-key' || (result.error.kind === 'limit' && result.error.limitReason !== 'rate'))) {
      // 키·결제·지출 상한 문제는 다음 호출도 같은 결과라 멈춘다.
      log('키 또는 결제 문제로 멈춤')
      return { sent, skipped, spentMicroUsd: spent, capMicroUsd: cap, stoppedAt: `${c.caseId}/${c.model}/${c.part}` }
    }
  }
  return { sent, skipped, spentMicroUsd: spent, capMicroUsd: cap, stoppedAt: null }
}
