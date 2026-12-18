import { PROTOCOL_VERSION, type BatchKind, type ServerMessage, type Submit, type Welcome } from '@home-renderer/collab'
import type { PatchChange, Scene, WireChange } from '@home-renderer/scene-core'
import { WebSocket } from 'ws'
import type { RoomLimits } from '../../src/rooms/limits.ts'
import type { DiskGate } from '../../src/ops/disk.ts'
import { RoomManager, type FirstScene } from '../../src/rooms/manager.ts'
import { Browser, fixture, startServer, type Harness } from '../helpers.ts'

export const LEVEL = 'level-1'

/** 층 하나와 벽 하나 */
export function smallScene(): Scene {
  return {
    schemaVersion: 2,
    levels: { [LEVEL]: { id: LEVEL, name: '1층', elevation: 0, ceilingHeight: 2300 } },
    walls: { w1: { id: 'w1', levelId: LEVEL, start: { x: 0, y: 0 }, end: { x: 3000, y: 0 }, thickness: 100 } },
    openings: {}, dividers: {}, rooms: {}, fixtures: {}, placements: {}, photos: {}, furnitureVersions: {},
  }
}

export const putWall = (id: string, x = 0): WireChange => ({
  type: 'put', kind: 'walls', entity: { id, levelId: LEVEL, start: { x, y: 1000 }, end: { x: x + 1000, y: 1000 }, thickness: 100 },
})
export const thickness = (id: string, value: number): PatchChange => ({ type: 'patch', kind: 'walls', id, set: { thickness: value }, unset: [] })

export interface RoomHarness {
  h: Harness
  manager: RoomManager
  f: Awaited<ReturnType<typeof fixture>>
  path(branchId?: string, spaceId?: string): string
  close(): Promise<void>
}

/** 실시간 방을 붙인 시험 서버. 공간의 main 작업본은 firstScene(기본 smallScene)으로 만든다. */
export async function startRooms(options: { limits?: Partial<RoomLimits>; firstScene?: FirstScene; disk?: DiskGate } = {}): Promise<RoomHarness> {
  let manager: RoomManager | undefined
  const h = await startServer({
    ...(options.disk && { disk: options.disk }),
    live: (socket, ctx) => manager!.handler(socket, ctx),
    ...(options.limits?.maxMessageBytes !== undefined && { extra: { liveMaxPayload: options.limits.maxMessageBytes } }),
  })
  manager = new RoomManager({
    db: h.store.db,
    now: () => h.clock.now,
    firstScene: options.firstScene ?? ((_s, branchId) => (branchId === 'main' ? smallScene() : null)),
    names: async (userId) => (await h.store.displayNames([userId])).get(userId) ?? null,
    ...(options.limits && { limits: options.limits }),
  })
  const f = await fixture(h)
  const m = manager
  return {
    h, manager: m, f,
    path: (branchId = 'main', spaceId = f.spaceId) => `/api/spaces/${spaceId}/branches/${branchId}/live`,
    async close() {
      await m.close()
      await h.close()
    },
  }
}

let clientNo = 0

/** 실제 WebSocket으로 붙는 탭 하나. 받은 메시지를 모두 모은다. */
export class LiveClient {
  readonly socket: WebSocket
  readonly clientId: string
  readonly messages: ServerMessage[] = []
  closeCode: number | null = null
  opNo = 0
  epoch = 1
  seq = 0
  readonly #waiters = new Set<() => void>()

  constructor(socket: WebSocket, clientId = `tab-${++clientNo}`) {
    this.socket = socket
    this.clientId = clientId
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as ServerMessage
      this.messages.push(message)
      if (message.type === 'confirm') this.seq = Math.max(this.seq, message.seq)
      if (message.type === 'welcome') { this.seq = message.seq; this.epoch = message.epoch }
      for (const w of this.#waiters) w()
    })
    socket.on('close', (code) => {
      this.closeCode = code
      for (const w of this.#waiters) w()
    })
  }

  /** 연결한다. 열리자마자 온 메시지도 놓치지 않게 소켓을 만들 때 바로 받기 시작한다. */
  static open(browser: Browser, path: string, clientId?: string): Promise<LiveClient> {
    const headers: Record<string, string> = { cookie: browser.cookieHeader }
    if (browser.origin !== null) headers.origin = browser.origin
    const socket = new WebSocket(`${browser.h.base.replace('http', 'ws')}${path}`, { headers })
    const client = new LiveClient(socket, clientId)
    return new Promise((resolve, reject) => {
      socket.once('open', () => resolve(client))
      socket.once('unexpected-response', (_req, res) => {
        reject(new Error(`연결 실패 ${res.statusCode}`))
        res.resume()
        socket.terminate()
      })
      socket.once('error', reject)
    })
  }

  send(message: unknown) {
    this.socket.send(typeof message === 'string' ? message : JSON.stringify(message))
  }

  async hello(lastSeq = 0, epoch = 0): Promise<Welcome> {
    const from = this.messages.length
    this.send({ type: 'hello', protocol: PROTOCOL_VERSION, clientId: this.clientId, lastSeq, epoch })
    return await this.waitFor((m): m is Welcome => m.type === 'welcome', from)
  }

  submitMessage(changes: WireChange[], options: { opNo?: number; kind?: BatchKind; epoch?: number; baseSeq?: number; batchId?: string } = {}): Submit {
    const opNo = options.opNo ?? ++this.opNo
    return {
      type: 'submit', clientId: this.clientId, opNo, baseSeq: options.baseSeq ?? this.seq, epoch: options.epoch ?? this.epoch,
      batch: { id: options.batchId ?? `${this.clientId}-b${opNo}`, label: '편집', actor: { type: 'user' }, kind: options.kind ?? 'edit', changes },
    }
  }

  submit(changes: WireChange[], options: Parameters<LiveClient['submitMessage']>[1] = {}): Submit {
    const message = this.submitMessage(changes, options)
    this.send(message)
    return message
  }

  /** 확정이나 거절을 기다린다. */
  async result(opNo: number, clientId = this.clientId, timeoutMs = 3000) {
    return await this.waitFor(
      (m): m is Extract<ServerMessage, { type: 'confirm' | 'reject' }> =>
        (m.type === 'confirm' || m.type === 'reject') && m.clientId === clientId && m.opNo === opNo,
      0, timeoutMs,
    )
  }

  waitFor<T extends ServerMessage>(match: (m: ServerMessage) => m is T, from = 0, timeoutMs = 3000): Promise<T> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const found = this.messages.slice(from).find(match)
        if (found) { done(); resolve(found); return true }
        if (this.closeCode !== null) { done(); reject(new Error(`연결이 닫혔다(${this.closeCode})`)); return true }
        return false
      }
      const timer = setTimeout(() => { done(); reject(new Error('기다린 메시지가 오지 않았다')) }, timeoutMs)
      const done = () => { clearTimeout(timer); this.#waiters.delete(check) }
      if (!check()) this.#waiters.add(check)
    })
  }

  closed(timeoutMs = 3000): Promise<number> {
    return new Promise((resolve, reject) => {
      if (this.closeCode !== null) return resolve(this.closeCode)
      const timer = setTimeout(() => reject(new Error('닫히지 않았다')), timeoutMs)
      this.socket.once('close', (code) => { clearTimeout(timer); resolve(code) })
    })
  }

  confirms() {
    return this.messages.filter((m) => m.type === 'confirm')
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
