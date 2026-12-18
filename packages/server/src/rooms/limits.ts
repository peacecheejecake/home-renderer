import { COLLAB_LIMITS, PRESENCE_LIMITS } from '@home-renderer/collab'

/**
 * 실시간 방의 한도(M3-7 기준 5, 6, 7). 시험에서 줄여 쓸 수 있게 방마다 옵션으로 받는다.
 *
 * 무거운 계산의 분리(기준 7): 방의 계산은 checkBatch뿐이고 영역을 계산하지 않는다. 작업자 스레드 없이 주 스레드에서 돌리되,
 * 묶음 하나의 계산 시간을 한도로 묶는다.
 * - checkBatch에서 장면 크기에 비례하는 일은 지우기(층, 벽, 방, 가구 사본)뿐이다. 그 계산량을 maxScanCost로 묶는다.
 * - 나머지는 묶음의 변경 수(MAX_BATCH_CHANGES 5,000), 메시지 크기, 저장 장면 한도(선 600개, 요소 2,000개)로 묶인다.
 * - 개발용 Mac에서 한도 안 최악의 묶음이 하나에 60ms 안쪽이다(bench/check-worst.ts). 다른 방이 기다리는 시간은 많아야 그 하나다.
 * - 방의 일 사이마다 이벤트 루프에 양보하고(room.ts), 방마다 계산 시간 예산(cpuShare, cpuBurstMs)을 두어
 *   무거운 묶음을 계속 보내는 방은 그 방의 차례만 늦춘다.
 * 영역을 계산하는 서버 안 에이전트(runEdits, M3-16)는 수 초가 걸릴 수 있어 이 한도로 막을 수 없다.
 * 그 계산은 작업자 스레드에서 시간 한도를 두고 돌리고, 방에는 결과 변경만 serverSubmit으로 넘긴다.
 */
export interface RoomLimits {
  /** WebSocket 메시지 하나의 최대 크기(byte). createServerApp의 liveMaxPayload와 같은 값이다. 넘으면 ws가 1009로 닫는다. */
  maxMessageBytes: number
  /** 연결마다 초당 메시지 수와 한꺼번에 허용하는 수. 넘으면 closed(RATE)로 닫는다. */
  messagesPerSecond: number
  messageBurst: number
  /** 연결마다 초당 받는 byte와 한꺼번에 허용하는 byte */
  bytesPerSecond: number
  byteBurst: number
  /** 연결마다 hello 수. 장면 전체를 다시 보내게 하는 hello를 되풀이해 서버를 바쁘게 하는 것을 막는다. */
  hellosPerSecond: number
  helloBurst: number
  /** 연결마다 처리를 기다리는(차례를 기다리거나 앞 번호를 기다리는) 묶음 수. 넘으면 closed(RATE) */
  maxQueuedPerConnection: number
  /** 보내지 못하고 쌓인 byte가 이보다 많으면 느린 연결로 보고 끊는다. 다시 연결하면 빠진 것을 welcome으로 받는다. */
  maxBufferedBytes: number
  /**
   * 묶음 하나에서 지우기 때문에 checkBatch가 훑는 요소 수의 상한(room.ts의 scanCost). 넘으면 TOO_MANY로 거절한다.
   * 벽 하나를 지우면 문·창 수만큼 센다. 예시 집(벽 17개)은 수백이고, 벽 200개·문·창 300개인 큰 집을 통째로 지워도 6만이다.
   * 요소 한도(2,000개)를 채운 집(벽 600개, 문·창 1,400개)에서 벽을 400개 넘게 한 번에 지우려면 나눠 보내야 한다.
   * 이 한도 안에서 가장 무거운 묶음이 개발용 Mac에서 60ms 안쪽이다(bench/check-worst.ts). 요소 하나를 훑는 데 100ns 가까이 든다.
   */
  maxScanCost: number
  /** 방 하나가 오래 쓸 수 있는 계산 시간의 비율과 한꺼번에 쓸 수 있는 시간(ms) */
  cpuShare: number
  cpuBurstMs: number
  /** 변경 기록을 최근 몇 개까지 남길지. 그보다 오래 끊긴 탭에는 장면 전체를 준다. */
  logKeep: number
  /** 브랜치 하나의 변경 기록 크기(글자 수) 상한. 큰 묶음이 많으면 개수보다 먼저 이 상한으로 지운다. */
  logMaxBytes: number
  /** 확정 몇 번마다(또는 logMaxBytes의 1/4만큼 쌓일 때마다) 오래된 기록을 지울지 */
  trimEvery: number
  /** welcome으로 이어서 줄 확정의 최대 수와 크기(글자 수). 넘으면 기록을 읽지 않고 장면 전체를 준다. */
  replayMax: number
  replayMaxBytes: number
  /** 겹침 알림(findConflicts)에 쓰려고 메모리에 두는 최근 확정 수 */
  conflictWindow: number
  /** 그 최근 확정이 건드린 요소 수의 합. 큰 묶음이 많아도 메모리가 이 안에 머문다. */
  conflictKeys: number
  /** 방에 이만큼 보낸 것이 없으면 지금 번호(tick)를 보낸다(ms). COLLAB_LIMITS.tickMs */
  tickMs: number
  /**
   * WebSocket ping 간격(ms). 한 간격 안에 pong이 없으면 끊는다. 응답 없이 사라진 연결(반쯤 열린 TCP)을 정리한다.
   * 그 탭의 접속 상태도 이때 사라지므로, 비정상으로 끊긴 사람은 길어야 이 값의 두 배 안에 사라진다(M3-9 기준 3).
   */
  heartbeatMs: number
  /** 연결마다 초당 받는 접속 상태 메시지 수와 한꺼번에 허용하는 수. 넘는 것은 연결을 닫지 않고 버린다(클라이언트가 합쳐 보낸다). */
  presencePerSecond: number
  presenceBurst: number
  /** 접속 상태 메시지 하나의 최대 크기(byte). 넘으면 버린다. */
  presenceMaxBytes: number
  /** 바뀐 접속 상태를 모아 보내는 간격(ms) */
  presenceFlushMs: number
  /** 보내지 못하고 쌓인 byte가 이보다 많은 연결에는 접속 상태를 보내지 않는다(장면 변경이 먼저). maxBufferedBytes보다 훨씬 작다. */
  presenceMaxBuffered: number
  /** 마지막 연결이 끊긴 뒤 방을 닫기까지 기다리는 시간(ms) */
  idleCloseMs: number
}

export const ROOM_LIMITS: RoomLimits = {
  maxMessageBytes: 4 * 1024 * 1024,
  messagesPerSecond: 50,
  messageBurst: 200,
  bytesPerSecond: 4 * 1024 * 1024,
  byteBurst: 16 * 1024 * 1024,
  hellosPerSecond: 1,
  helloBurst: 5,
  maxQueuedPerConnection: 500,
  maxBufferedBytes: 16 * 1024 * 1024,
  maxScanCost: 600_000,
  cpuShare: 0.25,
  cpuBurstMs: 500,
  logKeep: 2000,
  logMaxBytes: 64 * 1024 * 1024,
  trimEvery: 200,
  replayMax: 1000,
  replayMaxBytes: 2 * 1024 * 1024,
  conflictWindow: 1000,
  conflictKeys: 50_000,
  tickMs: COLLAB_LIMITS.tickMs,
  heartbeatMs: 10_000,
  // 탭은 sendIntervalMs(50ms)마다 많아야 하나를 보낸다(초당 20). 흔들림을 감안해 두 배를 둔다.
  presencePerSecond: 40,
  presenceBurst: 80,
  presenceMaxBytes: PRESENCE_LIMITS.messageBytes,
  presenceFlushMs: PRESENCE_LIMITS.flushMs,
  presenceMaxBuffered: 256 * 1024,
  idleCloseMs: 30_000,
}

/** 토큰 통. 처음에 가득 차 있고 초당 rate만큼 찬다. */
export class TokenBucket {
  #tokens: number
  #at: number
  readonly rate: number
  readonly burst: number
  readonly now: () => number

  constructor(rate: number, burst: number, now: () => number = performance.now.bind(performance)) {
    this.rate = rate
    this.burst = burst
    this.now = now
    this.#tokens = burst
    this.#at = now()
  }

  take(amount = 1): boolean {
    const t = this.now()
    this.#tokens = Math.min(this.burst, this.#tokens + ((t - this.#at) / 1000) * this.rate)
    this.#at = t
    if (this.#tokens < amount) return false
    this.#tokens -= amount
    return true
  }
}
