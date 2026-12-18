/**
 * 브라우저 전용 구현(IndexedDB, Web Locks, BroadcastChannel). `@home-renderer/collab/browser`로 가져온다.
 * 기본 진입점(`@home-renderer/collab`)은 DOM 타입 없이 Node(서버)에서도 쓸 수 있게 이것을 내보내지 않는다.
 */
export { createIndexedDbPendingStore } from './indexeddb.ts'
export { createBrowserTabCoordinator } from './browser-tabs.ts'
