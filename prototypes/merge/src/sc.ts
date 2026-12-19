// 저장소의 scene-core와 history를 상대 경로로 가져온다. 시제품은 제품 패키지에 아무것도 더하지 않는다(M3-1과 같은 방식).
export * from '../../../packages/scene-core/src/index.ts'
export { homeScene } from '../../../packages/scene-core/fixtures/home.ts'
export {
  isInHistory, sameScene, type Commit, type CommitPage, type HistoryStore,
} from '../../../packages/history/src/core.ts'
