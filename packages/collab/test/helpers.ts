import type { Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { MemoryPendingStore, MemoryTabHub, openCollabClient, type CollabClient, type CollabClientOptions, type CollabEvent } from '../src/index.ts'
import { FakeRoom, VirtualClock, VirtualNet, type Endpoint, type FakeRoomOptions, type VirtualNetOptions } from '../src/testing/index.ts'

export const ROOM = 'space-1/main'

/** 시험 한 판: 가상 시간, 방, 네트워크. 브라우저(저장소와 탭 조율)는 browser()로 만든다. */
export function world(options: { scene?: Scene; room?: FakeRoomOptions; net?: VirtualNetOptions } = {}) {
  const clock = new VirtualClock()
  const room = new FakeRoom(options.scene ?? homeScene, { clock, ...options.room })
  const net = new VirtualNet(clock, () => room, options.net)
  let tabNo = 0

  /** 브라우저 하나. 탭들은 저장소와 탭 조율을 나눠 쓴다. */
  const browser = () => {
    const store = new MemoryPendingStore()
    const hub = new MemoryTabHub()
    const tabs: Tab[] = []
    const open = async (extra: Partial<CollabClientOptions> & { endpoint?: Endpoint } = {}) => {
      const endpoint = extra.endpoint ?? { online: true }
      const coordinator = hub.tab()
      const events: CollabEvent[] = []
      const client = await openCollabClient({
        room: ROOM, clientId: `tab${++tabNo}`, transport: net.transport(endpoint), store, tabs: coordinator, clock,
        random: () => 0.5, ...extra,
      })
      client.on((e) => { if (e.type !== 'change') events.push(e) })
      const tab: Tab = {
        client, endpoint, events,
        of: <T extends CollabEvent['type']>(type: T) => events.filter((e): e is Extract<CollabEvent, { type: T }> => e.type === type),
        offline: () => { endpoint.online = false; net.cut(endpoint) },
        online: () => { endpoint.online = true; client.reconnectNow() },
        /** 탭을 닫는다(새로고침의 앞부분). 저장이 끝난 뒤 잠금을 놓는다. */
        close: async () => { await client.close(); coordinator.close() },
      }
      tabs.push(tab)
      return tab
    }
    return { store, hub, tabs, open }
  }

  return {
    clock, room, net, browser,
    /** 시간을 보내고 Promise 사슬을 비운다. */
    run: async (ms = 1000) => {
      await clock.advance(ms)
      await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    },
  }
}

export interface Tab {
  client: CollabClient
  endpoint: Endpoint
  events: CollabEvent[]
  of<T extends CollabEvent['type']>(type: T): Extract<CollabEvent, { type: T }>[]
  offline(): void
  online(): void
  close(): Promise<void>
}
