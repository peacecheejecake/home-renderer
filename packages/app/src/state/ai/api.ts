import type { ServerApi } from '../server/api.ts'

/**
 * 서버 AI 작업 경로(M4-3, /api/ai/*)의 앱 쪽. 브라우저는 Claude를 직접 부르지 않고 이 경로만 부른다(요구사항 5.1).
 * 모양은 서버 src/ai/service.ts의 AiJobView·AiEstimate·AiUsage와 같다. 서버 타입을 불러오면 Node 타입까지 따라오므로 옮겨 적는다.
 */

export type AiAccess = 'ok' | 'disabled' | 'forbidden'
export type AiJobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface AiBudgetView {
  limitUsd: number
  usedUsd: number
  reservedUsd: number
  remainingUsd: number
}

export interface AiUsage {
  status: AiAccess
  month?: string
  /** 상한이 다시 차는 시각(다음 달 1일 0시, 한국 시각) */
  resetsAt?: number
  server?: AiBudgetView
  user?: AiBudgetView
  /** 이 서버가 처리하는 기능 이름 */
  features?: string[]
  krwPerUsd?: number | null
}

export interface AiEstimate {
  feature: string
  model: string
  /** 같은 입력의 결과가 있어 비용 없이 돌려준다 */
  reuse: boolean
  maxUsd: number
  /** 보통 비용. 모르면 null */
  typicalUsd: number | null
  usage: AiUsage
}

export interface AiJobError {
  code: string
  message: string
  retryable: boolean
}

export interface AiJobView {
  id: string
  feature: string
  state: AiJobState
  source: 'space' | 'upload'
  spaceId: string | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  queuePosition?: number
  reused: boolean
  maxUsd: number
  costUsd: number
  uncertainCost: boolean
  /** 끝난 작업 하나를 읽을 때만 있다(목록에는 없다) */
  result?: unknown
  error?: AiJobError
}

export type AiJobSource =
  | { kind: 'space'; spaceId: string; images: string[] }
  | { kind: 'upload'; inputs: string[] }

export interface AiJobInput {
  feature: string
  source: AiJobSource
  options?: unknown
  /** '다시 분석': 같은 입력의 이전 결과가 있어도 새로 부른다 */
  rerun?: boolean
}

export interface AiUploadedInput {
  id: string
  hash: string
  width: number
  height: number
}

export class AiApi {
  readonly server: ServerApi
  constructor(server: ServerApi) {
    this.server = server
  }

  async usage(): Promise<AiUsage> {
    return await this.server.call('GET', '/api/ai/usage') as unknown as AiUsage
  }

  async estimate(input: AiJobInput): Promise<AiEstimate> {
    return await this.server.call('POST', '/api/ai/estimate', { json: input }) as unknown as AiEstimate
  }

  /** 같은 입력의 결과가 있으면 끝난 작업(reused)이 바로 온다. */
  async create(input: AiJobInput): Promise<AiJobView> {
    return (await this.server.call('POST', '/api/ai/jobs', { json: input })).job as AiJobView
  }

  async job(jobId: string): Promise<AiJobView> {
    return (await this.server.call('GET', `/api/ai/jobs/${encodeURIComponent(jobId)}`)).job as AiJobView
  }

  /** 내 작업: 도는 것과 최근 7일 안에 끝난 것. 결과 본문은 없다. */
  async jobs(): Promise<AiJobView[]> {
    return (await this.server.call('GET', '/api/ai/jobs')).jobs as AiJobView[]
  }

  async cancel(jobId: string): Promise<AiJobView> {
    return (await this.server.call('DELETE', `/api/ai/jobs/${encodeURIComponent(jobId)}`)).job as AiJobView
  }

  /** 이 기기의 집의 분석 입력을 올린다. 메타데이터를 뺀 PNG·JPEG여야 한다(서버가 공간 이미지와 같게 검사한다). */
  async upload(blob: Blob): Promise<AiUploadedInput> {
    return await this.server.call('POST', '/api/ai/inputs', { body: blob, headers: { 'content-type': blob.type || 'application/octet-stream' } }) as unknown as AiUploadedInput
  }

  /** 쓰지 않은 입력을 지운다. 이미 없으면 그냥 넘어간다. */
  async deleteInput(inputId: string): Promise<void> {
    try {
      await this.server.call('DELETE', `/api/ai/inputs/${encodeURIComponent(inputId)}`)
    } catch {
      // 서버가 한 시간 뒤에 스스로 지운다.
    }
  }
}
