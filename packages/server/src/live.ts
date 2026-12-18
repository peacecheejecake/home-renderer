import type { Closed } from '@home-renderer/collab'
import type { Role } from '@home-renderer/sharing'
import type { WebSocket } from 'ws'

/** 업그레이드 때 서버가 확인한 연결의 근거(계획 2.5: 연결마다 근거가 된 권한을 기록한다) */
export interface LiveContext {
  spaceId: string
  /** 경로의 나머지 변수(예: branchId) */
  params: Readonly<Record<string, string>>
  userId: string
  sessionId: string
  /** 업그레이드 때의 역할 */
  role: Role
  /**
   * 지금 세션과 역할을 다시 확인한다. 세션이 끝났거나 권한이 없어졌으면 null.
   * 실시간 방(M3-7)은 변경마다 이것으로 다시 확인한다(계획 2.5: 변경마다 다시 확인한다).
   */
  recheck(): Promise<Role | null>
}

/** 실시간 방(M3-7)이 채우는 자리. 권한을 확인한 연결만 넘어온다. */
export type LiveHandler = (socket: WebSocket, context: LiveContext) => void

/** 권한이 없어져 닫을 때의 WebSocket 닫기 코드 */
export const CLOSE_FORBIDDEN = 4403
/** 서버가 다시 시작해 닫을 때(RFC 6455의 Service Restart) */
export const CLOSE_RESTART = 1012

interface Entry {
  socket: WebSocket
  spaceId: string
  userId: string
  sessionId: string
}

/**
 * 열린 실시간 연결 목록. 로그아웃, 모든 기기에서 로그아웃, 탈퇴, 구성원 내보내기·역할 낮추기 때 그 연결을 바로 닫는다(RT-6).
 * 닫기 전에 collab의 closed(FORBIDDEN)를 보내 클라이언트가 다시 연결하지 않게 한다.
 */
export class LiveConnections {
  readonly #entries = new Set<Entry>()

  add(entry: Entry): void {
    this.#entries.add(entry)
    entry.socket.once('close', () => this.#entries.delete(entry))
  }

  get size(): number {
    return this.#entries.size
  }

  closeSession(sessionId: string): number {
    return this.#close((e) => e.sessionId === sessionId)
  }

  closeUser(userId: string): number {
    return this.#close((e) => e.userId === userId)
  }

  closeMember(spaceId: string, userId: string): number {
    return this.#close((e) => e.spaceId === spaceId && e.userId === userId)
  }

  /** 공간의 모든 연결을 닫는다(탈퇴로 공간 삭제를 예약할 때). */
  closeSpace(spaceId: string): number {
    return this.#close((e) => e.spaceId === spaceId)
  }

  /** 서버를 끌 때. 클라이언트는 RESTART를 보고 다시 연결한다. */
  closeAll(): number {
    return this.#close(() => true, 'RESTART')
  }

  /** 연결 하나를 권한 없음으로 닫는다. */
  closeSocket(socket: WebSocket): number {
    return this.#close((e) => e.socket === socket)
  }

  #close(match: (entry: Entry) => boolean, reason: 'FORBIDDEN' | 'RESTART' = 'FORBIDDEN'): number {
    let count = 0
    for (const entry of [...this.#entries]) {
      if (!match(entry)) continue
      this.#entries.delete(entry)
      const message: Closed = { type: 'closed', reason }
      try {
        entry.socket.send(JSON.stringify(message))
      } catch {
        // 이미 닫히는 중이면 보내지 못해도 된다.
      }
      entry.socket.close(reason === 'FORBIDDEN' ? CLOSE_FORBIDDEN : CLOSE_RESTART, reason)
      // 닫기 응답을 보내지 않는 상대도 1초 안에 끊는다(M3-7 기준 4).
      setTimeout(() => entry.socket.terminate(), 1000).unref()
      count++
    }
    return count
  }
}
