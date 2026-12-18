import type { DatabaseSync } from 'node:sqlite'
import type { HistoryStores } from '../history/store.ts'

/** 작성 당시의 커밋과 실시간 방의 위치. 모르면 null */
export interface MemoOrigin {
  /** 그 브랜치의 마지막 커밋(M3-10이 채운다) */
  commitId: string | null
  /** 그 순간 작업본의 세대와 번호. 커밋이 없어도 "어느 장면을 보며 썼는지"를 남긴다. */
  epoch: number | null
  seq: number | null
}

/**
 * 메모가 브랜치에 대해 묻는 것. 메모 쓰기 트랜잭션 안에서 부르므로 동기다.
 * 서버는 historyBranches(이력, M3-10)를 쓴다. roomBranches는 이력 없이 실시간 방의 작업본(M3-7)만 보는 기본값이다.
 */
export interface MemoBranches {
  /** 브랜치가 지금 있는지. 지워진 브랜치가 맡던 위치는 다른 브랜치가 넘겨받는다. */
  exists(spaceId: string, branchId: string): boolean
  origin(spaceId: string, branchId: string): MemoOrigin
}

/**
 * 실시간 방의 작업본으로 답한다. main은 처음 열 때 만들어지므로(M3-7) 작업본이 없어도 있다고 본다.
 * 커밋은 아직 없어(M3-10) commitId는 늘 null이다.
 */
export function roomBranches(db: DatabaseSync): MemoBranches {
  const row = db.prepare('SELECT seq, epoch FROM room_branches WHERE space_id = ? AND branch_id = ?')
  const find = (spaceId: string, branchId: string) => row.get(spaceId, branchId) as { seq: number; epoch: number } | undefined
  return {
    exists: (spaceId, branchId) => branchId === 'main' || find(spaceId, branchId) !== undefined,
    origin(spaceId, branchId) {
      const found = find(spaceId, branchId)
      return { commitId: null, epoch: found?.epoch ?? null, seq: found?.seq ?? null }
    },
  }
}

/**
 * 서버 이력(M3-10)으로 답한다. 브랜치는 이력에 있는 것만 있다고 보고(지운 브랜치는 false, main은 처음 쓰기 전에도 있다),
 * 작성 당시 커밋은 그 브랜치의 마지막 커밋(head)이다. 세대와 번호는 실시간 방의 작업본에서 읽는다.
 */
export function historyBranches(db: DatabaseSync, history: Pick<HistoryStores, 'forSpace'>): MemoBranches {
  const room = roomBranches(db)
  const branch = (spaceId: string, branchId: string) => history.forSpace(spaceId).branchNow(branchId)
  return {
    exists: (spaceId, branchId) => branch(spaceId, branchId) !== undefined,
    origin(spaceId, branchId) {
      const { epoch, seq } = room.origin(spaceId, branchId)
      return { commitId: branch(spaceId, branchId)?.head ?? null, epoch, seq }
    },
  }
}
