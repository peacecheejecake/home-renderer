import { ConnectionError, connectionFailure, runTool, type ToolCall, type ToolReply } from '@home-renderer/mcp'
import { Worker } from 'node:worker_threads'
import { AgentConnection, HOST_METHODS, type HostPort } from './connection.ts'
import { Endpoint } from './rpc.ts'

/** 도구 하나를 실행하는 곳. 기본은 작업자 스레드 묶음(AgentPool)이고, 테스트는 같은 스레드에서 실행해도 된다. */
export interface AgentRunner {
  run(host: HostPort, owner: string, call: ToolCall): Promise<ToolReply>
  close(): Promise<void>
}

const logError = (call: ToolCall) => (error: unknown) => {
  console.error('[agents] 도구 실행 중 오류', call.tool, error instanceof Error ? error.stack ?? error.message : error)
}

/** 같은 스레드에서 실행한다. 시간 한도가 없으므로 서버에서는 쓰지 않는다(테스트용). */
export const inProcessRunner = (): AgentRunner => ({
  run: (host, owner, call) => runTool(new AgentConnection(host, owner), call, logError(call)),
  close: async () => {},
})

export interface AgentPoolOptions {
  /** 동시에 실행할 도구 수(작업자 스레드 수). 기본 2 */
  size?: number
  /** 기다릴 수 있는 요청 수. 넘으면 BUSY. 기본 20 */
  queue?: number
  /**
   * 주 스레드가 작업자의 콜백(편집 계산 등)을 기다리는 한도(ms). 편집 계산은 실시간 방의 차례 안에서 돌아
   * 그동안 같은 집의 다른 편집이 기다리므로 짧게 둔다. 기본 5초
   */
  stepMs?: number
  /** 도구 하나의 한도(ms). 기본 30초 */
  callMs?: number
}

/** 작업자를 띄우는 한도(ms). 모듈을 처음 읽을 때 오래 걸릴 수 있다. */
const STARTUP_MS = 20_000

interface Slot {
  worker: Worker
  /** 작업자가 모듈을 다 읽었을 때 풀린다. 띄우는 시간은 도구의 한도에 넣지 않는다. */
  ready: Promise<void>
  endpoint: Endpoint
  host: HostPort | null
  dead: boolean
}

/**
 * 작업자 스레드 묶음(M3-16). 도구 하나를 한 스레드가 맡는다. 한도를 넘으면 스레드를 끝내고 새로 띄운다.
 * 편집 계산(runEdits)이 한도를 넘으면 방의 serverSubmit이 받은 build가 실패해 아무것도 적용되지 않는다.
 */
export class AgentPool implements AgentRunner {
  readonly #size: number
  readonly #queue: number
  readonly #stepMs: number
  readonly #callMs: number
  readonly #idle: Slot[] = []
  readonly #waiting: ((slot: Slot) => void)[] = []
  #started = 0
  #closed = false

  constructor(options: AgentPoolOptions = {}) {
    this.#size = options.size ?? 2
    this.#queue = options.queue ?? 20
    this.#stepMs = options.stepMs ?? 5_000
    this.#callMs = options.callMs ?? 30_000
  }

  #spawn(): Slot {
    const worker = new Worker(new URL('./worker.ts', import.meta.url))
    const slot = {} as Slot
    const handlers = Object.fromEntries(HOST_METHODS.map((name) => [`host.${name}`, (...args: unknown[]) => {
      const host = slot.host
      if (!host) throw new Error('맡은 도구가 없다')
      return (host[name] as (...a: unknown[]) => unknown)(...args)
    }]))
    const endpoint = new Endpoint(worker, handlers, {
      wrapCallback: (call) => this.#limit(slot, this.#stepMs, call),
    })
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new ConnectionError('UNAVAILABLE', undefined, '서버의 작업자를 띄우지 못했습니다')), STARTUP_MS)
      worker.on('message', (message: { t?: string }) => {
        if (message?.t !== 'ready') return
        clearTimeout(timer)
        resolve()
      })
      worker.once('exit', () => {
        clearTimeout(timer)
        reject(new ConnectionError('UNAVAILABLE', undefined, '서버의 작업자가 멈췄습니다'))
      })
    })
    ready.catch((error: Error) => this.#kill(slot, error))
    Object.assign(slot, { worker, endpoint, ready, host: null, dead: false })
    worker.on('error', (error) => {
      console.error('[agents] 작업자 스레드 오류', error)
      this.#kill(slot, new ConnectionError('UNAVAILABLE', undefined, '서버의 작업자가 멈췄습니다'))
    })
    worker.on('exit', () => this.#kill(slot, new ConnectionError('UNAVAILABLE', undefined, '서버의 작업자가 멈췄습니다')))
    this.#started++
    return slot
  }

  #kill(slot: Slot, error: Error) {
    if (slot.dead) return
    slot.dead = true
    this.#started--
    slot.endpoint.close(error)
    void slot.worker.terminate()
  }

  /** 한도 안에 끝나지 않으면 스레드를 끝낸다. 끝내면 기다리던 것이 모두 실패한다. */
  async #limit<T>(slot: Slot, ms: number, call: () => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new ConnectionError('TIMEOUT')
        this.#kill(slot, error)
        reject(error)
      }, ms)
    })
    try {
      return await Promise.race([call(), timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  async #take(): Promise<Slot | null> {
    const idle = this.#idle.pop()
    if (idle) return idle
    if (this.#started < this.#size) return this.#spawn()
    if (this.#waiting.length >= this.#queue) return null
    return new Promise((resolve) => this.#waiting.push(resolve))
  }

  #give(slot: Slot) {
    slot.host = null
    const next = this.#waiting.shift()
    if (slot.dead) {
      if (next) next(this.#spawn())
      return
    }
    if (next) next(slot)
    else if (this.#closed) void slot.worker.terminate()
    else this.#idle.push(slot)
  }

  async run(host: HostPort, owner: string, call: ToolCall): Promise<ToolReply> {
    if (this.#closed) return connectionFailure('UNAVAILABLE')
    const slot = await this.#take()
    if (!slot) return connectionFailure('BUSY')
    slot.host = host
    try {
      await slot.ready
      return await this.#limit(slot, this.#callMs, () => slot.endpoint.call('run', [call, owner]) as Promise<ToolReply>)
    } catch (error) {
      if (error instanceof ConnectionError) return connectionFailure(error.code, error.reason)
      logError(call)(error)
      return connectionFailure('UNAVAILABLE')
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
