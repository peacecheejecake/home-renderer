import { createId } from '@home-renderer/scene-core'

/**
 * 같은 브라우저의 탭들이 서로를 피하는 방법. 모두 Web Locks를 쓰므로 탭이 닫히거나 죽으면 브라우저가 풀어 준다.
 *
 * - 열어 둔 집(`open/집/탭`): 집을 연 탭이 나갈 때까지 쥔다. 사용자가 같은 집을 두 탭에서 여는 것은 막지 않는다.
 * - 에이전트의 차례(`agent-turn`): 에이전트의 변경 하나가 집을 읽고 저장할 때까지 혼자 쥔다. 집을 여는 쪽은 위의 표시를
 *   먼저 하고 이 차례가 비기를 기다린 뒤에 읽는다. 그래서 변경보다 먼저 표시한 탭은 변경하는 쪽이 보고 피하고,
 *   나중에 표시한 탭은 저장이 끝난 내용을 읽는다. 어느 쪽이든 옛 내용을 들고 있다가 저장이 부딪히는 일이 없다.
 */
const SCOPE = 'home-renderer'
const TURN = `${SCOPE}/agent-turn`

/**
 * https나 localhost가 아닌 주소로 열었거나 오래된 브라우저에는 없다. 그런 곳에서는 에이전트를 연결하지 않는다.
 *
 * 쓸 때마다 전역에서 읽지 않고 처음에 한 번 읽어 둔다. WebKit은 새로 고친 뒤에도 이전 화면의 코드를 잠깐 더 실행하는데,
 * 그때 globalThis는 이미 새 화면이다. 이전 화면의 코드가 새 화면의 이름으로 잠금을 잡으면 풀어 줄 사람이 없다.
 */
const manager = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks
export const getLocks = () => manager

/** 연결을 맡은 탭이 쥐는 잠금 */
export const LINK_LOCK = `${SCOPE}/agent-link`

/** 떠난 화면에서는 아무것도 새로 잡거나 읽어 고치지 않는다. */
class LeftError extends Error {}

let life = new AbortController()
/** 이 화면을 떠나면 중단된다. 그 뒤에 남은 코드가 실행되더라도 에이전트에게 답하거나 집을 고치면 안 된다. */
export const leaving = () => life.signal
/** 화면을 떠난다(pagehide). 쥔 잠금을 모두 놓고, 기다리던 것도 그만둔다. */
export const leavePage = () => life.abort(new LeftError('떠난 화면입니다'))
/** 저장소를 쓰지 않는 화면이 되살아났다. 저장된 집을 쓰는 화면은 되살리지 않고 다시 불러온다(desk.ts). */
export const returnToPage = () => { if (life.signal.aborted) life = new AbortController() }

/** 잠금을 잡고 실행한다. 화면을 떠나면 하던 일이 끝나기를 기다리지 않고 놓는다. */
async function lock<T>(name: string, mode: LockMode, work: () => T | Promise<T>): Promise<T> {
  const { signal } = life
  signal.throwIfAborted()
  if (!manager) return work()
  return await manager.request(name, { mode, signal }, () => new Promise<T>((resolve, reject) => {
    const leave = () => reject(signal.reason as Error)
    if (signal.aborted) return leave()
    signal.addEventListener('abort', leave, { once: true })
    void (async () => work())().then(resolve, reject).finally(() => signal.removeEventListener('abort', leave))
  })) as T
}

export interface HomeHold {
  /** 표시가 끝나면 끝난다. 실패하지 않는다. */
  ready: Promise<void>
  release(): void
}

/** 탭 하나가 열어 둔 집의 표시 */
export class Tab {
  private readonly id: string
  constructor(id = createId()) { this.id = id }

  private static prefix = (homeId: string) => `${SCOPE}/open/${encodeURIComponent(homeId)}/`

  hold(homeId: string): HomeHold {
    let release = () => {}
    const released = new Promise<void>((resolve) => { release = resolve })
    const ready = new Promise<void>((resolve) => {
      // 다시 읽어 올 때는 같은 집을 잠깐 두 번 쥐므로 함께 쥘 수 있어야 한다.
      lock(Tab.prefix(homeId) + this.id, 'shared', () => {
        resolve()
        return released
      }).catch(() => resolve())
    })
    return { ready, release }
  }

  /** 이 집을 열어 두었거나 여닫는 중인 탭 */
  async holders(homeId: string): Promise<{ mine: boolean; others: boolean }> {
    const { held = [], pending = [] } = await getLocks()!.query()
    const prefix = Tab.prefix(homeId)
    const ids = [...held, ...pending].flatMap(({ name }) => (name?.startsWith(prefix) ? [name.slice(prefix.length)] : []))
    return { mine: ids.includes(this.id), others: ids.some((id) => id !== this.id) }
  }
}

/** 에이전트의 차례를 잡고 실행한다. 저장된 집을 읽어 고치는 일은 사용자가 시킨 것도 이 안에서 한다. */
export const inTurn = <T>(work: () => Promise<T>): Promise<T> => lock(TURN, 'exclusive', work)

/** 진행 중인 에이전트의 변경이 저장될 때까지 기다린다. */
export async function turnsDone(): Promise<void> {
  await lock(TURN, 'shared', () => {}).catch(() => {})
  leaving().throwIfAborted()
}
