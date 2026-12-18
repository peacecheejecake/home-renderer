import { z } from 'zod'
import { newMemoId, type Memo } from './model.ts'
import { parseMemo } from './ops.ts'
import { MemoError } from './store.ts'

/**
 * 집 백업에 넣는 메모. 백업 파일에 붙이는 것은 앱(M3-15)이 하고, 여기는 값을 만들고 읽는 순수 함수만 둔다.
 * JSON으로 옮길 수 있는 값이다.
 */
export const MEMO_BACKUP_FORMAT = 1
/** 백업 하나에 넣는 메모 수의 한도. 내보낼 때와 읽을 때 같은 한도를 써서, 내보낸 백업은 언제나 다시 읽힌다. */
export const MEMO_BACKUP_LIMIT = 5000

export interface MemoBackup {
  format: typeof MEMO_BACKUP_FORMAT
  memos: Memo[]
}

/** 한 집의 메모를 백업 값으로 만든다. 다른 집의 메모가 섞여 있거나 한도보다 많으면 INVALID로 실패한다. */
export function exportMemos(homeId: string, memos: readonly Memo[]): MemoBackup {
  if (memos.some((m) => m.homeId !== homeId)) throw new MemoError('INVALID', '다른 집의 메모가 섞여 있습니다')
  if (memos.length > MEMO_BACKUP_LIMIT) {
    throw new MemoError('INVALID', `메모가 ${MEMO_BACKUP_LIMIT}개보다 많아 백업에 넣을 수 없습니다`)
  }
  return { format: MEMO_BACKUP_FORMAT, memos: structuredClone([...memos]) }
}

export interface ReadMemoBackupOptions {
  /** 불러온 집의 id. 메모가 이 집에 속하게 바꾼다. */
  homeId: string
  /**
   * 메모 id를 새로 만든다. 같은 기기에 원래 집이 남아 있는 채로 사본을 만들면 id가 겹치기 때문이다.
   * 장면은 메모 id를 가리키지 않으므로 바꿔도 끊어지는 것이 없다.
   */
  newIds?: boolean
}

/**
 * 백업 값을 읽는다. 메모가 없던 이전 백업(값이 undefined)은 빈 목록이다.
 * 형식이 맞지 않으면 INVALID, 더 새로운 형식이면 NEWER로 실패한다. 메모 하나라도 잘못되면 전부 거절한다.
 */
export function readMemoBackup(data: unknown, options: ReadMemoBackupOptions): Memo[] {
  if (data === undefined) return []
  const shape = z.object({ format: z.int().positive(), memos: z.array(z.unknown()).max(MEMO_BACKUP_LIMIT) }).safeParse(data)
  if (!shape.success) throw new MemoError('INVALID', '백업의 메모를 읽을 수 없습니다')
  if (shape.data.format > MEMO_BACKUP_FORMAT) throw new MemoError('NEWER', '더 새로운 버전의 앱에서 만든 메모입니다')
  if (shape.data.format !== MEMO_BACKUP_FORMAT) throw new MemoError('INVALID', '백업의 메모를 읽을 수 없습니다')
  const memos = shape.data.memos.map((item) => parseMemo(item))
  const ids = new Set(memos.map((m) => m.id))
  if (ids.size !== memos.length) throw new MemoError('INVALID', '백업에 id가 같은 메모가 있습니다')
  return memos.map((memo) => ({ ...memo, homeId: options.homeId, ...(options.newIds && { id: newMemoId() }) }))
}
