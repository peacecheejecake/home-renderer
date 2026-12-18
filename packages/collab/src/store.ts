import type { Scene } from '@home-renderer/scene-core'
import type { Confirm, Reject } from './protocol.ts'

/**
 * 실시간 방의 저장소(계획 2.4). 서버(M3-7)가 SQLite 등으로 구현하고, 시험은 메모리 구현으로 한다.
 * 브랜치마다 작업본(장면, seq, epoch)과 변경 기록, 클라이언트마다 처리한 마지막 opNo와 최근 거절을 둔다.
 * 이력(커밋)은 history의 저장소가 따로 맡는다. 변경 기록은 재연결, 공동 작성자, 에이전트 변경 되돌리기에만 쓰고 이력으로 쓰지 않는다.
 *
 * 모든 쓰기는 한 번에 되거나 하나도 되지 않는다. 서버는 쓰기가 끝난 뒤에 확정을 알린다.
 */
export interface RoomStore {
  /** 작업본이 없으면 null(아직 열지 않은 브랜치) */
  load(branchId: string): Promise<RoomState | null>
  /**
   * 확정 하나를 저장한다: 장면, seq, 변경 기록, 그 클라이언트의 lastOpNo.
   * entry.confirm.seq가 저장된 seq + 1이 아니거나 epoch가 다르면 아무것도 쓰지 않고 실패한다.
   * 같은 브랜치에 방이 둘 생겨 서로 덮어쓰는 것을 막기 위해서다.
   */
  confirm(branchId: string, write: { scene: Scene; entry: LogEntry }): Promise<void>
  /** 거절을 저장한다: 그 클라이언트의 lastOpNo와 최근 거절(오래된 것부터 지워 recentRejects개까지). */
  reject(branchId: string, epoch: number, reject: Reject): Promise<void>
  /**
   * seq 뒤의 변경 기록(오래된 것부터). 그 사이의 기록이 지워져 이을 수 없으면 null이며, 서버는 장면 전체를 준다.
   * epoch가 다르면 null이다.
   */
  since(branchId: string, epoch: number, seq: number): Promise<LogEntry[] | null>
  /** 이 클라이언트의 최근 거절(오래된 것부터) */
  rejects(branchId: string, clientId: string): Promise<Reject[]>
  /** seq가 before 이하인 변경 기록을 지운다. 작업본과 lastOpNo는 그대로다. */
  trim(branchId: string, before: number): Promise<void>
  /**
   * 작업본을 통째로 바꾸고 세대를 올린다(되돌리기, 다른 브랜치의 커밋으로 바꾸기). 변경 기록과 최근 거절을 비운다.
   * lastOpNo는 남긴다. 이전 세대의 대기 묶음이 다시 와도 두 번 처리하지 않기 위해서다.
   * 새 epoch는 저장된 것보다 커야 하며 아니면 실패한다.
   */
  reset(branchId: string, state: { scene: Scene; seq: number; epoch: number }): Promise<void>
}

export interface RoomState {
  scene: Scene
  /** 마지막 확정 번호. 작업본을 처음 만들면 0 */
  seq: number
  /** 세대. 작업본을 통째로 바꿀 때마다 는다. */
  epoch: number
  /** 클라이언트마다 처리를 끝낸(적용했거나 거절한) 마지막 opNo */
  lastOpNo: Record<string, number>
}

/** 변경 기록 하나 */
export interface LogEntry {
  epoch: number
  confirm: Confirm
  /**
   * 묶음 전에 건드린 요소의 값(collab의 pickEntities). 에이전트 묶음을 묶음째 되돌릴 때 undoStep에 쓴다.
   * 묶음 뒤의 값은 이 값에 confirm.changes를 적용해 구한다.
   */
  before: Scene
  /** 저장소가 정한 시각(epoch ms) */
  at: number
}
