import type { TabCoordinator } from './tabs.ts'

const LOCK_PREFIX = 'home-renderer-collab:'
const CHANNEL = 'home-renderer-collab'

interface LockManagerLike {
  request(name: string, options: { signal?: AbortSignal; ifAvailable?: boolean }, callback: (lock: unknown) => Promise<void>): Promise<void>
}

/**
 * 브라우저 구현. Web Locks가 없으면(아주 오래된 브라우저) 다른 탭의 대기 변경을 이어받지 않는다.
 * 그때도 자기 기록은 저장되어 이 방을 다시 열면 그 탭이 이어받는다(잠금이 없으면 누구도 쥐지 않은 것으로 본다).
 */
export function createBrowserTabCoordinator(): TabCoordinator {
  const locks = (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks
  const held = new Map<string, () => void>()
  const waiting = new Map<string, AbortController>()
  const listeners = new Set<(room: string, clientId: string) => void>()
  let channel: BroadcastChannel | undefined
  let closed = false

  const hold = (clientId: string, acquired: () => void) => () =>
    new Promise<void>((resolve) => {
      if (closed) { resolve(); return }
      held.set(clientId, resolve)
      acquired()
    })

  const openChannel = () => {
    if (channel || closed || typeof BroadcastChannel === 'undefined') return channel
    channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as { room?: unknown; clientId?: unknown } | null
      if (typeof data?.room === 'string' && typeof data.clientId === 'string') {
        for (const listener of listeners) listener(data.room, data.clientId)
      }
    }
    return channel
  }

  return {
    claim(clientId) {
      if (!locks) return Promise.resolve()
      return new Promise<void>((resolve, reject) => {
        locks.request(LOCK_PREFIX + clientId, {}, hold(clientId, resolve)).catch(reject)
      })
    },
    watch(clientId, onOrphan) {
      if (!locks || closed) return () => {}
      waiting.get(clientId)?.abort()
      const controller = new AbortController()
      waiting.set(clientId, controller)
      locks.request(LOCK_PREFIX + clientId, { signal: controller.signal }, hold(clientId, () => {
        waiting.delete(clientId)
        onOrphan()
      })).catch(() => { /* 그만두었다(AbortError) */ })
      return () => {
        if (waiting.get(clientId) === controller) {
          controller.abort()
          waiting.delete(clientId)
        }
      }
    },
    release(clientId) {
      held.get(clientId)?.()
      held.delete(clientId)
    },
    announce(room, clientId) {
      openChannel()?.postMessage({ room, clientId })
    },
    onAnnounce(listener) {
      openChannel()
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() {
      closed = true
      for (const controller of waiting.values()) controller.abort()
      waiting.clear()
      for (const release of held.values()) release()
      held.clear()
      listeners.clear()
      channel?.close()
      channel = undefined
    },
  }
}
