import type { Account } from '../server/account.ts'
import { isServerError, type ServerApi } from '../server/api.ts'
import { Store } from '../store.ts'
import { AiApi, type AiJobInput, type AiJobView } from './api.ts'
import { dropUnscoped, readLocal, writeLocal } from './local-store.ts'

/** AI 작업을 시작한 집. 서버 집은 공간 id, 이 기기의 집은 집 id다. */
export type AiHomeRef = { kind: 'server'; spaceId: string } | { kind: 'local'; homeId: string }

/** 앱이 보낸 요청. 다시 시도할 때 같은 요청을 다시 보낸다(이 기기의 집은 이미지를 다시 올린다). */
export interface AiRequest {
  feature: string
  home: AiHomeRef
  /** 장면의 이미지 id(이 기기의 집은 이 기기의 저장소 id, 서버 집은 공간 이미지 id) */
  images: string[]
  options?: unknown
  /**
   * 결과를 붙일 대상(사진 색은 방 id). 서버로 보내지 않고 이 브라우저에만 남긴다. 옵션에 넣으면 재사용 열쇠가 달라져
   * 같은 사진도 대상마다 다시 부르게 된다.
   */
  target?: string
  /**
   * 서버 집이어도 공간 이미지가 아니라 분석 입력으로 올린다. images는 그 집에 저장하지 않은 이미지(스크린샷에서 자른 것, M4-10b)를
   * 이 창에서만 가리킨다. 그래서 창을 닫은 뒤에는 같은 요청으로 다시 시도할 수 없다.
   */
  upload?: boolean
  /**
   * 옵션을 이 브라우저의 작업 기록에 남기지 않는다. 상품 페이지 글(M4-12b)처럼 길고 결과를 양식에서만 보는 기능이 쓴다.
   * 그런 작업은 작업 목록에서 같은 요청으로 다시 시도하지 않는다(elsewhere).
   */
  forgetOptions?: boolean
}

interface JobRecord {
  request: AiRequest
  at: number
}

/** 서버 대기열이 차서(BUSY) 아직 만들지 못한 작업. 앞 작업이 끝나면 이어서 만든다 */
export interface DeferredJob {
  request: AiRequest
  input: AiJobInput
}

/** 기다리는 작업을 버리는 시간. 서버가 쓰지 않은 분석 입력을 한 시간 뒤 지우므로 그 전에 포기한다 */
const DEFERRED_MS = 50 * 60 * 1000

export interface AiJobsState {
  jobs: readonly AiJobView[]
  /** 서버 목록을 한 번이라도 읽었다 */
  loaded: boolean
  /** 마지막으로 목록을 읽지 못한 까닭 */
  problem: unknown
  /** 대기열이 차서 기다리는 작업(이미지마다 작업 하나인 기능). 이 브라우저에만 있다 */
  deferred: readonly DeferredJob[]
}

const KEY = 'home-renderer:ai-jobs'
const DEFERRED_KEY = 'home-renderer:ai-deferred'
/** 이 브라우저가 기억하는 작업 수. 서버도 7일 안의 작업만 목록으로 준다. */
const KEEP = 100
const POLL_MS = 1000
const POLL_SLOW_MS = 5000

export const isActive = (job: Pick<AiJobView, 'state'>) => job.state === 'queued' || job.state === 'running'

export const sameHome = (a: AiHomeRef, b: AiHomeRef) =>
  a.kind === 'server' ? b.kind === 'server' && a.spaceId === b.spaceId : b.kind === 'local' && a.homeId === b.homeId

/**
 * 내 AI 작업 목록(M4-5 기준 4). 작업 상태는 서버가 갖고, 여기서는 읽어 오고 도는 동안 다시 묻는다.
 * 그래서 다른 화면으로 가거나 새로고침해도 refresh()로 다시 찾는다.
 * 이 기기의 집 작업은 서버가 어느 집인지 모르므로(입력만 올린다) 이 브라우저에 요청을 함께 적어 둔다.
 *
 * 작업은 서버에서 로그인한 사람의 것이고 비용도 그 사람 몫이다. 그래서 요청 기록과 기다리는 작업은 집 종류와 관계없이
 * 로그인한 사람마다 따로 둔다(열쇠 끝에 사람 id). 로그인하지 않았으면 아무것도 읽거나 시작하지 않는다.
 * 같은 탭에서 계정이 바뀌면 목록을 비우고 새 사람의 기록으로 다시 시작한다(ownerChanged).
 */
export class AiJobs extends Store<AiJobsState> {
  readonly api: AiApi
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly results = new Map<string, AiJobView>()
  private readonly now: () => number
  /** 지금 로그인한 사람 id(이 탭의 Account) */
  private readonly owner: () => string | null
  /** 목록과 기다림을 읽어 온 사람 */
  private current: string | null
  private disposed = false

  constructor(api: AiApi, owner: () => string | null, now: () => number = Date.now) {
    super({ jobs: [], loaded: false, problem: null, deferred: [] })
    this.api = api
    this.owner = owner
    this.now = now
    this.current = owner()
    this.stored()
  }

  /** 로그인한 사람이 바뀌었으면 앞 사람의 목록·결과·기다림을 내려놓는다. 앞 사람의 기다림은 그 사람 열쇠에 남는다. */
  ownerChanged() {
    const next = this.owner()
    if (next === this.current) return
    this.current = next
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.results.clear()
    this.busyAt = Infinity
    this.set({ jobs: [], loaded: false, problem: null, deferred: [] })
    this.stored()
  }

  private key(base: string): string | null {
    return this.current === null ? null : `${base}:${this.current}`
  }

  private records(): Record<string, JobRecord> {
    const key = this.key(KEY)
    return key ? readLocal<Record<string, JobRecord>>(key, {}) : {}
  }

  /** 이 브라우저에서 시작한 작업의 요청. 다른 기기에서 시작했으면 null */
  requestOf(jobId: string): AiRequest | null {
    return this.records()[jobId]?.request ?? null
  }

  /** 이 집의 작업. 서버 집은 서버가 알려 준 공간으로, 이 기기의 집은 이 브라우저의 기록으로 찾는다. */
  forHome(home: AiHomeRef): AiJobView[] {
    const records = this.records()
    return this.get().jobs.filter((job) => {
      const request = records[job.id]?.request
      if (request) return sameHome(request.home, home)
      return home.kind === 'server' && job.spaceId === home.spaceId
    })
  }

  /**
   * 기다리는 작업 목록. 같은 브라우저의 다른 탭도 이어서 만들 수 있으므로 늘 저장소를 기준으로 하고, 메모리 상태는 보이기 위한 사본이다.
   * 오래 기다린 것은 버린다(서버가 입력을 지웠을 것이다).
   */
  private stored(): (DeferredJob & { at: number })[] {
    const key = this.key(DEFERRED_KEY)
    const list = key ? this.fresh(readLocal<unknown[]>(key, [])) : []
    if (!sameList(list, this.get().deferred)) this.set({ ...this.get(), deferred: list })
    return list
  }

  private store(list: readonly (DeferredJob & { at: number })[]) {
    const key = this.key(DEFERRED_KEY)
    if (key) writeLocal(key, list)
    this.set({ ...this.get(), deferred: list })
  }

  /** 이 집에서 대기열이 차 기다리는 작업 */
  waitingFor(home: AiHomeRef): DeferredJob[] {
    return this.get().deferred.filter((d) => sameHome(d.request.home, home))
  }

  /** 이 집의 기다리는 작업을 버린다(사용자가 취소). 올려 둔 입력도 지운다 */
  dropWaiting(home: AiHomeRef) {
    const list = this.stored()
    for (const d of list) if (sameHome(d.request.home, home) && d.input.source.kind === 'upload') for (const id of d.input.source.inputs) void this.api.deleteInput(id)
    this.store(list.filter((d) => !sameHome(d.request.home, home)))
  }

  /** 서버에 목록을 다시 묻는다. 실패하지 않는다(problem에 남긴다). */
  refresh = async (): Promise<void> => {
    this.ownerChanged()
    const asked = this.current
    try {
      const jobs = await this.api.jobs()
      // 묻는 사이 계정이 바뀌었으면 이 답은 버린다.
      if (asked !== this.current) return
      this.set({ ...this.get(), jobs, loaded: true, problem: null })
      await this.launchDeferred()
    } catch (problem) {
      this.set({ ...this.get(), problem })
    }
    this.schedule()
  }

  /**
   * 여러 작업을 차례로 만든다(이미지마다 작업 하나인 기능). 서버 대기열이 차면(BUSY, 사람마다 3개·서버 5개) 나머지는
   * 이 브라우저에 남겨 두었다가 앞 작업이 끝날 때 이어서 만든다. 첫 작업부터 대기열이 차 있어도 내 작업이 돌고 있으면
   * 모두 기다린다(started가 빈다). 내 작업이 돌지 않는데 BUSY거나(다른 사람 작업으로 참) 다른 오류로 첫 작업을
   * 만들지 못하면 서버 오류를 그대로 던진다. 중간에 다른 오류로 멈추면 만든 것까지 돌려주고 그 오류를 problem에 담는다.
   */
  async startAll(list: readonly DeferredJob[]): Promise<{ started: AiJobView[]; deferred: number; problem: unknown }> {
    const started: AiJobView[] = []
    for (const [i, one] of list.entries()) {
      try {
        started.push(await this.start(one.request, one.input))
      } catch (error) {
        if (isBusy(error) && this.get().jobs.some(isActive)) {
          this.defer(list.slice(i))
          return { started, deferred: list.length - i, problem: null }
        }
        if (started.length === 0) throw error
        return { started, deferred: 0, problem: error }
      }
    }
    return { started, deferred: 0, problem: null }
  }

  private fresh(list: readonly unknown[]): (DeferredJob & { at: number })[] {
    return list.filter((d): d is DeferredJob & { at: number } => isDeferred(d) && typeof (d as unknown as { at?: unknown }).at === 'number'
      && this.now() - (d as unknown as { at: number }).at < DEFERRED_MS)
  }

  private defer(list: readonly DeferredJob[]) {
    const at = this.now()
    this.store([...this.stored(), ...list.map((d) => ({ ...d, at }))])
    this.busyAt = this.get().jobs.filter(isActive).length
    this.schedule()
  }

  /** 대기열이 찼을 때 돌던 내 작업 수. 그보다 줄었을 때만 다시 만들어 본다(1초마다 거절받지 않게) */
  private busyAt = Infinity
  private launching = false

  private async whoami(): Promise<string | null> {
    try {
      return (await this.api.server.session())?.id ?? null
    } catch {
      return null
    }
  }

  /**
   * 기다리는 작업을 앞에서부터 만든다. 만들기 전에 저장소에서 먼저 빼서(claim) 다른 탭이 같은 작업을 다시 만들지 않게 한다.
   * 저장소 읽기와 쓰기 사이에 기다림이 없어 한 브라우저의 탭끼리는 겹치지 않는다. 다시 BUSY면 맨 앞에 돌려놓고 멈추고,
   * 다른 오류(입력이 지워짐 등)면 그 작업은 버린다.
   */
  private async launchDeferred() {
    if (this.launching || this.stored().length === 0) return
    const active = this.get().jobs.filter(isActive).length
    if (active >= this.busyAt) return
    this.launching = true
    try {
      // 다른 탭에서 로그아웃하거나 다른 계정으로 바꿨으면 이 탭의 Account는 모른 채 서버 세션(쿠키)만 바뀐다.
      // 기다리는 작업은 그 사람 이름과 비용으로 만들어지므로 시작 전에 서버에 지금 누구인지 묻는다.
      const owner = this.current
      if (owner === null || (await this.whoami()) !== owner || owner !== this.current) return
      for (;;) {
        // 만드는 사이 계정이 바뀌면 멈춘다. 새 사람의 기다림은 그 사람 세션을 확인한 뒤 다음 refresh에서 잇는다.
        if (this.current !== owner) return
        const [next, ...rest] = this.stored()
        if (!next) break
        this.store(rest)
        try {
          await this.start(next.request, next.input)
        } catch (error) {
          if (isBusy(error) && this.get().jobs.some(isActive)) {
            this.store([next, ...this.stored()])
            this.busyAt = this.get().jobs.filter(isActive).length
            return
          }
          // 만들 수 없는 작업이다. 그 사진은 '분석하지 않음'으로 보이고 다시 누르면 새로 보낸다.
          if (next.input.source.kind === 'upload') for (const id of next.input.source.inputs) void this.api.deleteInput(id)
        }
      }
      this.busyAt = Infinity
    } finally {
      this.launching = false
    }
  }

  /** 작업을 만든다. 같은 입력의 결과가 있으면 끝난 작업이 바로 온다. 실패하면 서버 오류를 그대로 던진다. */
  async start(request: AiRequest, input: AiJobInput): Promise<AiJobView> {
    const job = await this.api.create(input)
    const { options: _options, ...withoutOptions } = request
    const records = { ...this.records(), [job.id]: { request: request.forgetOptions ? withoutOptions : request, at: this.now() } }
    const kept = Object.entries(records).sort(([, a], [, b]) => b.at - a.at).slice(0, KEEP)
    const key = this.key(KEY)
    if (key) writeLocal(key, Object.fromEntries(kept))
    this.put(job)
    this.schedule()
    return job
  }

  async cancel(jobId: string): Promise<AiJobView> {
    const job = await this.api.cancel(jobId)
    this.put(job)
    return job
  }

  /** 끝난 작업의 결과. 한 번 읽으면 기억한다. */
  async result(jobId: string): Promise<AiJobView> {
    const known = this.results.get(jobId)
    if (known) return known
    const job = await this.api.job(jobId)
    if (job.state === 'done') this.results.set(jobId, job)
    this.put(job)
    return job
  }

  private put(job: AiJobView) {
    const { result: _, ...view } = job
    const jobs = this.get().jobs.filter((j) => j.id !== job.id)
    this.set({ ...this.get(), jobs: [view, ...jobs].sort((a, b) => b.createdAt - a.createdAt) })
  }

  /** 도는 작업이 있으면 곧 다시 묻는다. 구독자가 없으면 천천히 묻는다. */
  private schedule() {
    if (this.timer || this.disposed || !(this.get().jobs.some(isActive) || this.stored().length > 0)) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.refresh()
    }, this.get().problem ? POLL_SLOW_MS : POLL_MS)
  }

  dispose() {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

const sameList = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && JSON.stringify(a) === JSON.stringify(b)

const isBusy = (error: unknown) => isServerError(error) && error.code === 'BUSY'

const isDeferred = (d: unknown): d is DeferredJob => {
  const v = d as DeferredJob
  return typeof v === 'object' && v !== null && typeof v.request?.feature === 'string' && Array.isArray(v.request.images)
    && typeof v.input?.feature === 'string' && typeof v.input.source === 'object' && v.input.source !== null
}

const shared = new WeakMap<ServerApi, AiJobs>()

/**
 * 서버 연결(탭마다 하나)마다 하나. 편집 화면을 나갔다 와도 같은 목록을 쓴다.
 * 로그인 상태를 따라 사람이 바뀌면 그 사람의 기록으로 바꾼다.
 */
export function aiJobsFor(server: { api: ServerApi; account: Pick<Account, 'userId' | 'subscribe'> }): AiJobs {
  let jobs = shared.get(server.api)
  if (!jobs) {
    // 사람마다 나누기 전의 기록(배포 전)은 누구 것인지 몰라 버린다.
    dropUnscoped()
    const created = new AiJobs(new AiApi(server.api), () => server.account.userId())
    server.account.subscribe(() => created.ownerChanged())
    jobs = created
    shared.set(server.api, jobs)
  }
  return jobs
}
