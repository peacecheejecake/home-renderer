import { createBrowserMemoStore } from '@home-renderer/memo'
import { createMemoryMemoStore, exportMemos, readMemoBackup, type MemoStore } from '@home-renderer/memo/core'
import type { BackupExtensions } from './backup.ts'

let store: MemoStore | null = null
let memory: MemoStore | null = null

/**
 * 이 기기의 메모 저장소. 탭 안에서는 하나만 쓴다.
 * 메모 화면과 에이전트 연결이 같은 객체를 써야 에이전트가 쓴 메모가 열린 화면에 바로 알려진다.
 * 다른 탭에는 저장소가 BroadcastChannel로 알린다.
 */
export function localMemoStore(): MemoStore {
  return (store ??= createBrowserMemoStore())
}

/** 저장하지 않고 쓰는 동안(저장소가 막힌 때)의 메모. 집처럼 창을 닫으면 사라진다. */
export function memoryMemoStore(): MemoStore {
  return (memory ??= createMemoryMemoStore())
}

/** 집 백업에 넣을 메모(M3-3 기준 7). 메모가 없으면 넣지 않아, 메모 없는 백업은 이전과 같다. */
export async function memoExtensions(memos: MemoStore, homeId: string): Promise<BackupExtensions> {
  const list = await memos.list({ homeId })
  return list.length === 0 ? {} : { memos: exportMemos(homeId, list) }
}

/**
 * 백업의 메모를 불러온 새 집에 넣는다. 메모 없는 이전 백업도 그대로 열린다.
 * 원래 집이 이 기기에 남아 있을 수 있어 메모 id는 새로 만든다.
 */
export async function restoreMemoExtensions(memos: MemoStore, homeId: string, extensions: BackupExtensions): Promise<number> {
  const list = readMemoBackup(extensions.memos, { homeId, newIds: true })
  if (list.length === 0) return 0
  await memos.restore(list)
  return list.length
}
