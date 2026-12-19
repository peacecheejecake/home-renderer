import type { AiHomeRef, AiRequest } from '../state/ai/jobs.ts'
import { MAX_PHOTOS, PHOTO_FEATURE } from '../state/ai/photo.ts'
import { AiAction, useAiStatus } from './Ai.tsx'
import type { ServerSide } from './Server.tsx'

/**
 * 방 패널 색 부분의 '사진으로 색 제안' 단추(M4-9). 방에 붙은 사진을 한 장씩 분석하고, 결과는 그 방의 색 제안으로 연다.
 * 사진의 한 점을 찍어 고르는 길(PH-2)과 같은 곳에 두고, 쓸 수 없으면 그 길을 함께 보인다.
 */
export function PhotoColorAiAction({ server, home, roomId, images: imageIds, readOnly, onStart, onPickFromPhoto, onSignIn }: {
  server: ServerSide | undefined
  home: AiHomeRef
  roomId: string
  /** 보낼 사진의 이미지 id(photosToSend) */
  images: readonly string[]
  readOnly: boolean
  onStart(request: AiRequest): void
  onPickFromPhoto(): void
  onSignIn?: (() => void) | undefined
}) {
  const status = useAiStatus(server, PHOTO_FEATURE, readOnly)
  if (imageIds.length === 0) {
    return <p className="hint ai-photo-start">사진을 붙이면 사진으로 바닥·벽·천장 색을 제안받을 수 있습니다.</p>
  }
  return (
    <div className="ai-photo-start">
      <AiAction title="사진으로 색 제안" availability={status.availability} onSignIn={onSignIn}
        onRecheck={() => { void server?.account.refresh(); status.refresh() }}
        manual={{ label: '사진에서 고르기', run: onPickFromPhoto }}
        onStart={() => onStart({ feature: PHOTO_FEATURE, home, images: [...imageIds], target: roomId })} />
      {imageIds.length >= MAX_PHOTOS && <p className="hint">사진이 많아 앞의 {MAX_PHOTOS}장만 보냅니다.</p>}
    </div>
  )
}
