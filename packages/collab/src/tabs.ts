/**
 * 같은 브라우저의 탭 사이 조율. 탭(클라이언트)마다 자기 id를 잡고 있고, 탭이 닫히면 남은 탭 하나만 그 id의 대기 변경을 이어받는다.
 *
 * 브라우저 구현은 Web Locks를 쓴다. 탭이 닫히거나 멈추면 브라우저가 그 탭의 잠금을 풀어 주므로,
 * 그 id의 잠금을 기다리던 탭 중 정확히 하나가 잠금을 얻는다. 얻은 탭은 이어받은 묶음을 다 보낼 때까지 잠금을 쥐고 있어,
 * 그사이 다른 탭은 같은 id를 이어받지 못한다. 이어받은 탭도 닫히면 다음으로 기다리던 탭이 얻는다.
 * BroadcastChannel로는 새 탭이 생겼음을 알려 다른 탭이 그 잠금을 기다리게 한다(알림을 놓쳐도 다음 연결 때 저장소를 다시 훑는다).
 */
export interface TabCoordinator {
  /** 이 탭의 클라이언트 id를 잡는다. 탭이 닫히거나 release할 때까지 쥔다. 잡으면 끝난다. */
  claim(clientId: string): Promise<void>
  /**
   * 다른 탭의 id가 풀리면 이 탭이 그 id를 잡고 onOrphan을 부른다. 기다리는 탭이 여럿이어도 하나만 받는다.
   * 받은 뒤에는 release할 때까지 쥔다. 돌려준 함수는 기다리기를 그만둔다(이미 받았으면 놓는다).
   */
  watch(clientId: string, onOrphan: () => void): () => void
  /** 쥐고 있는 id를 놓는다. */
  release(clientId: string): void
  /** 이 방에 이 id의 탭이 생겼다고 다른 탭에 알린다. */
  announce(room: string, clientId: string): void
  onAnnounce(listener: (room: string, clientId: string) => void): () => void
  /** 탭을 닫는다. 쥔 것을 모두 놓고 기다리기를 그만둔다. */
  close(): void
}

/**
 * 시험용: 한 브라우저의 Web Locks와 BroadcastChannel을 흉내 낸다. hub.tab()마다 탭 하나다.
 * 잠금은 기다린 순서대로 주고, 주는 것은 마이크로태스크로 미룬다(브라우저처럼 같은 호출 안에서 부르지 않는다).
 */
export class MemoryTabHub {
  readonly #locks = new Map<string, { holder: object | null; queue: { tab: object; grant: () => void }[] }>()
  readonly #tabs = new Set<{ token: object; listeners: Set<(room: string, clientId: string) => void> }>()

  #lock(name: string) {
    let lock = this.#locks.get(name)
    if (!lock) this.#locks.set(name, (lock = { holder: null, queue: [] }))
    return lock
  }

  #pump(name: string) {
    const lock = this.#lock(name)
    if (lock.holder || lock.queue.length === 0) return
    const next = lock.queue.shift()!
    lock.holder = next.tab
    queueMicrotask(next.grant)
  }

  /** 지금 이 id를 쥔 탭이 있는지(시험에서 확인용) */
  isHeld(clientId: string) {
    return Boolean(this.#locks.get(clientId)?.holder)
  }

  tab(): TabCoordinator {
    const token = {}
    const entry = { token, listeners: new Set<(room: string, clientId: string) => void>() }
    this.#tabs.add(entry)
    const held = new Set<string>()
    const cancels = new Map<string, () => void>()
    let closed = false
    const hub = this

    const request = (name: string, granted: () => void) => {
      const lock = hub.#lock(name)
      const item = { tab: token, grant: () => { if (closed) { release(name); return } held.add(name); granted() } }
      lock.queue.push(item)
      hub.#pump(name)
      return () => {
        const i = lock.queue.indexOf(item)
        if (i >= 0) lock.queue.splice(i, 1)
      }
    }
    const release = (name: string) => {
      const lock = hub.#lock(name)
      if (lock.holder !== token) return
      held.delete(name)
      lock.holder = null
      hub.#pump(name)
    }

    return {
      claim: (clientId) => new Promise<void>((resolve) => { request(clientId, resolve) }),
      watch(clientId, onOrphan) {
        if (closed) return () => {}
        cancels.get(clientId)?.()
        const cancel = request(clientId, () => { cancels.delete(clientId); onOrphan() })
        const stop = () => { cancel(); if (cancels.get(clientId) === stop) cancels.delete(clientId) }
        cancels.set(clientId, stop)
        return stop
      },
      release,
      announce(room, clientId) {
        for (const other of hub.#tabs) {
          if (other.token === token) continue
          for (const listener of other.listeners) queueMicrotask(() => listener(room, clientId))
        }
      },
      onAnnounce(listener) {
        entry.listeners.add(listener)
        return () => { entry.listeners.delete(listener) }
      },
      close() {
        if (closed) return
        closed = true
        for (const cancel of [...cancels.values()]) cancel()
        cancels.clear()
        for (const name of [...held]) release(name)
        entry.listeners.clear()
        hub.#tabs.delete(entry)
      },
    }
  }
}
