import { createHash, randomInt, timingSafeEqual } from 'node:crypto'

/** 서로 헷갈리는 글자(0과 O, 1과 I와 L)를 뺐다. */
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const LENGTH = 8

const normalize = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '')
const digest = (code: string) => createHash('sha256').update(code).digest()

export interface PairingOptions {
  /** 새 코드를 터미널에 보여준다. */
  show(code: string): void
  /** 여러 번 틀려 잠갔다. 잠긴 동안의 시도마다 부르지는 않는다. */
  onLock(): void
  /** 잠금이 풀려 다시 적을 수 있다. */
  onUnlock(): void
  lifetime: number
  tries: number
  lock: number
}

/**
 * 짝짓기 코드. 프로그램 전체에 하나만 있고 틀린 횟수도 함께 센다.
 * 연결마다 세면 연결을 여럿 열어 얼마든지 시도할 수 있다.
 */
export class Pairing {
  readonly #options: PairingOptions
  #code: { value: string; expires: number } | null = null
  #wrong = 0
  #lock: NodeJS.Timeout | null = null

  constructor(options: PairingOptions) { this.#options = options }

  get isLocked() { return this.#lock !== null }

  /** 쓸 수 있는 코드가 없으면 새로 만들어 보여준다. */
  prepare() {
    if (this.#lock || (this.#code && Date.now() < this.#code.expires)) return
    const value = Array.from({ length: LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('')
    this.#code = { value, expires: Date.now() + this.#options.lifetime }
    this.#wrong = 0
    this.#options.show(`${value.slice(0, 4)}-${value.slice(4)}`)
  }

  /** 맞으면 코드를 버린다. 한 번만 쓸 수 있다. */
  try(code: string): 'ok' | 'wrong-code' | 'too-many-tries' {
    if (this.#lock) return 'too-many-tries'
    // 시간이 지난 코드였으면 새 코드를 보여주고 틀린 것으로 센다.
    this.prepare()
    if (timingSafeEqual(digest(normalize(code)), digest(this.#code!.value))) {
      this.#code = null
      return 'ok'
    }
    this.#wrong++
    if (this.#wrong < this.#options.tries) return 'wrong-code'
    this.#code = null
    this.#lock = setTimeout(() => {
      this.#lock = null
      this.#options.onUnlock()
    }, this.#options.lock)
    this.#lock.unref()
    this.#options.onLock()
    return 'too-many-tries'
  }

  close() { if (this.#lock) clearTimeout(this.#lock) }
}
