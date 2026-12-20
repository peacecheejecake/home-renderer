import { parentPort } from 'node:worker_threads'
import { checkMergeResult, computeMerge } from './merge-compute.ts'

/**
 * 병합 계산 작업자 스레드(M5-6 기준 7). 병합 계획과 병합 검사(validateScene 세 번)는 큰 장면에서 수백 ms에서 수 초가 걸려
 * 주 스레드에서 돌리면 그동안 모든 방과 HTTP가 멈춘다(bench/merge-worst.ts). 한도를 넘으면 주 스레드가 스레드째 끝낸다.
 * 메시지: { id, method: 'compute' | 'check', input } → { id, ok, value | message }
 */
const METHODS = { compute: computeMerge, check: checkMergeResult } as const

if (parentPort) {
  const port = parentPort
  port.on('message', (message: { id: number; method: keyof typeof METHODS; input: never }) => {
    try {
      port.postMessage({ id: message.id, ok: true, value: METHODS[message.method](message.input) })
    } catch (error) {
      port.postMessage({ id: message.id, ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  })
  port.postMessage({ ready: true })
}
