import { createAiRunner, DEFAULT_PRICE_TABLE, type AiRunResult, type PriceTable } from './product.ts'
import { RecordStore, replayTransport, type CallRecord } from './records.ts'
import type { BuiltCall } from './requests.ts'

export interface Replayed {
  readonly call: BuiltCall
  readonly record: CallRecord
  /** 기록을 제품 실행 함수로 다시 돌린 결과(재검사 포함) */
  readonly run: AiRunResult<unknown>
  /** 성공이면 기능 명세의 finish 결과(좌표를 원래 이미지로 되돌린 것) */
  readonly finished: unknown
}

/** 기록으로만 다시 돌린다. 기록이 없으면 null(네트워크를 쓰지 않는다) */
export async function replayCall(store: RecordStore, call: BuiltCall, prices: PriceTable = DEFAULT_PRICE_TABLE): Promise<Replayed | null> {
  const record = store.get(call.key)
  if (!record || record.messages.length === 0) return null
  const runner = createAiRunner({ transport: replayTransport(record), prices })
  const run = await runner.run(call.request, { model: call.model })
  const finished = run.ok ? (call.spec.finish ? call.spec.finish(run.value, { images: call.sentImages, options: call.options }) : run.value) : null
  return { call, record, run, finished }
}
