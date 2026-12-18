import {
  applyChanges, findEntity, isUserOwned, parseScene, placeFurniture, pruneFurnitureVersions, readField,
  sameValue, validateScene, type Change, type Kind, type Scene, type WireChange,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { openCollabClient, type CollabClient, type CollabEvent } from '../client.ts'
import { MemoryPendingStore } from '../pending.ts'
import { PROTOCOL_VERSION, type ClientMessage, type Confirm, type ServerMessage } from '../protocol.ts'
import { MemoryTabHub, type TabCoordinator } from '../tabs.ts'
import type { Transport } from '../transport.ts'
import { touchedKeys } from '../undo.ts'
import { VERSIONS, randomEdit } from './edits.ts'
import { FakeRoom, type RoomLink } from './fake-room.ts'
import { VirtualClock, VirtualNet, type Endpoint } from './network.ts'
import { makeRng, seedIds, type Rng } from './rng.ts'

/**
 * 실시간 클라이언트의 무작위 시험(M3-8 기준 2~5). 가상 시간이라 시드 하나로 모든 일이 정해지고, 실패한 시드는 그대로 다시 돌릴 수 있다.
 *
 * 브라우저 여러 개(각자 저장소와 탭 조율)에 탭 여러 개가 같은 방을 편집한다. 그사이 끊김, 서버 재시작, 기록 지우기,
 * 새로고침, 탭 닫기, 서버 안 에이전트, 서버 정리, 세대 바꾸기(되돌리기)를 섞는다. 끝에서 확인하는 것:
 * - 모든 탭의 확정 장면·보이는 장면·번호가 서버와 같고, 대기 묶음과 저장소에 남은 묶음이 없다.
 * - 만든 묶음은 모두 확정, 거절(알림), 처리됨(알림), 보낼 수 없음(알림) 중 하나다. 조용히 사라진 것이 없다.
 * - 어떤 묶음도 두 번 확정되지 않았다. 같은 탭의 대기 묶음을 두 탭이 동시에 이어받지 않았다.
 * - 실행 취소·다시 실행이 바꾼 필드는 모두 그 탭이 마지막으로 넣은 값이었다(남이 고친 값을 바꾸지 않음).
 *   지운 요소(딸린 것 포함)도 모든 필드가 그 탭의 값이었다. 벽·경계선의 끝은 묶음째 되돌리거나 아예 되돌리지 않았다.
 * - AI 묶음이 사용자 값을 바꾸지 않았고, 서버 장면이 형식에 맞으며 참조 오류가 없다.
 *
 * 방은 makeRoom으로 바꿔 끼울 수 있다. 실제 방(M3-7)을 FuzzRoom 모양으로 감싸 같은 시험을 돌린다.
 */
export interface FuzzRoom {
  connect(send: (message: ServerMessage) => void, options?: { userId?: string }): RoomLink
  readonly scene: Scene
  readonly seq: number
  readonly epoch: number
  /** 저장한 것만 남기고 연결과 기다리던 묶음을 버린다. */
  restart(): void
  reset(scene: Scene, autoCommitBranch?: string): void
  trim(keep?: number): void
  runAgent(name: string, label: string, edits: Parameters<FakeRoom['runAgent']>[2]): boolean
  runServer(label: string, changes: Change[]): boolean
  /** 묶음 id마다 서버가 거절한 이유. 처리됨(settled)으로 끝난 묶음이 실제로는 세대 때문에 거절된 것인지 본다. */
  readonly rejectedBatches?: ReadonlyMap<string, string>
  /** 여러 사람의 일(M3-18 기준 2). 있으면 브라우저마다 다른 사람으로 붙고 커밋, 되돌리기, 회수를 섞는다. */
  readonly people?: FuzzPeople
}

/** 감시가 본 장면. 세대와 번호로 찾는다. 감시가 그 자리를 보지 못했으면 undefined */
export interface FuzzRecord {
  at(epoch: number, seq: number): Scene | undefined
  /** 그 세대를 연 reset의 장면. 감시가 reset을 직접 받았을 때만 있다(그러면 앞 세대의 확정을 빠짐없이 봤다). */
  first(epoch: number): Scene | undefined
  /** 그 세대에서 감시가 본 마지막 장면(다음 세대로 바꾸기 직전) */
  last(epoch: number): Scene | undefined
}

/**
 * 사람 단위의 서버 일(M3-18). 브라우저 하나가 한 사람이다. 브라우저 0은 소유자이며 감시도 소유자로 붙는다.
 * 일은 맡기고 바로 돌아오며, 결과는 끝에서 verify가 감시 기록과 맞춰 본다.
 */
export interface FuzzPeople {
  userOf(browser: number): string
  /** 그 사람이 지금 커밋을 요청한다. 권한이 없으면 거절(통계에만 남음) */
  commit(browser: number): void
  /** 그 사람이 남아 있는 커밋 중 하나로 되돌리기를 요청한다. */
  revert(browser: number, rng: Rng): void
  /** 소유자가 그 사람을 내보낸다(권한 회수). 열린 연결은 closed(FORBIDDEN)로 닫힌다. 내보냈으면 true */
  revoke(browser: number): boolean
  /** 소유자가 다시 들인다. 들였으면 true */
  restore(browser: number): boolean
  revoked(browser: number): boolean
  /** 끝에서 부른다. 맡긴 일이 모두 끝날 때까지 기다린다. */
  idle(): Promise<void>
  verify(record: FuzzRecord): string[]
  readonly stats: Record<string, number>
}

export interface ClientFuzzOptions {
  seed: number
  steps?: number
  /** 브라우저마다 탭 수 */
  browsers?: number[]
  logLimit?: number
  makeRoom?: (scene: Scene, options: { logLimit: number }) => FuzzRoom
}

export interface ClientFuzzResult {
  seed: number
  ok: boolean
  problems: string[]
  stats: Record<string, number>
}

interface Slot {
  name: string
  browser: number
  endpoint: Endpoint
  tabs: TabCoordinator | null
  client: CollabClient | null
}

export function fuzzStartScene(): Scene {
  let scene = homeScene
  const levelId = Object.keys(scene.levels)[0]!
  for (let i = 0; i < 6; i++) {
    scene = applyChanges(scene, placeFurniture(scene, VERSIONS[i % VERSIONS.length]!, {
      id: `p-start-${i}`, levelId, position: { x: 800 + i * 700, y: 1500, elevation: 0 }, rotation: 0,
    }))
  }
  return scene
}

/** 마이크로태스크와 메모리 저장소의 Promise 사슬을 모두 끝낸다(Node의 setImmediate는 그 뒤에 돈다). */
const immediate = (globalThis as { setImmediate?: (run: () => void) => unknown }).setImmediate
const settle = () => new Promise<void>((resolve) => { if (immediate) immediate(resolve); else setTimeout(resolve, 0) })

export async function runClientFuzz(options: ClientFuzzOptions): Promise<ClientFuzzResult> {
  const restoreIds = seedIds(makeRng(options.seed ^ 0x5eed))
  try {
    return await fuzz(options)
  } finally {
    restoreIds()
  }
}

async function fuzz({ seed, steps = 300, browsers = [2, 2, 1], logLimit = 30, makeRoom }: ClientFuzzOptions): Promise<ClientFuzzResult> {
  const rng = makeRng(seed)
  let idNo = 0
  const newId = () => `s${seed}-${++idNo}`
  const start = fuzzStartScene()
  const problems: string[] = []
  const stats: Record<string, number> = {}
  const count = (key: string, n = 1) => { stats[key] = (stats[key] ?? 0) + n }

  const room: FuzzRoom = makeRoom ? makeRoom(start, { logLimit }) : new FakeRoom(start, { logLimit })
  const clock = new VirtualClock()
  const net = new VirtualNet(clock, () => room, {
    delay: () => (rng.chance(0.05) ? rng.int(100, 400) : rng.int(1, 60)),
    serverNoticeDelay: () => rng.int(0, 300),
  })

  // ---- 감시: 방에 직접 붙어 모든 확정을 순서대로 본다 ----
  let monitor = start
  let monitorEpoch = room.epoch
  const people = room.people
  /** 세대·번호마다 감시가 본 장면(사람 일을 맞춰 볼 때만 남긴다) */
  const seen = new Map<string, Scene>()
  const firstOf = new Map<number, Scene>()
  const lastOf = new Map<number, Scene>()
  /** reset은 세대의 첫 장면이다. 감시가 reset을 직접 받았으면 그 앞 세대의 확정은 빠짐없이 봤다. */
  const remember = (epoch: number, seq: number, scene: Scene, reset = false) => {
    if (!people) return
    seen.set(`${epoch}:${seq}`, scene)
    if (reset) firstOf.set(epoch, scene)
    lastOf.set(epoch, scene)
  }
  remember(room.epoch, room.seq, start, true)
  const confirmedCount = new Map<string, number>()
  /** 필드마다 클라이언트가 마지막으로 넣은 값 */
  let written = new Map<string, Map<string, unknown>>()
  /** 보낸 묶음의 변경(실행 취소의 끝점 검사용) */
  const sent = new Map<string, WireChange[]>()
  const watch = (message: ServerMessage) => {
    if (message.type === 'reset') {
      monitor = message.scene
      monitorEpoch = message.epoch
      written = new Map()
      remember(message.epoch, message.seq, message.scene, true)
      return
    }
    if (message.type === 'welcome') {
      // 다시 붙은 감시가 놓친 것. 이을 수 없으면 장면을 통째로 받는다(그 사이의 확정은 볼 수 없다).
      if (message.snapshot) {
        monitor = message.snapshot.scene
        monitorEpoch = message.epoch
        written = new Map()
        remember(message.epoch, message.snapshot.seq, message.snapshot.scene)
      }
      for (const confirm of message.confirms) watch(confirm)
      return
    }
    if (message.type !== 'confirm') return
    confirmedCount.set(message.batchId, (confirmedCount.get(message.batchId) ?? 0) + 1)
    if (confirmedCount.get(message.batchId)! > 1) problems.push(`묶음 ${message.batchId}가 두 번 확정됨`)
    checkProvenance(monitor, message, problems)
    const after = applyChanges(monitor, message.changes)
    checkUndo(monitor, after, message, written, sent.get(message.batchId), problems)
    count(`${message.kind}:confirmed`)
    for (const note of message.notes) if (note.code !== 'SAME_VERSION') count(`${message.kind}:note:${note.code}`)
    monitor = after
    remember(monitorEpoch, message.seq, after)
  }
  let monitorLink: RoomLink
  const attachMonitor = () => {
    monitorLink = room.connect(watch, people ? { userId: people.userOf(0) } : undefined)
    monitorLink.receive({ type: 'hello', protocol: PROTOCOL_VERSION, clientId: 'monitor', lastSeq: room.seq, epoch: room.epoch })
  }
  attachMonitor()

  // ---- 브라우저와 탭 ----
  const stores = browsers.map(() => new MemoryPendingStore())
  const hubs = browsers.map(() => new MemoryTabHub())
  const slots: Slot[] = browsers.flatMap((tabs, b) =>
    Array.from({ length: tabs }, (_, t): Slot => ({
      name: `b${b}t${t}`, browser: b, endpoint: { online: true, ...(people && { userId: people.userOf(b) }) }, tabs: null, client: null,
    })))
  const created = new Set<string>()
  const accounted = new Set<string>()
  const settledIds = new Set<string>()
  const allClients: CollabClient[] = []
  let tabNo = 0

  const recordingTransport = (endpoint: Endpoint): Transport => {
    const inner = net.transport(endpoint)
    return (handlers) => {
      const conn = inner(handlers)
      return {
        send: (message: ClientMessage) => {
          if (message.type === 'submit' && !sent.has(message.batch.id)) sent.set(message.batch.id, message.batch.changes as WireChange[])
          conn.send(message)
        },
        close: () => conn.close(),
      }
    }
  }

  const listen = (client: CollabClient) => (event: CollabEvent) => {
    switch (event.type) {
      case 'rejected':
        accounted.add(event.batch.id)
        count(`${event.batch.kind}:rejected:${event.rejection.code}`)
        break
      case 'settled':
        for (const b of event.batches) { accounted.add(b.id); settledIds.add(b.id) }
        count('settled', event.batches.length)
        break
      case 'stranded':
        count(`stranded:${event.reason}`, event.batches.length)
        break
      case 'snapshot': count('snapshots'); break
      case 'adopted': count('adoptions'); break
      case 'conflict': count('conflictEvents'); break
      case 'confirmed': break
      default: break
    }
    void client
  }

  /**
   * 권한 없음(FORBIDDEN)을 받아도 되는 탭: 그 사람이 내보내진 동안 있었거나 그동안 연 탭이다. 다시 들이기 전에 시작한 연결은
   * 들인 뒤에 FORBIDDEN을 받을 수 있다. 그 밖의 탭이 FORBIDDEN을 받으면 권한 판정이 틀린 것이다(M3-18 리뷰).
   */
  const mayBeForbidden = new Set<CollabClient>()
  const wronglyForbidden = new Set<CollabClient>()
  const checkForbidden = (when: string) => {
    if (!people) return
    for (const s of slots) {
      const c = s.client
      if (!c || c.state.status !== 'forbidden' || mayBeForbidden.has(c) || wronglyForbidden.has(c)) continue
      wronglyForbidden.add(c)
      problems.push(`${when}: ${c.clientId}는 내보내지 않았는데 권한 없음으로 닫힘`)
    }
  }
  const open = async (slot: Slot) => {
    slot.tabs = hubs[slot.browser]!.tab()
    const client = await openCollabClient({
      room: 'room-1', clientId: `${slot.name}-${++tabNo}`,
      transport: recordingTransport(slot.endpoint), store: stores[slot.browser]!, tabs: slot.tabs,
      clock, random: rng.next,
      // 실제 방을 감싼 시험(makeRoom)은 가상 시간에 tick을 보내지 않는다. 연결 생존 판단은 client.test.ts에서 본다.
      timing: { liveTimeoutMs: 0 },
    })
    client.on(listen(client))
    if (people?.revoked(slot.browser)) mayBeForbidden.add(client)
    slot.client = client
    allClients.push(client)
  }
  const close = async (slot: Slot) => {
    const client = slot.client!
    slot.client = null
    await client.whenSaved()
    await client.close()
    slot.tabs!.close()
    slot.tabs = null
  }
  /** 보낼 수 없게 된 묶음은 사용자가 파일로 저장하고 지운다고 본다. */
  const resolveStranded = async (client: CollabClient) => {
    const exported = client.exportStranded()
    if (exported.batches.length === 0) return
    for (const b of exported.batches) accounted.add(b.batch.id)
    count('exported', exported.batches.length)
    await client.discardStranded()
  }

  for (const slot of slots) await open(slot)
  await clock.advance(100)
  await settle()

  for (let step = 0; step < steps; step++) {
    await clock.advance(rng.int(1, 15))
    await settle()
    const slot = rng.pick(slots)!
    const client = slot.client
    const roll = rng.int(0, 999)
    if (!client) {
      if (roll < 400) await open(slot)
    } else if (roll < 550) {
      const view = client.view()
      const edit = view && randomEdit(view, rng, newId)
      if (edit) {
        const result = client.submit({ label: edit.label, changes: edit.changes, actor: edit.ai ? { type: 'agent', name: 'browser-ai' } : { type: 'user' } })
        if (result.ok) { created.add(result.batchId); count('edits') }
      }
    } else if (roll < 650) {
      const result = client.undo()
      if (result.ok) { created.add(result.batchId); count(result.cancelled ? 'undoCancelled' : 'undo') } else count(`undo:${result.reason}`)
    } else if (roll < 690) {
      const result = client.redo()
      if (result.ok) { created.add(result.batchId); count('redo') }
    } else if (roll < 730) {
      const target = rng.chance(0.5) ? 'rooms' : 'placements'
      const id = rng.pick(Object.keys(room.scene[target]))
      if (id && room.runAgent('agent', '이름 제안', [(e) => e.update(target, id, { name: rng.pick(['AI 거실', 'AI 침실', 'AI 소파'])! })])) count('agent')
    } else if (roll < 745) {
      if (room.runServer('정리', pruneFurnitureVersions(room.scene))) count('prunes')
    } else if (roll < 820) {
      if (slot.endpoint.online) {
        slot.endpoint.online = false
        net.cut(slot.endpoint)
        count('offline')
      } else {
        slot.endpoint.online = true
        client.reconnectNow()
      }
    } else if (roll < 830) {
      room.restart()
      net.dropAll()
      attachMonitor()
      count('restarts')
    } else if (roll < 860) {
      await close(slot)
      await open(slot)
      count('reloads')
    } else if (roll < 875) {
      // 같은 브라우저의 다른 탭이 열려 있을 때만 닫아 둔다. 그 탭이 대기 묶음을 이어받아야 한다.
      if (slots.some((s) => s !== slot && s.browser === slot.browser && s.client)) { await close(slot); count('closes') }
    } else if (roll < 878) {
      room.reset(start, `auto-${step}`)
      count('resets')
    } else if (roll < 890) {
      room.trim(rng.int(0, 5))
    } else if (!slot.endpoint.online && roll < 950) {
      slot.endpoint.online = true
      client.reconnectNow()
    } else if (people && roll >= 950) {
      // 사람 단위의 일(M3-18). 사람 일이 없는 시험은 여기서 난수를 더 쓰지 않아 예전 시드가 그대로다.
      const kind = rng.int(0, 99)
      if (kind < 45) people.commit(slot.browser)
      else if (kind < 65) people.revert(slot.browser, rng)
      else if (kind < 82) {
        // 소유자(브라우저 0)는 내보내지 않는다.
        const target = rng.int(1, Math.max(1, browsers.length - 1))
        if (target < browsers.length && people.revoke(target)) {
          count('revokes')
          for (const s of slots) if (s.browser === target && s.client) mayBeForbidden.add(s.client)
        }
      } else {
        const target = rng.pick(browsers.map((_, b) => b).filter((b) => people.revoked(b)))
        if (target !== undefined && people.restore(target)) {
          count('restores')
          // 다시 들어온 사람은 집을 다시 연다.
          for (const s of slots) {
            if (s.browser !== target || !s.client || s.client.state.status !== 'forbidden' || !mayBeForbidden.has(s.client)) continue
            await resolveStranded(s.client)
            await close(s)
            await open(s)
          }
        }
      }
    }
    checkForbidden(`단계 ${step}`)
    for (const s of slots) if (s.client && s.client.state.stranded > 0 && rng.chance(0.3)) await resolveStranded(s.client)
    // 같은 탭의 대기 묶음을 두 탭이 함께 이어받지 않는다.
    const adopters = new Map<string, string>()
    for (const s of slots) {
      for (const id of s.client?.state.adopted ?? []) {
        if (adopters.has(id)) problems.push(`단계 ${step}: ${id}를 ${adopters.get(id)}와 ${s.name}가 함께 이어받음`)
        adopters.set(id, s.name)
      }
    }
  }

  // ---- 끝: 모두 연결하고 조용해질 때까지 ----
  /** 내보낸 사람의 탭. 끝까지 들어오지 못하고, 보내지 못한 묶음은 파일로 꺼낸 뒤 지운다. */
  const out = (slot: Slot) => people?.revoked(slot.browser) === true
  /**
   * 내보냈다가 다시 들인 사람의 탭이 닫힘(FORBIDDEN)을 받았으면 사람이 집을 다시 연다(클라이언트는 FORBIDDEN 뒤 스스로 다시 붙지 않는다).
   * 다시 들이기 전에 서버가 이미 권한 없음으로 판정한 연결은 그 알림이 들인 뒤에 닿을 수 있으므로, 조용해질 때까지 기다리는 동안 매번 본다.
   * 내보내진 적 없는 탭은 다시 열지 않고 문제로 남긴다(checkForbidden).
   */
  const reopenForbidden = async () => {
    checkForbidden('끝')
    for (const slot of slots) {
      if (out(slot) || slot.client?.state.status !== 'forbidden' || !mayBeForbidden.has(slot.client)) continue
      await resolveStranded(slot.client)
      await close(slot)
      await open(slot)
      count('reopenedAfterRestore')
    }
  }
  await reopenForbidden()
  for (const slot of slots) {
    slot.endpoint.online = true
    if (!slot.client) await open(slot)
    else slot.client.reconnectNow()
  }
  const quiet = () => slots.every((s) => {
    const st = s.client!.state
    if (out(s)) return st.status === 'forbidden' && st.pending === 0 && st.stranded === 0 && st.adopted.length === 0
    return st.status === 'online' && st.pending === 0 && st.stranded === 0 && st.adopted.length === 0 && st.seq === room.seq
  })
  // 조용해진 뒤에도 버린 묶음의 번호 처리 같은 남은 응답이 오도록 한 번 더 기다린다.
  for (let round = 0, calm = 0; round < 400 && calm < 4; round++) {
    await reopenForbidden()
    for (const s of slots) await resolveStranded(s.client!)
    await clock.advance(500)
    await settle()
    calm = quiet() ? calm + 1 : 0
  }
  for (const s of slots) await s.client!.whenSaved()
  await settle()
  if (people) {
    await people.idle()
    // 끝에 맡긴 일(커밋, 되돌리기)이 낸 확정과 reset까지 받는다.
    for (let round = 0, calm = 0; round < 400 && calm < 4; round++) {
      await reopenForbidden()
      for (const s of slots) await resolveStranded(s.client!)
      await clock.advance(500)
      await settle()
      calm = quiet() ? calm + 1 : 0
    }
    for (const s of slots) await s.client!.whenSaved()
    await settle()
  }

  // 처리됨은 같은 세대에서 확정된 묶음이어야 한다. 세대 때문에 거절된 묶음이 처리됨으로 끝나면 조용히 사라진 것이다.
  for (const id of settledIds) {
    if (room.rejectedBatches?.get(id) === 'EPOCH') problems.push(`묶음 ${id}가 세대 때문에 거절됐는데 처리됨으로 끝남`)
  }
  for (const id of confirmedCount.keys()) accounted.add(id)
  const lost = [...created].filter((id) => !accounted.has(id))
  if (lost.length > 0) problems.push(`알림 없이 사라진 묶음 ${lost.slice(0, 10).join(', ')}`)
  for (const slot of slots) {
    const c = slot.client!
    const st = c.state
    if (out(slot)) {
      // 내보낸 사람은 들어오지 못하고 아무것도 남기지 않는다. 장면 비교는 남은 사람만 한다.
      if (st.status !== 'forbidden') problems.push(`${c.clientId}: 내보냈는데 연결 상태 ${st.status}`)
      if (st.pending > 0 || st.stranded > 0) problems.push(`${c.clientId}: 내보낸 뒤 대기 ${st.pending}개, 보낼 수 없음 ${st.stranded}개가 남음`)
      continue
    }
    if (st.status !== 'online') problems.push(`${c.clientId}: 연결 상태 ${st.status}`)
    if (st.pending > 0) problems.push(`${c.clientId}: 대기 묶음 ${st.pending}개가 남음`)
    if (st.adopted.length > 0) problems.push(`${c.clientId}: 이어받은 것이 남음 ${st.adopted.join(', ')}`)
    if (st.seq !== room.seq) problems.push(`${c.clientId}: 번호 ${st.seq} != 서버 ${room.seq}`)
    if (!sameValue(c.confirmed(), room.scene)) problems.push(`${c.clientId}: 확정 장면이 서버와 다름 (${diffKeys(c.confirmed()!, room.scene).join(', ')})`)
    if (!sameValue(c.view(), room.scene)) problems.push(`${c.clientId}: 보이는 장면이 서버와 다름`)
  }
  for (const [b, store] of stores.entries()) {
    for (const id of await store.clients('room-1')) {
      const record = await store.read('room-1', id)
      // 내보낸 사람의 탭은 다시 연결하지 못해 지운 묶음의 번호를 서버에 알릴 수 없다. 내용 없는 번호 자리만 남는 것은 괜찮다.
      if (people?.revoked(b) && record.batches.every((x) => x.discarded && x.batch.changes.length === 0)) continue
      if (record.batches.length > 0) {
        const live = slots.some((s) => s.client?.clientId === id)
        problems.push(`브라우저 ${b}의 저장소에 ${id}의 묶음 ${record.batches.length}개가 남음(${live ? '열린 탭' : '닫힌 탭'}, ${record.batches.map((x) => `${x.opNo}${x.stranded ? 's' : ''}${x.discarded ? 'd' : ''}`).join(' ')})`)
      }
    }
  }
  if (!sameValue(monitor, room.scene)) problems.push('감시 장면이 서버와 다름')
  try { parseScene(JSON.parse(JSON.stringify(room.scene))) } catch (error) { problems.push(`서버 장면이 형식에 맞지 않음: ${String(error)}`) }
  for (const issue of validateScene(room.scene)) {
    if (['MISSING_REFERENCE', 'ZERO_LENGTH', 'FURNITURE_VERSION_MISSING', 'FURNITURE_SIZE_MISMATCH'].includes(issue.code)) {
      problems.push(`서버 장면에 ${issue.code}: ${issue.targets.map((t) => t.id).join(', ')}`)
    }
  }
  for (const c of allClients) if (c.state.status !== 'closed' && !slots.some((s) => s.client === c)) problems.push(`${c.clientId}: 닫히지 않음`)
  if (people) {
    problems.push(...people.verify({
      at: (epoch, seq) => seen.get(`${epoch}:${seq}`), first: (epoch) => firstOf.get(epoch), last: (epoch) => lastOf.get(epoch),
    }))
    for (const [k, v] of Object.entries(people.stats)) count(k, v)
    count('stayed', slots.filter((s) => !out(s)).length)
  }
  stats.seq = room.seq
  stats.created = created.size
  for (const s of slots) await s.client!.close()
  return { seed, ok: problems.length === 0, problems, stats }
}

/** AI(에이전트) 묶음이 사용자 값을 바꾸지 않았는지, 사용자가 정한 이름에 AI 출처가 남지 않았는지 */
function checkProvenance(before: Scene, confirm: Confirm, problems: string[]) {
  const after = applyChanges(before, confirm.changes)
  const agent = confirm.actor.type === 'agent'
  for (const change of confirm.changes) {
    if (change.type !== 'patch') continue
    const old = findEntity(before, change.kind, change.id)
    const now = findEntity(after, change.kind, change.id)
    if (!old || !now) continue
    for (const field of [...Object.keys(change.set), ...change.unset]) {
      if (field.startsWith('provenance.')) continue
      const changed = !sameValue(readField(old, field), readField(now, field))
      if ((agent || change.origin) && changed && isUserOwned(old, field)) {
        problems.push(`seq ${confirm.seq}: AI가 사용자 값 ${change.kind}.${change.id}.${field}를 덮어씀`)
      }
      if (!change.origin && confirm.actor.type === 'user' && confirm.kind === 'edit' && Object.hasOwn(change.set, field)
        && (change.kind === 'rooms' || change.kind === 'placements') && field === 'name' && !isUserOwned(now, field)) {
        problems.push(`seq ${confirm.seq}: 사용자가 정한 ${change.kind}.${change.id}.${field}에 AI 출처가 남음`)
      }
    }
  }
}

const LINES: readonly Kind[] = ['walls', 'dividers']

/**
 * 실행 취소·다시 실행이 남의 값을 바꾸지 않았는지(계획 2.3).
 * 바꾼 필드는 그 클라이언트가 마지막으로 넣은 값이었어야 하고, 지운 요소는 모든 필드가 그랬어야 한다.
 * 보낸 되돌리기가 벽·경계선의 끝을 되돌리려 했다면 적용된 결과는 끝을 모두 되돌렸어야 한다(일부만 되돌리지 않는다).
 */
function checkUndo(
  before: Scene, after: Scene, confirm: Confirm, written: Map<string, Map<string, unknown>>,
  submitted: WireChange[] | undefined, problems: string[],
) {
  const reverting = confirm.kind === 'undo' || confirm.kind === 'redo'
  for (const { kind, id } of touchedKeys(confirm.changes)) {
    const [b, a] = [findEntity(before, kind, id), findEntity(after, kind, id)]
    const fields = new Set([b, a].flatMap((e) => (e ? [...Object.keys(e), ...Object.keys(e.provenance ?? {}).map((f) => `provenance.${f}`)] : [])))
    fields.delete('provenance')
    for (const field of fields) {
      const [old, now] = [b && readField(b, field), a && readField(a, field)]
      const key = `${kind} ${id} ${field}`
      if (reverting && b && kind !== 'furnitureVersions') {
        const mine = written.get(key)?.get(confirm.clientId)
        if ((!a || !sameValue(old, now)) && !sameValue(old, mine)) {
          problems.push(`seq ${confirm.seq}: ${confirm.clientId}의 ${confirm.kind}가 남의 값 ${key}를 바꿈`)
        }
      }
      if (!sameValue(old, now) || !b) {
        let byClient = written.get(key)
        if (!byClient) written.set(key, (byClient = new Map()))
        byClient.set(confirm.clientId, now)
      }
    }
  }
  if (!reverting || !submitted) return
  for (const change of submitted) {
    if (change.type !== 'patch' || !LINES.includes(change.kind)) continue
    const line = findEntity(after, change.kind, change.id) as { start?: unknown; end?: unknown } | undefined
    if (!line) continue
    for (const end of ['start', 'end'] as const) {
      if (Object.hasOwn(change.set, end) && !sameValue(line[end], change.set[end])) {
        problems.push(`seq ${confirm.seq}: ${confirm.kind}가 ${change.kind}.${change.id}의 끝을 일부만 되돌림`)
      }
    }
  }
}

function diffKeys(a: Scene, b: Scene) {
  const out: string[] = []
  for (const kind of Object.keys(a) as (Kind | 'schemaVersion')[]) {
    if (kind === 'schemaVersion') continue
    const [x, y] = [a[kind], b[kind]] as [Record<string, unknown>, Record<string, unknown>]
    for (const id of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameValue(x[id], y[id])) out.push(`${kind}.${id}`)
  }
  return out.slice(0, 8)
}
