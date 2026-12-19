import type { Underlay } from '@home-renderer/scene-core'
import type { AiHomeRef, AiRequest } from '../state/ai/jobs.ts'
import { AiAction, useAiStatus } from './Ai.tsx'
import type { ServerSide } from './Server.tsx'

/**
 * 배경이 있는 층의 '평면도 자동 인식' 단추(M4-7). 배경 그림 한 장을 보내고, 결과는 제안 목록으로 연다.
 * 쓸 수 없으면 이유와 함께 벽을 직접 그리는 길을 보인다.
 */
export function FloorplanAiAction({ server, home, underlay, readOnly, onStart, onDrawWalls, onSignIn }: {
  server: ServerSide | undefined
  home: AiHomeRef
  underlay: Underlay
  readOnly: boolean
  onStart(request: AiRequest): void
  onDrawWalls(): void
  onSignIn?: (() => void) | undefined
}) {
  const status = useAiStatus(server, 'FLOORPLAN', readOnly)
  return (
    <section className="ai-floorplan-start" aria-label="평면도 자동 인식">
      <h3>평면도 자동 인식</h3>
      <p className="hint">깔아 둔 평면도 그림에서 벽, 문·창, 방 이름, 설비, 축척을 읽어 제안합니다. 고른 것만 적용됩니다.</p>
      <AiAction title="평면도 자동 인식" availability={status.availability} onSignIn={onSignIn}
        onRecheck={() => { void server?.account.refresh(); status.refresh() }}
        manual={{ label: '벽 직접 그리기', run: onDrawWalls }}
        onStart={() => onStart({ feature: 'FLOORPLAN', home, images: [underlay.imageId] })} />
    </section>
  )
}
