import { LibraryError } from '@home-renderer/furniture'
import { ConnectionError, EditProblem, InputError, Refused, type ConnectionProblem } from '@home-renderer/mcp'
import { SceneError } from '@home-renderer/scene-core'

/**
 * 주 스레드와 작업자 스레드가 서로의 메서드를 부르는 길(M3-16). 양쪽이 같은 모양이다.
 * 함수 인자(도구의 step, reply 콜백)는 번호로 바꿔 보내고, 받은 쪽은 그 번호를 부르는 대리 함수로 받는다.
 * 콜백은 그 요청이 끝나기 전까지만 불리므로 답이 오면 지운다.
 */

export interface Port {
  postMessage(message: unknown): void
  on(event: 'message', listener: (message: unknown) => void): unknown
}

type Message =
  | { t: 'req'; id: number; method?: string; fn?: number; args: unknown[] }
  | { t: 'res'; id: number; ok: true; value: unknown }
  | { t: 'res'; id: number; ok: false; error: WireError }

interface WireError { name: string; message: string; code?: string; reason?: string; details?: Record<string, unknown>; path?: string }

const FN = '__rpcFunction'

/** 오류를 받는 쪽에서 같은 종류로 다시 만들 수 있게 바꾼다. 도구가 종류로 안내를 고른다(tools.ts knownFailure). */
function encodeError(error: unknown): WireError {
  if (error instanceof ConnectionError) return { name: 'ConnectionError', message: error.message, code: error.code, ...(error.reason !== undefined && { reason: error.reason }) }
  if (error instanceof EditProblem) return { name: 'EditProblem', message: error.message, code: error.code, details: error.details }
  if (error instanceof SceneError) return { name: 'SceneError', message: error.message, code: error.code }
  if (error instanceof Refused) return { name: 'Refused', message: error.message, code: error.code }
  if (error instanceof LibraryError) return { name: 'LibraryError', message: error.message, code: error.code }
  if (error instanceof InputError) return { name: 'InputError', message: error.message, path: error.path }
  return { name: 'Error', message: error instanceof Error ? error.message : String(error) }
}

function decodeError(wire: WireError): Error {
  switch (wire.name) {
    case 'ConnectionError': return new ConnectionError(wire.code as ConnectionProblem, wire.message, wire.reason)
    case 'EditProblem': return new EditProblem(wire.message, wire.details, wire.code as 'INVALID' | 'NOT_FOUND')
    case 'SceneError': return new SceneError(wire.code as 'NOT_FOUND' | 'INVALID' | 'LIMIT', wire.message)
    case 'Refused': return new Refused(wire.code ?? 'REFUSED', wire.message)
    case 'LibraryError': return new LibraryError(wire.code as LibraryError['code'], wire.message)
    case 'InputError': return new InputError(wire.path ?? '', wire.message)
    default: return new Error(wire.message)
  }
}

export type Handlers = Record<string, (...args: never[]) => unknown>

export class Endpoint {
  readonly #port: Port
  readonly #handlers: Handlers
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; fns: number[] }>()
  readonly #fns = new Map<number, (...args: unknown[]) => unknown>()
  /** 반대쪽 콜백을 부를 때 감싼다(시간 한도). */
  readonly #wrap: <T>(call: () => Promise<T>) => Promise<T>
  #next = 1
  #closed: Error | null = null

  constructor(port: Port, handlers: Handlers, options: { wrapCallback?: <T>(call: () => Promise<T>) => Promise<T> } = {}) {
    this.#port = port
    this.#handlers = handlers
    this.#wrap = options.wrapCallback ?? ((call) => call())
    port.on('message', (message) => { void this.#receive(message as Message) })
  }

  call(method: string, args: unknown[]): Promise<unknown> {
    return this.#send({ method }, args)
  }

  /** 반대쪽이 끝났다. 기다리던 것을 모두 실패시킨다. */
  close(error: Error) {
    this.#closed = error
    for (const { reject } of this.#pending.values()) reject(error)
    this.#pending.clear()
    this.#fns.clear()
  }

  #send(target: { method?: string; fn?: number }, args: unknown[]): Promise<unknown> {
    if (this.#closed) return Promise.reject(this.#closed)
    const id = this.#next++
    const fns: number[] = []
    const wire = args.map((arg) => {
      if (typeof arg !== 'function') return arg
      const n = this.#next++
      this.#fns.set(n, arg as (...a: unknown[]) => unknown)
      fns.push(n)
      return { [FN]: n }
    })
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, fns })
      this.#port.postMessage({ t: 'req', id, ...target, args: wire } satisfies Message)
    })
  }

  async #receive(message: Message) {
    if (message.t !== 'req' && message.t !== 'res') return
    if (message.t === 'res') {
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      for (const n of pending.fns) this.#fns.delete(n)
      if (message.ok) pending.resolve(message.value)
      else pending.reject(decodeError(message.error))
      return
    }
    const args = message.args.map((arg) => {
      const n = arg !== null && typeof arg === 'object' && FN in arg ? (arg as Record<string, number>)[FN] : undefined
      return n === undefined ? arg : (...a: unknown[]) => this.#wrap(() => this.#send({ fn: n }, a))
    })
    try {
      const target = message.fn !== undefined ? this.#fns.get(message.fn) : message.method !== undefined ? this.#handlers[message.method] : undefined
      if (!target) throw new Error(`없는 대상: ${message.method ?? message.fn}`)
      const value = await (target as (...a: unknown[]) => unknown)(...args)
      this.#port.postMessage({ t: 'res', id: message.id, ok: true, value } satisfies Message)
    } catch (error) {
      if (this.#closed) return
      this.#port.postMessage({ t: 'res', id: message.id, ok: false, error: encodeError(error) } satisfies Message)
    }
  }
}
