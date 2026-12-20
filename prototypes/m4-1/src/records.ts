import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Anthropic from '../../../packages/ai/node_modules/@anthropic-ai/sdk/index.js'
import type { AiTransport, UsageSegment } from './product.ts'

/**
 * 응답 기록. 호출 하나(요청 해시)마다 파일 하나다. API가 돌려준 메시지를 그대로 두어, 같은 요청을 다시 돌리면
 * 네트워크 없이 같은 응답으로 실행 함수(재검사, 형식 재요청)와 후처리를 다시 거쳐 같은 점수가 나온다.
 * 키, 요청 머리글, 이미지는 남기지 않는다. 응답 본문에는 자료(이미지 속 글)가 들어 있으므로 저장소 밖에 둔다.
 */
export interface CallRecord {
  readonly version: 1
  readonly key: string
  readonly caseId: string
  readonly feature: string
  readonly model: string
  readonly part: string
  /** 실행 함수에 돌려준 메시지들(형식 재요청이면 둘) */
  readonly messages: readonly { readonly message: Anthropic.Message; readonly elapsedMs: number }[]
  readonly result: {
    readonly ok: boolean
    readonly errorKind: string | null
    readonly calls: number
    readonly usage: readonly UsageSegment[]
    readonly costMicroUsd: number
    readonly uncertainCost: boolean
    /** 실행 함수 전체(재시도 대기 포함)에 걸린 시간 */
    readonly elapsedMs: number
  }
  readonly at: string
}

export class RecordStore {
  readonly dir: string
  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
  }
  #path(key: string) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('요청 해시가 아니다')
    return join(this.dir, `${key}.json`)
  }
  get(key: string): CallRecord | null {
    const path = this.#path(key)
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as CallRecord : null
  }
  put(record: CallRecord): void {
    // 쓰다 끊겨도 반쪽 기록이 남지 않게 옮겨 쓴다.
    const path = this.#path(record.key)
    writeFileSync(`${path}.tmp`, JSON.stringify(record, null, 1))
    renameSync(`${path}.tmp`, path)
  }
}

/** 실제 전송을 감싸 받은 메시지와 걸린 시간을 모은다 */
export function recordingTransport(inner: AiTransport): { transport: AiTransport; messages: { message: Anthropic.Message; elapsedMs: number }[] } {
  const messages: { message: Anthropic.Message; elapsedMs: number }[] = []
  return {
    messages,
    transport: {
      async createMessage(params, options) {
        const started = performance.now()
        const message = await inner.createMessage(params, options)
        messages.push({ message, elapsedMs: Math.round(performance.now() - started) })
        return message
      },
      countTokens: (params, options) => inner.countTokens(params, options),
    },
  }
}

/** 기록의 메시지를 차례로 돌려주는 전송. 기록이 다 떨어지면 던진다(네트워크를 쓰지 않는다) */
export function replayTransport(record: CallRecord): AiTransport {
  let i = 0
  return {
    async createMessage() {
      const next = record.messages[i++]
      if (!next) throw new Error('기록에 남은 응답이 없다')
      return structuredClone(next.message)
    },
    async countTokens() {
      throw new Error('기록 재생에서는 토큰을 세지 않는다')
    },
  }
}
