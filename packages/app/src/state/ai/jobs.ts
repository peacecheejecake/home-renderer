import type { ServerApi } from '../server/api.ts'
import { Store } from '../store.ts'
import { AiApi, type AiJobInput, type AiJobView } from './api.ts'
import { readLocal, writeLocal } from './local-store.ts'

/** AI 작업을 시작한 집. 서버 집은 공간 id, 이 기기의 집은 집 id다. */
export type AiHomeRef = { kind: 'server'; spaceId: string } | { kind: 'local'; homeId: string }

/** 앱이 보낸 요청. 다시 시도할 때 같은 요청을 다시 보낸다(이 기기의 집은 이미지를 다시 올린다). */
export interface AiRequest {
  feature: string
  home: AiHomeRef
  /** 장면의 이미지 id(이 기기의 집은 이 기기의 저장소 id, 서버 집은 공간 이미지 id) */
  images: string[]
  options?: unknown
}

interface JobRecord {
  request: AiRequest
  at: number
}

export interface AiJobsState {
  jobs: readonly AiJobView[]
  /** 서버 목록을 한 번이라도 읽었다 */
  loaded: boolean
  /** 마지막으로 목록을 읽지 못한 까닭 */
  problem: unknown
}

const KEY = 'home-renderer:ai-jobs'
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
 */
export class AiJobs extends Store<AiJobsState> {
  readonly api: AiApi
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly results = new Map<string, AiJobView>()
  private readonly now: () => number
  private disposed = false

  constructor(api: AiApi, now: () => number = Date.now) {
    super({ jobs: [], loaded: false, problem: null })
    this.api = api
    this.now = now
  }

  private records(): Record<string, JobRecord> {
    return readLocal<Record<string, JobRecord>>(KEY, {})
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

  /** 서버에 목록을 다시 묻는다. 실패하지 않는다(problem에 남긴다). */
  refresh = async (): Promise<void> => {
    try {
      const jobs = await this.api.jobs()
      this.set({ jobs, loaded: true, problem: null })
    } catch (problem) {
      this.set({ ...this.get(), problem })
    }
    this.schedule()
  }

  /** 작업을 만든다. 같은 입력의 결과가 있으면 끝난 작업이 바로 온다. 실패하면 서버 오류를 그대로 던진다. */
  async start(request: AiRequest, input: AiJobInput): Promise<AiJobView> {
    const job = await this.api.create(input)
    const records = { ...this.records(), [job.id]: { request, at: this.now() } }
    const kept = Object.entries(records).sort(([, a], [, b]) => b.at - a.at).slice(0, KEEP)
    writeLocal(KEY, Object.fromEntries(kept))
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
    if (this.timer || this.disposed || !this.get().jobs.some(isActive)) return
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

const shared = new WeakMap<ServerApi, AiJobs>()

/** 서버 연결(탭마다 하나)마다 하나. 편집 화면을 나갔다 와도 같은 목록을 쓴다. */
export function aiJobsFor(server: ServerApi): AiJobs {
  let jobs = shared.get(server)
  if (!jobs) {
    jobs = new AiJobs(new AiApi(server))
    shared.set(server, jobs)
  }
  return jobs
}
