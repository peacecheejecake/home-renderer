import {
  countImageTokens, createAiRunner, fitImageSize, imageLimitsFor, maxCallCostMicroUsd, modelFor, priceFor, reuseKey,
  toOutputFormat, type AiErrorDetail, type AiRunner, type AiRunnerOptions, type AiRunResult, type AiTransport,
} from '@home-renderer/ai'
import type { DatabaseSync } from 'node:sqlite'
import { authorize, type Principal } from '../access.ts'
import type { ServerLog } from '../app.ts'
import { transaction } from '../db/sqlite.ts'
import { hashOfId, type ImageType } from '../images/format.ts'
import type { ImageService } from '../images/service.ts'
import type { ServerStore } from '../store.ts'
import { newId } from '../tokens.ts'
import { monthOf, usdOf } from './budget.ts'
import type { AiConfig } from './config.ts'
import type { AiFeatureRegistry, AnyAiFeature, SentImage } from './features.ts'
import type { AiInputFiles } from './inputs.ts'
import { prepareImage, type PreparedImage } from './prepare.ts'

const DAY = 24 * 60 * 60 * 1000

/** 보존 기간(사용자 결정 2026-12-19: 결과 90일, 비용 장부 1년) */
export const AI_RETENTION = {
  resultMs: 90 * DAY,
  ledgerMs: 365 * DAY,
  /** 올렸지만 작업에 쓰지 않은 분석 입력 */
  unusedInputMs: 60 * 60 * 1000,
} as const

export interface AiLimits {
  readonly queue: number
  readonly perUser: number
  readonly pendingInputs: number
}

export const AI_LIMITS: AiLimits = {
  /** 서버 전체에서 기다리거나 도는 작업 수. 넘으면 BUSY */
  queue: 5,
  /** 한 사람이 기다리거나 도는 작업 수 */
  perUser: 3,
  /** 한 사람이 올려 두고 아직 쓰지 않은 분석 입력 수 */
  pendingInputs: 20,
}

/**
 * 입력 토큰 추정에 더하는 여유. 구조화 출력이 붙이는 지시문, 이미지 이름표('Image 1:'), 메시지 틀이다.
 * 지시문·글·스키마는 UTF-8 바이트 수로 센다. 토큰 하나는 1바이트 이상이므로 실제보다 크게 잡힌다(최대 비용이라 괜찮다).
 */
const INPUT_OVERHEAD_TOKENS = 1500

export type AiAccess = 'ok' | 'disabled' | 'forbidden'

/** 경로가 그대로 응답으로 바꾸는 거절 */
export class AiRequestError extends Error {
  readonly status: number
  readonly code: string
  readonly extra: Record<string, unknown>
  constructor(status: number, code: string, extra: Record<string, unknown> = {}) {
    super(code)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

export type AiJobSource =
  | { readonly kind: 'space'; readonly spaceId: string; readonly images: readonly string[] }
  | { readonly kind: 'upload'; readonly inputs: readonly string[] }

export interface AiJobInput {
  readonly feature: string
  readonly source: AiJobSource
  readonly options?: unknown
  /** '다시 분석': 같은 입력의 이전 결과가 있어도 새로 부른다 */
  readonly rerun?: boolean
}

export type AiJobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface AiJobError {
  readonly code: string
  readonly message: string
  /** 같은 요청을 다시 보내면 될 수 있다 */
  readonly retryable: boolean
}

export interface AiJobView {
  readonly id: string
  readonly feature: string
  readonly state: AiJobState
  readonly source: 'space' | 'upload'
  readonly spaceId: string | null
  readonly createdAt: number
  readonly startedAt: number | null
  readonly finishedAt: number | null
  /** 앞에서 기다리는 작업 수(기다릴 때만) */
  readonly queuePosition?: number
  /** 이전 결과를 비용 없이 다시 썼다 */
  readonly reused: boolean
  readonly maxUsd: number
  readonly costUsd: number
  /** 호출 중 끊겨 실제 비용을 모른다. 최대 비용을 장부에 넣었다 */
  readonly uncertainCost: boolean
  readonly result?: unknown
  readonly error?: AiJobError
}

export interface AiEstimate {
  readonly feature: string
  readonly model: string
  /** 같은 입력의 결과가 있어 비용 없이 돌려준다 */
  readonly reuse: boolean
  readonly maxUsd: number
  /** 보통 비용(M4-1 실측 평균 출력). 모르면 null */
  readonly typicalUsd: number | null
  readonly usage: AiUsage
}

export interface AiBudgetView {
  readonly limitUsd: number
  readonly usedUsd: number
  readonly reservedUsd: number
  readonly remainingUsd: number
}

export interface AiUsage {
  readonly status: AiAccess
  readonly month?: string
  /** 상한이 다시 차는 시각(다음 달 1일 0시, 한국 시각) */
  readonly resetsAt?: number
  readonly server?: AiBudgetView
  readonly user?: AiBudgetView
  readonly features?: readonly string[]
  readonly krwPerUsd?: number | null
}

export interface AiServiceOptions {
  db: DatabaseSync
  /** 권한 판정(authorize)과 사용자의 로그인 sub */
  accounts: ServerStore
  images: Pick<ImageService, 'read' | 'records'>
  inputs: AiInputFiles
  config: AiConfig
  /** 지금 서버의 로그인 제공자('google' 또는 시험의 'fake'). 허용 목록의 sub는 이 제공자의 것이다 */
  loginProvider: string
  features: AiFeatureRegistry
  /** createAnthropicTransport의 결과. null이면 키가 없는 것이다 */
  transport: AiTransport | null
  now?: () => number
  log?: ServerLog
  limits?: Partial<AiLimits>
  /** 시험에서 재시도 기다림 등을 바꾼다 */
  runner?: Partial<Omit<AiRunnerOptions, 'transport' | 'prices'>>
}

interface JobRow {
  id: string; user_id: string; space_id: string | null; feature: string; model: string; reuse_key: string; request: string
  state: AiJobState; max_micro: number; cost_micro: number; uncertain: number; reused_from: string | null
  result: string | null; error: string | null; created_at: number; started_at: number | null; finished_at: number | null
}

interface StoredImage {
  hash: string
  type: ImageType
  width: number
  height: number
  /** 이 기기의 집에서 올린 입력이면 그 id */
  inputId?: string
}

interface StoredRequest {
  source: 'space' | 'upload'
  images: StoredImage[]
  options: unknown
}

interface ReservationRow { job_id: string; user_id: string | null; feature: string; model: string; micro: number; called: number }

interface Plan {
  spec: AnyAiFeature
  model: string
  options: unknown
  images: StoredImage[]
  spaceId: string | null
  key: string
  maxMicro: number
  typicalMicro: number | null
  reusable: JobRow | null
}

const ERRORS: Record<AiErrorDetail['kind'], { code: string; retryable: boolean; message: string }> = {
  'no-key': { code: 'AI_DISABLED', retryable: false, message: '서버에 AI 키가 설정되지 않았습니다' },
  auth: { code: 'AI_AUTH', retryable: false, message: '서버의 AI 자격(키나 로그인)이 틀렸거나 권한이 없습니다. 운영자에게 알려 주세요' },
  'unknown-model': { code: 'AI_CONFIG', retryable: false, message: '서버의 AI 모델 설정이 잘못되었습니다' },
  'invalid-request': { code: 'AI_INVALID', retryable: false, message: '이 입력으로는 분석할 수 없습니다' },
  limit: { code: 'AI_LIMIT', retryable: false, message: 'AI 서비스의 사용 한도에 닿았습니다' },
  overloaded: { code: 'AI_OVERLOADED', retryable: true, message: 'AI 서비스가 바쁩니다. 잠시 뒤 다시 시도해 주세요' },
  server: { code: 'AI_UNAVAILABLE', retryable: true, message: 'AI 서비스에 문제가 있습니다. 잠시 뒤 다시 시도해 주세요' },
  network: { code: 'AI_UNAVAILABLE', retryable: true, message: 'AI 서비스에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요' },
  format: { code: 'AI_FORMAT', retryable: true, message: 'AI 응답을 읽지 못했습니다. 다시 시도해 주세요' },
  'output-limit': { code: 'AI_FORMAT', retryable: true, message: 'AI 응답이 너무 길어 잘렸습니다' },
  refusal: { code: 'AI_REFUSED', retryable: false, message: 'AI가 이 요청을 처리하지 않았습니다' },
  cancelled: { code: 'CANCELLED', retryable: true, message: '취소했습니다' },
  timeout: { code: 'AI_TIMEOUT', retryable: true, message: 'AI 응답이 늦어 멈췄습니다. 다시 시도해 주세요' },
}

const jobError = (code: string, message: string, retryable: boolean): AiJobError => ({ code, message, retryable })
const INTERRUPTED = jobError('INTERRUPTED', '서버가 다시 시작되어 작업이 멈췄습니다. 다시 시도해 주세요', true)

function bytesOf(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/** 옵션을 JSON 값으로 맞춘다(재사용 열쇠와 저장이 같은 값을 보게) */
function jsonValue(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value)) as unknown
}

interface Outcome {
  state: 'done' | 'failed' | 'cancelled'
  result?: unknown
  error?: AiJobError
  run?: AiRunResult<unknown>
}

/**
 * 서버 AI 작업(M4-3). 작업 표·대기열, 예산 예약·정산, 결과 재사용, 허용 사용자, 분석 입력을 맡는다.
 * - 작업은 서버 전체에서 하나씩 돈다(이미지 준비의 메모리, 계획 2.4). 대기열이 차면 BUSY다.
 * - 시작하기 전에 최대 비용을 예약하고(한 트랜잭션에서 상한 확인과 함께) 끝나면 실제 비용으로 장부에 넣는다.
 *   호출 중에 끊겨 실제 비용을 모르면(취소, 시간 초과, 서버 재시작) 예약액을 장부에 넣는다. 상한을 넘지 않게 하기 위해서다.
 * - 이 기기의 집에서 올린 입력은 작업이 끝나면(성공, 실패, 취소) 바로 지운다.
 */
export class AiService {
  readonly #db: DatabaseSync
  readonly #o: AiServiceOptions
  readonly #now: () => number
  readonly #log: ServerLog
  readonly #runner: AiRunner
  readonly #limits: AiLimits
  readonly #queue: string[] = []
  readonly #q
  #working: Promise<void> | null = null
  #running: { id: string; controller: AbortController; done: Promise<void> } | null = null
  #closing = false

  constructor(options: AiServiceOptions) {
    this.#o = options
    this.#db = options.db
    this.#now = options.now ?? Date.now
    this.#log = options.log ?? (() => {})
    this.#limits = { ...AI_LIMITS, ...options.limits }
    this.#runner = createAiRunner({
      transport: options.transport,
      prices: options.config.prices,
      // 기록에는 기능, 모델, 결과 종류와 요청 id만 남는다(키, 지시문, 이미지, 응답 내용 없음).
      log: (event) => this.#log('ai.call', { ...event }),
      ...options.runner,
    })
    const db = this.#db
    this.#q = {
      job: db.prepare('SELECT * FROM ai_jobs WHERE id = ?'),
      myJob: db.prepare('SELECT * FROM ai_jobs WHERE id = ? AND user_id = ?'),
      myJobs: db.prepare(`SELECT * FROM ai_jobs WHERE user_id = ? AND (state IN ('queued', 'running') OR finished_at >= ?)
        ORDER BY created_at DESC, id LIMIT ?`),
      insertJob: db.prepare(`INSERT INTO ai_jobs (id, user_id, space_id, feature, model, reuse_key, request, state, max_micro,
        cost_micro, uncertain, reused_from, result, error, created_at, started_at, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, NULL, ?, ?, ?)`),
      start: db.prepare(`UPDATE ai_jobs SET state = 'running', started_at = ? WHERE id = ? AND state = 'queued'`),
      finish: db.prepare(`UPDATE ai_jobs SET state = ?, result = ?, error = ?, cost_micro = ?, uncertain = ?, finished_at = ?
        WHERE id = ? AND state IN ('queued', 'running')`),
      active: db.prepare(`SELECT id, user_id FROM ai_jobs WHERE state IN ('queued', 'running') ORDER BY created_at, id`),
      reusable: db.prepare(`SELECT * FROM ai_jobs WHERE reuse_key = ? AND state = 'done' AND finished_at >= ?
        AND (user_id = ? OR (space_id IS NOT NULL AND space_id = ?)) ORDER BY finished_at DESC LIMIT 1`),

      reserve: db.prepare('INSERT INTO ai_reservations (job_id, user_id, feature, model, micro, called, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)'),
      reservation: db.prepare('SELECT * FROM ai_reservations WHERE job_id = ?'),
      reservations: db.prepare('SELECT * FROM ai_reservations'),
      called: db.prepare('UPDATE ai_reservations SET called = 1 WHERE job_id = ?'),
      release: db.prepare('DELETE FROM ai_reservations WHERE job_id = ?'),
      reservedAll: db.prepare('SELECT COALESCE(SUM(micro), 0) AS n FROM ai_reservations'),
      reservedUser: db.prepare('SELECT COALESCE(SUM(micro), 0) AS n FROM ai_reservations WHERE user_id = ?'),

      ledger: db.prepare(`INSERT INTO ai_ledger (job_id, user_id, feature, model, calls, input_tokens, output_tokens,
        cache_write_tokens, cache_read_tokens, cost_micro, uncertain, price_version, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      usedAll: db.prepare('SELECT COALESCE(SUM(cost_micro), 0) AS n FROM ai_ledger WHERE at >= ?'),
      usedUser: db.prepare('SELECT COALESCE(SUM(cost_micro), 0) AS n FROM ai_ledger WHERE user_id = ? AND at >= ?'),
      liveUser: db.prepare('SELECT id FROM users WHERE id = ? AND deleted_at IS NULL'),
      identity: db.prepare('SELECT provider, subject FROM users WHERE id = ? AND deleted_at IS NULL'),

      input: db.prepare('SELECT * FROM ai_inputs WHERE id = ? AND user_id = ?'),
      insertInput: db.prepare(`INSERT INTO ai_inputs (id, user_id, hash, type, size, width, height, job_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`),
      attachInput: db.prepare('UPDATE ai_inputs SET job_id = ? WHERE id = ? AND user_id = ? AND job_id IS NULL'),
      pendingInputs: db.prepare('SELECT COUNT(*) AS n FROM ai_inputs WHERE user_id = ? AND job_id IS NULL'),
      inputsOfJob: db.prepare('SELECT id FROM ai_inputs WHERE job_id = ?'),
      deleteInput: db.prepare('DELETE FROM ai_inputs WHERE id = ?'),
      allInputs: db.prepare('SELECT id FROM ai_inputs'),
      staleInputs: db.prepare(`SELECT i.id FROM ai_inputs i WHERE (i.job_id IS NULL AND i.created_at < ?)
        OR (i.job_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ai_jobs j WHERE j.id = i.job_id AND j.state IN ('queued', 'running')))`),

      expireJobs: db.prepare('DELETE FROM ai_jobs WHERE finished_at IS NOT NULL AND finished_at < ?'),
      expireLedger: db.prepare('DELETE FROM ai_ledger WHERE at < ?'),
    }
    this.#recover()
  }

  get features(): AiFeatureRegistry {
    return this.#o.features
  }

  /** 이 사람이 AI를 쓸 수 있는지. 키가 없으면 누구에게나 disabled다 */
  access(userId: string): AiAccess {
    if (!this.#o.transport) return 'disabled'
    const row = this.#q.identity.get(userId) as { provider: string | null; subject: string | null } | undefined
    if (!row || row.provider !== this.#o.loginProvider || row.subject === null) return 'forbidden'
    return this.#o.config.users.includes(row.subject) ? 'ok' : 'forbidden'
  }

  #requireAccess(userId: string) {
    const access = this.access(userId)
    if (access === 'disabled') throw new AiRequestError(503, 'AI_DISABLED')
    if (access === 'forbidden') throw new AiRequestError(403, 'AI_FORBIDDEN')
  }

  // ---------- 예산 ----------

  #budget(userId: string): { server: AiBudgetView; user: AiBudgetView; serverLeft: number; userLeft: number; month: ReturnType<typeof monthOf> } {
    const month = monthOf(this.#now())
    const one = (stmt: { get(...a: (string | number)[]): unknown }, ...args: (string | number)[]) => Number((stmt.get(...args) as { n: number }).n)
    const usedAll = one(this.#q.usedAll, month.start)
    const reservedAll = one(this.#q.reservedAll)
    const usedUser = one(this.#q.usedUser, userId, month.start)
    const reservedUser = one(this.#q.reservedUser, userId)
    const serverLeft = this.#o.config.monthlyMicroUsd - usedAll - reservedAll
    const userLeft = this.#o.config.userMonthlyMicroUsd - usedUser - reservedUser
    const view = (limit: number, used: number, reserved: number, left: number): AiBudgetView => ({
      limitUsd: usdOf(limit), usedUsd: usdOf(used), reservedUsd: usdOf(reserved), remainingUsd: usdOf(Math.max(0, left)),
    })
    return {
      server: view(this.#o.config.monthlyMicroUsd, usedAll, reservedAll, serverLeft),
      user: view(this.#o.config.userMonthlyMicroUsd, usedUser, reservedUser, userLeft),
      serverLeft, userLeft, month,
    }
  }

  usage(userId: string): AiUsage {
    const status = this.access(userId)
    if (status !== 'ok') return { status }
    const b = this.#budget(userId)
    return {
      status, month: b.month.label, resetsAt: b.month.next, server: b.server, user: b.user,
      features: this.#o.features.names(), krwPerUsd: this.#o.config.krwPerUsd,
    }
  }

  // ---------- 요청 해석 ----------

  async #plan(principal: Principal & { kind: 'user' }, input: AiJobInput): Promise<Plan> {
    const userId = principal.userId
    const spec = this.#o.features.get(input.feature)
    if (!spec) throw new AiRequestError(400, 'UNKNOWN_FEATURE')
    const parsed = spec.options.safeParse(input.options ?? {})
    if (!parsed.success) throw new AiRequestError(400, 'BAD_OPTIONS')
    let options: unknown
    try {
      options = jsonValue(parsed.data)
    } catch {
      throw new AiRequestError(400, 'BAD_OPTIONS')
    }
    const count = input.source.kind === 'space' ? input.source.images.length : input.source.inputs.length
    if (count < spec.minImages || count > spec.maxImages) throw new AiRequestError(400, 'IMAGE_COUNT', { min: spec.minImages, max: spec.maxImages })
    const model = modelFor(spec.name, this.#o.config.modelEnv)
    if (!priceFor(this.#o.config.prices, model)) throw new AiRequestError(503, 'AI_CONFIG')

    const images: StoredImage[] = []
    let spaceId: string | null = null
    if (input.source.kind === 'space') {
      spaceId = input.source.spaceId
      // 공간 이미지는 그 공간의 편집 권한으로만 쓴다. 볼 수 없는 공간과 없는 공간은 똑같이 404다(M3-11).
      const decision = await authorize(this.#o.accounts, principal, spaceId, 'edit')
      if (!decision.ok) throw new AiRequestError(decision.status, decision.error)
      for (const id of input.source.images) {
        const hash = hashOfId(id)
        const record = hash && this.#o.images.records.linked({ kind: 'space', spaceId }, hash) ? this.#o.images.records.find(hash) : null
        if (!record) throw new AiRequestError(404, 'IMAGE_NOT_FOUND')
        images.push({ hash: record.hash, type: record.type, width: record.width, height: record.height })
      }
    } else {
      for (const id of input.source.inputs) {
        const row = this.#q.input.get(id, userId) as { id: string; hash: string; type: ImageType; width: number; height: number; job_id: string | null } | undefined
        if (!row) throw new AiRequestError(404, 'INPUT_NOT_FOUND')
        if (row.job_id !== null) throw new AiRequestError(409, 'INPUT_USED')
        images.push({ hash: row.hash, type: row.type, width: row.width, height: row.height, inputId: row.id })
      }
      if (new Set(input.source.inputs).size !== input.source.inputs.length) throw new AiRequestError(409, 'INPUT_USED')
    }

    const format = toOutputFormat(spec.schema)
    const limits = imageLimitsFor(model)
    const fits = images.map((image) => fitImageSize(image.width, image.height, limits))
    const prompt = spec.prompt(options, { images: fits })
    let inputTokens = INPUT_OVERHEAD_TOKENS + bytesOf(prompt.system) + bytesOf(prompt.text) + bytesOf(JSON.stringify(format.schema))
    for (const fit of fits) inputTokens += countImageTokens(fit.width, fit.height) + 10
    const cacheSystem = spec.cacheSystem ?? false
    const maxMicro = this.#runner.maxRunCostMicroUsd({ model, inputTokens, maxOutputTokens: spec.maxOutputTokens, cacheSystem })
    const typicalMicro = spec.typicalOutputTokens === undefined ? null
      : maxCallCostMicroUsd({ model, inputTokens, maxOutputTokens: Math.min(spec.typicalOutputTokens, spec.maxOutputTokens), cacheSystem }, this.#o.config.prices)
    const key = reuseKey({
      feature: spec.name, model, promptVersion: spec.promptVersion, schemaVersion: spec.schemaVersion,
      imageHashes: images.map((i) => i.hash), options: { value: options as never },
    })
    // 다른 사람의 결과는 같은 공간 작업일 때만(그 공간의 편집 권한을 방금 확인했다). 이 기기의 집 입력은 내 것만.
    const reusable = input.rerun ? null
      : (this.#q.reusable.get(key, this.#now() - AI_RETENTION.resultMs, userId, spaceId) as unknown as JobRow | undefined) ?? null
    return { spec, model, options, images, spaceId, key, maxMicro, typicalMicro, reusable }
  }

  async estimate(principal: Principal & { kind: 'user' }, input: AiJobInput): Promise<AiEstimate> {
    this.#requireAccess(principal.userId)
    const plan = await this.#plan(principal, input)
    return {
      feature: plan.spec.name, model: plan.model, reuse: plan.reusable !== null,
      maxUsd: plan.reusable ? 0 : usdOf(plan.maxMicro),
      typicalUsd: plan.reusable ? 0 : plan.typicalMicro === null ? null : usdOf(plan.typicalMicro),
      usage: this.usage(principal.userId),
    }
  }

  /** 작업을 만든다. 같은 입력의 결과가 있으면 비용 없이 끝난 작업을 돌려준다(reused). */
  async create(principal: Principal & { kind: 'user' }, input: AiJobInput): Promise<{ job: AiJobView; reused: boolean }> {
    const userId = principal.userId
    this.#requireAccess(userId)
    if (this.#closing) throw new AiRequestError(503, 'BUSY')
    const plan = await this.#plan(principal, input)
    const id = newId()
    const now = this.#now()
    const request: StoredRequest = { source: input.source.kind, images: plan.images, options: plan.options }
    const inputIds = plan.images.flatMap((i) => (i.inputId ? [i.inputId] : []))
    const attach = () => {
      for (const inputId of inputIds) {
        if (this.#q.attachInput.run(id, inputId, userId).changes !== 1) throw new AiRequestError(409, 'INPUT_USED')
      }
    }

    if (plan.reusable) {
      const from = plan.reusable
      transaction(this.#db, () => {
        this.#q.insertJob.run(id, userId, plan.spaceId, plan.spec.name, plan.model, plan.key, JSON.stringify(request), 'done',
          0, from.id, from.result, now, now, now)
        attach()
      })
      await this.#deleteInputs(id)
      this.#log('ai.job', { id, feature: plan.spec.name, outcome: 'reused' })
      return { job: this.#view(this.#q.job.get(id) as unknown as JobRow), reused: true }
    }

    transaction(this.#db, () => {
      const active = this.#q.active.all() as { id: string; user_id: string }[]
      if (active.length >= this.#limits.queue || active.filter((j) => j.user_id === userId).length >= this.#limits.perUser) {
        throw new AiRequestError(429, 'BUSY')
      }
      const b = this.#budget(userId)
      if (plan.maxMicro > b.serverLeft || plan.maxMicro > b.userLeft) {
        const scope = plan.maxMicro > b.serverLeft ? 'server' : 'user'
        throw new AiRequestError(402, 'AI_BUDGET', {
          scope, maxUsd: usdOf(plan.maxMicro), remainingUsd: usdOf(Math.max(0, scope === 'server' ? b.serverLeft : b.userLeft)), resetsAt: b.month.next,
        })
      }
      this.#q.insertJob.run(id, userId, plan.spaceId, plan.spec.name, plan.model, plan.key, JSON.stringify(request), 'queued',
        plan.maxMicro, null, null, now, null, null)
      this.#q.reserve.run(id, userId, plan.spec.name, plan.model, plan.maxMicro, now)
      attach()
    })
    this.#queue.push(id)
    this.#log('ai.job', { id, feature: plan.spec.name, outcome: 'queued', maxMicro: plan.maxMicro })
    this.#kick()
    return { job: this.#view(this.#q.job.get(id) as unknown as JobRow), reused: false }
  }

  get(userId: string, jobId: string): AiJobView | null {
    const row = this.#q.myJob.get(jobId, userId) as unknown as JobRow | undefined
    return row ? this.#view(row) : null
  }

  /** 내 작업: 기다리거나 도는 것과 최근 7일 안에 끝난 것. 결과 본문은 빼고 돌려준다 */
  list(userId: string, limit = 50): AiJobView[] {
    const rows = this.#q.myJobs.all(userId, this.#now() - 7 * DAY, limit) as unknown as JobRow[]
    return rows.map((row) => {
      const { result: _, ...rest } = this.#view(row)
      return rest
    })
  }

  /** 취소. 기다리던 작업은 예약을 돌려준다. 도는 작업은 호출을 끊고 끝날 때까지 기다린다. 끝난 작업은 그대로 */
  async cancel(userId: string, jobId: string): Promise<AiJobView | null> {
    const row = this.#q.myJob.get(jobId, userId) as unknown as JobRow | undefined
    if (!row) return null
    if (row.state === 'queued') {
      const index = this.#queue.indexOf(jobId)
      if (index >= 0) this.#queue.splice(index, 1)
      transaction(this.#db, () => {
        this.#q.release.run(jobId)
        this.#q.finish.run('cancelled', null, JSON.stringify(ERRORS.cancelled), 0, 0, this.#now(), jobId)
      })
      await this.#deleteInputs(jobId)
      this.#log('ai.job', { id: jobId, feature: row.feature, outcome: 'cancelled' })
    } else if (row.state === 'running' && this.#running?.id === jobId) {
      const running = this.#running
      running.controller.abort()
      await running.done
    }
    return this.get(userId, jobId)
  }

  // ---------- 분석 입력 ----------

  /** 이 사람이 더 올릴 수 있는지(본문을 받기 전에 본다) */
  checkInputSlot(userId: string): void {
    this.#requireAccess(userId)
    if (Number((this.#q.pendingInputs.get(userId) as { n: number }).n) >= this.#limits.pendingInputs) {
      throw new AiRequestError(429, 'TOO_MANY_INPUTS')
    }
  }

  /** 검사를 마친 입력을 저장한다(inspectImage 결과). 파일을 다 쓴 뒤 행을 적는다 */
  async saveInput(userId: string, bytes: Uint8Array, image: { hash: string; type: ImageType; size: number; width: number; height: number }): Promise<{ id: string }> {
    const id = newId()
    await this.#o.inputs.put(id, bytes)
    try {
      this.#q.insertInput.run(id, userId, image.hash, image.type, image.size, image.width, image.height, this.#now())
    } catch (error) {
      await this.#o.inputs.delete(id)
      throw error
    }
    return { id }
  }

  /** 쓰지 않은 내 입력을 지운다. 작업에 쓰는 중이면 false */
  async deleteInput(userId: string, inputId: string): Promise<boolean> {
    const row = this.#q.input.get(inputId, userId) as { job_id: string | null } | undefined
    if (!row || row.job_id !== null) return false
    this.#q.deleteInput.run(inputId)
    await this.#o.inputs.delete(inputId)
    return true
  }

  async #deleteInputs(jobId: string) {
    for (const { id } of this.#q.inputsOfJob.all(jobId) as { id: string }[]) {
      try {
        await this.#o.inputs.delete(id)
        this.#q.deleteInput.run(id)
      } catch (error) {
        // 파일을 지우지 못하면 행을 남겨 정리 작업(sweep)이 다시 지운다.
        this.#log('ai.input.error', { message: error instanceof Error ? error.message : String(error) })
      }
    }
  }

  // ---------- 대기열과 실행 ----------

  #kick() {
    if (this.#working || this.#closing) return
    this.#working = (async () => {
      while (this.#queue.length > 0 && !this.#closing) {
        const id = this.#queue.shift()!
        const controller = new AbortController()
        const done = this.#run(id, controller.signal).catch((error: unknown) => {
          this.#log('ai.job.error', { id, message: error instanceof Error ? error.message : String(error) })
        })
        this.#running = { id, controller, done }
        await done
        this.#running = null
      }
      this.#working = null
    })()
  }

  /** 시험용: 대기열이 빌 때까지 기다린다 */
  async idle(): Promise<void> {
    while (this.#working) await this.#working
  }

  async #run(id: string, signal: AbortSignal) {
    const row = this.#q.job.get(id) as unknown as JobRow | undefined
    if (!row || row.state !== 'queued') {
      // 공간이 지워져 작업 행이 사라졌으면 예약만 남는다. 아직 부르지 않았으므로 돌려준다.
      if (!row) {
        this.#q.release.run(id)
        await this.#deleteInputs(id)
      }
      return
    }
    this.#q.start.run(this.#now(), id)
    const outcome = await this.#execute(row, signal)
    if (this.#closing && outcome.state === 'cancelled') return // 서버를 멈춘다. 다음 시작이 '멈춘 작업'으로 정리한다.
    this.#settle(row, outcome)
    await this.#deleteInputs(id)
    this.#log('ai.job', {
      id, feature: row.feature, outcome: outcome.state, ...(outcome.error ? { code: outcome.error.code } : {}),
      ...(outcome.run ? { calls: outcome.run.calls, costMicro: outcome.run.costMicroUsd, uncertain: outcome.run.uncertainCost } : {}),
    })
  }

  async #execute(row: JobRow, signal: AbortSignal): Promise<Outcome> {
    const fail = (error: AiJobError): Outcome => ({ state: 'failed', error })
    const spec = this.#o.features.get(row.feature)
    if (!spec) return fail(jobError('AI_CONFIG', '이 기능을 더 이상 쓸 수 없습니다', false))
    const request = JSON.parse(row.request) as StoredRequest
    const principal: Principal = { kind: 'user', userId: row.user_id, sessionId: '' }
    // 기다리는 사이 권한을 잃었으면 부르지 않는다.
    if (row.space_id !== null && !(await authorize(this.#o.accounts, principal, row.space_id, 'edit')).ok) {
      return fail(jobError('NO_ACCESS', '이 집을 편집할 권한이 없습니다', false))
    }
    // 기다리는 사이 허용 목록에서 빠졌거나 키를 뺐으면 부르지 않는다.
    if (this.access(row.user_id) !== 'ok') return fail(jobError('AI_FORBIDDEN', 'AI를 쓸 수 없습니다', false))

    const limits = imageLimitsFor(row.model)
    const prepared: PreparedImage[] = []
    for (const image of request.images) {
      if (signal.aborted) return { state: 'cancelled', error: ERRORS.cancelled }
      let bytes: Uint8Array | null
      if (image.inputId) {
        bytes = await this.#o.inputs.get(image.inputId)
      } else {
        bytes = (await this.#o.images.read({ kind: 'space', spaceId: row.space_id! }, image.hash))?.bytes ?? null
      }
      if (!bytes) return fail(jobError('IMAGE_GONE', '분석할 이미지가 지워졌습니다', false))
      try {
        prepared.push(await prepareImage(bytes, image.type, { width: image.width, height: image.height }, limits))
      } catch {
        return fail(jobError('AI_IMAGE', '이미지를 준비하지 못했습니다', false))
      }
    }
    if (signal.aborted) return { state: 'cancelled', error: ERRORS.cancelled }

    const options = request.options
    const prompt = spec.prompt(options, { images: prepared.map((p) => p.sent) })
    this.#q.called.run(row.id)
    const run = await this.#runner.run({
      feature: spec.name,
      system: prompt.system,
      text: prompt.text,
      images: prepared.map((p) => p.input),
      schema: spec.schema,
      ...(spec.check ? { check: (value: unknown, context) => spec.check!(value, { ...context, options }) } : {}),
      maxOutputTokens: spec.maxOutputTokens,
      ...(spec.effort ? { effort: spec.effort } : {}),
      ...(spec.cacheSystem ? { cacheSystem: true } : {}),
    }, { model: row.model, signal })
    if (!run.ok) {
      const mapped = ERRORS[run.error.kind]
      if (run.error.kind === 'cancelled') return { state: 'cancelled', error: mapped, run }
      const retryable = run.error.kind === 'limit' ? run.error.limitReason === 'rate' : mapped.retryable
      return { state: 'failed', error: jobError(mapped.code, mapped.message, retryable), run }
    }
    const sent: SentImage[] = prepared.map((p, i) => ({ hash: request.images[i]!.hash, original: p.original, sent: p.sent, scale: p.scale }))
    try {
      const result = spec.finish ? spec.finish(run.value, { images: sent, options }) : run.value
      return { state: 'done', result: result === undefined ? null : result, run }
    } catch {
      return { state: 'failed', error: jobError('AI_FORMAT', 'AI 응답을 읽지 못했습니다. 다시 시도해 주세요', true), run }
    }
  }

  /** 정산: 예약을 지우고 실제 비용(모르면 예약액)을 장부에 넣고 작업을 끝낸다. 한 트랜잭션이다 */
  #settle(row: JobRow, outcome: Outcome) {
    const now = this.#now()
    transaction(this.#db, () => {
      const reservation = this.#q.reservation.get(row.id) as ReservationRow | undefined
      const run = outcome.run
      let cost = 0
      let uncertain = false
      if (run) {
        uncertain = run.uncertainCost
        cost = uncertain ? Math.max(run.costMicroUsd, reservation?.micro ?? row.max_micro) : run.costMicroUsd
        if (run.calls > 0 || cost > 0) {
          let input = 0
          let output = 0
          let cacheWrite = 0
          let cacheRead = 0
          for (const s of run.usage) {
            input += s.inputTokens
            output += s.outputTokens
            cacheWrite += s.cacheWrite5mTokens + s.cacheWrite1hTokens
            cacheRead += s.cacheReadTokens
          }
          const userId = this.#q.liveUser.get(row.user_id) ? row.user_id : null
          this.#q.ledger.run(row.id, userId, row.feature, row.model, run.calls, input, output, cacheWrite, cacheRead, cost,
            uncertain ? 1 : 0, this.#o.config.prices.version, now)
        }
      }
      this.#q.release.run(row.id)
      this.#q.finish.run(outcome.state, outcome.state === 'done' ? JSON.stringify(outcome.result) : null,
        outcome.error ? JSON.stringify(outcome.error) : null, cost, uncertain ? 1 : 0, now, row.id)
    })
  }

  /**
   * 시작할 때: 지난 실행에서 끝나지 않은 작업을 '실패, 다시 시도 가능'으로 정리한다.
   * 호출을 시작하지 않은 작업은 예약을 돌려주고, 호출을 시작한 작업은 실제 비용을 모르므로 예약액을 장부에 넣는다.
   */
  #recover() {
    const now = this.#now()
    const ended = transaction(this.#db, () => {
      const charged = new Map<string, number>()
      for (const r of this.#q.reservations.all() as unknown as ReservationRow[]) {
        if (r.called === 1) {
          this.#q.ledger.run(r.job_id, r.user_id, r.feature, r.model, 1, 0, 0, 0, 0, r.micro, 1, this.#o.config.prices.version, now)
          charged.set(r.job_id, r.micro)
        }
        this.#q.release.run(r.job_id)
      }
      const active = this.#q.active.all() as { id: string }[]
      for (const { id } of active) {
        const micro = charged.get(id) ?? 0
        this.#q.finish.run('failed', null, JSON.stringify(INTERRUPTED), micro, micro > 0 ? 1 : 0, now, id)
      }
      return active.map((j) => j.id)
    })
    if (ended.length > 0) this.#log('ai.recovered', { jobs: ended.length })
    // 남은 입력 파일은 정리(sweep)가 지운다. 여기서는 기다리지 않는다.
    void this.sweep().catch((error: unknown) => this.#log('ai.sweep.error', { message: error instanceof Error ? error.message : String(error) }))
  }

  /** 보존 기간이 지난 결과·장부와, 끝난 작업에 남은 입력, 쓰지 않은 입력, 표에 없는 입력 파일을 지운다 */
  async sweep(): Promise<{ jobs: number; ledger: number; inputs: number; files: number }> {
    const now = this.#now()
    const jobs = Number(this.#q.expireJobs.run(now - AI_RETENTION.resultMs).changes)
    const ledger = Number(this.#q.expireLedger.run(now - AI_RETENTION.ledgerMs).changes)
    let inputs = 0
    for (const { id } of this.#q.staleInputs.all(now - AI_RETENTION.unusedInputMs) as { id: string }[]) {
      await this.#o.inputs.delete(id)
      this.#q.deleteInput.run(id)
      inputs++
    }
    const known = new Set((this.#q.allInputs.all() as { id: string }[]).map((r) => r.id))
    let files = 0
    for (const file of await this.#o.inputs.list()) {
      // 막 올리는 중인 파일(행을 적기 전)을 지우지 않게 잠시 기다린다.
      if (known.has(file.id) || file.modifiedAt > now - AI_RETENTION.unusedInputMs) continue
      await this.#o.inputs.delete(file.id)
      files++
    }
    return { jobs, ledger, inputs, files }
  }

  /** 서버를 멈출 때. 도는 호출을 끊고 기록은 그대로 둔다(다음 시작이 정리한다) */
  async close(): Promise<void> {
    this.#closing = true
    this.#queue.length = 0
    this.#running?.controller.abort()
    await this.#working
  }

  #view(row: JobRow): AiJobView {
    const request = JSON.parse(row.request) as StoredRequest
    const position = row.state === 'queued' ? this.#queue.indexOf(row.id) : -1
    return {
      id: row.id,
      feature: row.feature,
      state: row.state,
      source: request.source,
      spaceId: row.space_id,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      ...(position >= 0 ? { queuePosition: position + (this.#running ? 1 : 0) } : {}),
      reused: row.reused_from !== null,
      maxUsd: usdOf(row.max_micro),
      costUsd: usdOf(row.cost_micro),
      uncertainCost: row.uncertain === 1,
      ...(row.state === 'done' && row.result !== null ? { result: JSON.parse(row.result) as unknown } : {}),
      ...(row.error !== null ? { error: JSON.parse(row.error) as AiJobError } : {}),
    }
  }
}
