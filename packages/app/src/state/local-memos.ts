import { createBrowserMemoStore } from '@home-renderer/memo'
import type { MemoStore } from '@home-renderer/memo/core'

let store: MemoStore | null = null

/**
 * 이 기기의 메모 저장소. 탭 안에서는 하나만 쓴다.
 * 메모 화면과 에이전트 연결이 같은 객체를 써야 에이전트가 쓴 메모가 열린 화면에 바로 알려진다.
 * 다른 탭에는 저장소가 BroadcastChannel로 알린다.
 */
export function localMemoStore(): MemoStore {
  return (store ??= createBrowserMemoStore())
}
