import { skipReasonText, type Surface } from '@home-renderer/photo-analysis'
import { isPhotoColorDetails, type PhotoColorDetails } from '../state/ai/photo.ts'
import type { SavedSuggestions } from '../state/ai/suggestions.ts'
import { isLowConfidence } from '../state/ai/uncertain.ts'

export const SURFACE_NAMES: Record<Surface, string> = { floor: '바닥', wall: '벽', ceiling: '천장' }

/**
 * 사진 색 제안 화면의 사진 부분(M4-9): 면마다 합친 색과 사진별 색(사진마다 크게 다르면 강조), 건너뛴 면과 그 이유,
 * 아직 분석하지 않은 사진. 근거 영역은 제안 목록의 '근거 보기'가 사진 위에 그린다.
 */
// 면별 색의 '신뢰도 낮음'은 제안 행(Ai.tsx)과 같은 판정을 쓴다(방의 색 필드 기준).
export function PhotoColorReview({ saved }: { saved: SavedSuggestions }) {
  const details = isPhotoColorDetails(saved.details) ? saved.details : null
  if (!details) return null
  // 방 패널의 사진 칸과 같은 차례로 부른다.
  const photoName = (imageId: string) => `사진 ${details.photos.indexOf(imageId) + 1}`
  return (
    <section className="ai-photo" aria-label="사진 색 분석 결과">
      <p>{summary(details)}</p>
      {details.surfaces.length > 0 && (
        <ul className="ai-photo-surfaces" aria-label="면별 색">
          {details.surfaces.map((s) => (
            <li key={s.surface} data-inconsistent={s.inconsistent || undefined}>
              <span className="ai-value"><span className="swatch" style={{ background: s.hex }} aria-hidden="true" />{SURFACE_NAMES[s.surface]} {s.hex}</span>
              {isLowConfidence('rooms', s.confidence, `${s.surface}Color`) && <span className="badge soft" data-low="">신뢰도 낮음</span>}
              {s.inconsistent && <span className="badge" data-kind="changed">사진마다 다름</span>}
              {(s.inconsistent || s.photos.length > 1) && (
                <span className="ai-photo-each" aria-label={`${SURFACE_NAMES[s.surface]} 사진별 색`}>
                  {s.photos.map((p) => (
                    <span key={p.imageId} className="ai-value">
                      <span className="swatch" style={{ background: p.hex }} aria-hidden="true" />{photoName(p.imageId)} {p.hex}
                    </span>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {details.skipped.length > 0 && (
        <ul className="ai-photo-skipped" aria-label="색을 내지 못한 곳">
          {details.skipped.map((s) => <li key={`${s.imageId}:${s.surface}`}>{photoName(s.imageId)} {SURFACE_NAMES[s.surface]}: {skipReasonText(s.reason)}</li>)}
        </ul>
      )}
      {details.surfaces.some((s) => s.inconsistent) && (
        <p className="hint">사진마다 조명이 달라 색이 크게 다를 수 있습니다. 사진에서 직접 찍어 고르는 것도 함께 확인해 보세요.</p>
      )}
    </section>
  )
}

function summary(d: PhotoColorDetails): string {
  const parts = [`이 방 사진 ${d.photos.length}장 중 ${d.used.length}장으로 계산했습니다.`]
  if (d.pending > 0) parts.push(`${d.pending}장은 아직 분석 중입니다. 끝나면 다시 열어 주세요.`)
  if (d.missing > 0) parts.push(`${d.missing}장은 분석하지 않았습니다. ‘사진으로 색 제안’을 다시 누르면 더합니다.`)
  if (d.unreadable > 0) parts.push(`${d.unreadable}장은 이 기기에서 사진을 읽지 못했습니다.`)
  return parts.join(' ')
}
