import { Worker } from 'node:worker_threads'
import {
  checkMergeResult, computeMerge, type MergeChecked, type MergeCheckInput, type MergeComputed, type MergeComputeInput,
} from './merge-compute.ts'

/**
 * 계산을 어느 줄에서 할지. room은 방의 차례 안에서 기다리는 계산(병합 적용)이라 미리보기(preview)의 무거운 검사 뒤에
 * 줄 서지 않게 따로 둔다. 그러지 않으면 다른 집의 미리보기 때문에 이 방의 편집이 수 초 멈춘다(M5-6 리뷰).
 */
export type MergeLane = 'room' | 'preview'

/** 병합 계산을 맡는 곳. 서버는 작업자 스레드(MergeWorkers), 시험은 같은 스레드(inProcessMergeRunner)를 쓴다. */
export interface MergeRunner {
  /** 병합 계획과 결과, 적용할 변경. 한도를 넘거나 바쁘면 MergeRunnerError */
  compute(input: MergeComputeInput, lane: MergeLane): Promise<MergeComputed>
  /** 병합 검사와 비교 목록(늘 preview 줄). 한도를 넘거나 바쁘면 MergeRunnerError */
  check(input: MergeCheckInput): Promise<MergeChecked>
  close(): Promise<void>
}

/** TIMEOUT: 한도 안에 끝나지 않았다. BUSY: 기다리는 요청이 너무 많다. FAILED: 스레드가 멈췄거나 계산이 던졌다. */
export class MergeRunnerError extends Error {
  override name = 'MergeRunnerError'
  readonly code: 'TIMEOUT' | 'BUSY' | 'FAILED'
  constructor(code: MergeRunnerError['code'], message: string) {
    super(message)
    this.code = code
  }
}

/** 같은 스레드에서 계산한다. 시간 한도가 없고 계산하는 동안 다른 방이 멈추므로 서버에서는 쓰지 않는다(시험용). */
export const inProcessMergeRunner = (): MergeRunner => ({
  compute: async (input) => computeMerge(structuredClone(input)),
  check: async (input) => checkMergeResult(input),
  close: async () => {},
})

export interface MergeWorkersOptions {
  /**
   * 줄마다 작업자 스레드 수. 기본 preview 1(무거운 검사가 여럿이어도 CPU 코어 하나만 쓴다),
   * room 2(병합 적용은 계획만 하므로 짧고, 두 방이 함께 병합해도 서로 기다리지 않게)
   */
  size?: Partial<Record<MergeLane, number>>
  /** 줄마다 기다릴 수 있는 요청 수. 넘으면 BUSY. 기본 16 */
  queue?: number
  /** room 줄 compute의 한도(ms). 줄에서 기다린 시간도 센다. 방의 차례 안에서 기다리므로 그 방의 편집이 그동안 멈춘다. 기본 5초 */
  roomMs?: number
  /** preview 줄 compute의 한도(ms). 줄에서 기다린 시간도 센다. 기본 10초 */
  computeMs?: number
  /** check의 한도(ms). 줄에서 기다린 시간도 센다. 넘으면 미리보기는 검사 없이 간다. 기본 10초 */
  checkMs?: number
}

const STARTUP_MS = 20_000

interface Slot {
  worker: Worker
  ready: Promise<void>
  pending: Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>
  dead: boolean
}

/**
 * 병합 계산 작업자 스레드 묶음(M5-6 기준 7, M3-16 agents/pool과 같은 방식). 방의 차례 안에서 기다리는 계산(room)과
 * 미리보기(preview)를 서로 다른 스레드 줄에서 한다. 요청 하나를 한 스레드가 맡고, 줄에서 기다린 시간을 포함해 한도를 넘으면
 * 기다리던 요청은 줄에서 빼고, 돌던 요청은 스레드째 끝내고 다음 요청 때 새로 띄운다.
 */
export class MergeWorkers implements MergeRunner {
  readonly #lanes: Record<MergeLane, WorkerLane>
  readonly #roomMs: number
  readonly #computeMs: number
  readonly #checkMs: number

  constructor(options: MergeWorkersOptions = {}) {
    const queue = options.queue ?? 16
    this.#lanes = {
      room: new WorkerLane(options.size?.room ?? 2, queue),
      preview: new WorkerLane(options.size?.preview ?? 1, queue),
    }
    // 방의 차례 안에서 스레드를 처음 띄우면 모듈을 읽는 동안(100ms 남짓) 그 방이 멈추므로 하나를 미리 띄워 둔다.
    this.#lanes.room.warm()
    this.#roomMs = options.roomMs ?? 5_000
    this.#computeMs = options.computeMs ?? 10_000
    this.#checkMs = options.checkMs ?? 10_000
  }

  compute(input: MergeComputeInput, lane: MergeLane): Promise<MergeComputed> {
    return this.#lanes[lane].run('compute', input, lane === 'room' ? this.#roomMs : this.#computeMs) as Promise<MergeComputed>
  }

  check(input: MergeCheckInput): Promise<MergeChecked> {
    return this.#lanes.preview.run('check', input, this.#checkMs) as Promise<MergeChecked>
  }

  async close() {
    await Promise.all([this.#lanes.room.close(), this.#lanes.preview.close()])
  }
}

/** 한 줄의 작업자 스레드들 */
class WorkerLane {
  readonly #size: number
  readonly #queue: number
  readonly #idle: Slot[] = []
  readonly #waiting: ((slot: Slot) => void)[] = []
  #started = 0
  #next = 1
  #closed = false

  constructor(size: number, queue: number) {
    this.#size = size
    this.#queue = queue
  }

  /** 스레드 하나를 미리 띄워 쉬게 둔다. */
  warm() {
    if (this.#closed || this.#started >= this.#size) return
    this.#idle.push(this.#spawn())
  }

  #spawn(): Slot {
    const worker = new Worker(new URL('./merge-worker.ts', import.meta.url))
    const slot: Slot = { worker, ready: Promise.resolve(), pending: new Map(), dead: false }
    slot.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new MergeRunnerError('FAILED', '병합 작업자를 띄우지 못했습니다')), STARTUP_MS)
      worker.on('message', (message: { ready?: true; id?: number; ok?: boolean; value?: unknown; message?: string }) => {
        if (message.ready) {
          clearTimeout(timer)
          resolve()
          return
        }
        const waiter = slot.pending.get(message.id!)
        if (!waiter) return
        slot.pending.delete(message.id!)
        if (message.ok) waiter.resolve(message.value)
        else waiter.reject(new MergeRunnerError('FAILED', message.message ?? '병합 계산이 실패했습니다'))
      })
      worker.once('exit', () => {
        clearTimeout(timer)
        reject(new MergeRunnerError('FAILED', '병합 작업자가 멈췄습니다'))
      })
    })
    slot.ready.catch((error: Error) => this.#kill(slot, error))
    worker.on('error', (error) => {
      console.error('[history] 병합 작업자 오류', error)
      this.#kill(slot, new MergeRunnerError('FAILED', '병합 작업자가 멈췄습니다'))
    })
    worker.on('exit', () => this.#kill(slot, new MergeRunnerError('FAILED', '병합 작업자가 멈췄습니다')))
    this.#started++
    return slot
  }

  #kill(slot: Slot, error: Error) {
    if (slot.dead) return
    slot.dead = true
    this.#started--
    for (const waiter of slot.pending.values()) waiter.reject(error)
    slot.pending.clear()
    void slot.worker.terminate()
  }

  /** 스레드를 얻는다. deadline(performance.now)까지 얻지 못하면 줄에서 빠지고 TIMEOUT이다. */
  async #take(deadline: number, ms: number): Promise<Slot> {
    // 쉬는 동안 멈춘 스레드는 건너뛴다(#kill이 이미 수에서 뺐다).
    for (let idle = this.#idle.pop(); idle; idle = this.#idle.pop()) if (!idle.dead) return idle
    if (this.#started < this.#size) return this.#spawn()
    if (this.#waiting.length >= this.#queue) throw new MergeRunnerError('BUSY', '병합 계산이 밀려 있습니다. 잠시 뒤 다시 해 주세요')
    return new Promise((resolve, reject) => {
      const take = (slot: Slot) => {
        clearTimeout(timer)
        resolve(slot)
      }
      const timer = setTimeout(() => {
        const at = this.#waiting.indexOf(take)
        if (at >= 0) this.#waiting.splice(at, 1)
        reject(new MergeRunnerError('TIMEOUT', `병합 계산이 ${ms}ms 안에 끝나지 않았습니다(차례를 기다림)`))
      }, Math.max(0, deadline - performance.now()))
      this.#waiting.push(take)
    })
  }

  #give(slot: Slot) {
    const next = this.#waiting.shift()
    if (slot.dead) {
      if (next) next(this.#spawn())
      return
    }
    if (next) next(slot)
    else if (this.#closed) void slot.worker.terminate()
    else this.#idle.push(slot)
  }

  async run(method: 'compute' | 'check', input: unknown, ms: number): Promise<unknown> {
    if (this.#closed) throw new MergeRunnerError('FAILED', '서버가 멈추는 중입니다')
    // 한도는 줄에서 기다린 시간부터 센다. 방의 차례 안에서 기다리는 계산이 남의 계산 뒤에서 한도 없이 기다리지 않게 한다.
    let deadline = performance.now() + ms
    const slot = await this.#take(deadline, ms)
    try {
      // 스레드를 띄우는 시간(모듈 읽기, 부하 때 수 초)은 한도에서 뺀다. 한도를 넘은 스레드를 끝낸 직후의 정상 요청이
      // 새 스레드를 기다리다 TIMEOUT이 되지 않게 한다. 띄우기 자체는 STARTUP_MS를 넘으면 FAILED다.
      const startup = performance.now()
      await slot.ready
      deadline += performance.now() - startup
      const id = this.#next++
      let timer: NodeJS.Timeout | undefined
      const result = new Promise<unknown>((resolve, reject) => {
        slot.pending.set(id, { resolve, reject })
        timer = setTimeout(() => this.#kill(slot, new MergeRunnerError('TIMEOUT', `병합 계산이 ${ms}ms 안에 끝나지 않았습니다`)),
          Math.max(0, deadline - performance.now()))
      })
      slot.worker.postMessage({ id, method, input })
      try {
        return await result
      } finally {
        clearTimeout(timer)
      }
    } finally {
      this.#give(slot)
    }
  }

  async close() {
    this.#closed = true
    const idle = this.#idle.splice(0)
    await Promise.all(idle.map((slot) => {
      slot.dead = true
      return slot.worker.terminate()
    }))
  }
}
