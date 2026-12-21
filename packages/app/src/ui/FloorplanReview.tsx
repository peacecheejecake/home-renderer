import { emphasisTones, PlanView } from '@home-renderer/editor-2d'
import { applySceneSuggestions, type Emphasis, type Scene } from '@home-renderer/scene-core'
import { useMemo } from 'react'
import { isFloorplanDetails, type FloorplanDetails } from '../state/ai/floorplan.ts'
import type { SavedSuggestions } from '../state/ai/suggestions.ts'
import { LOW_CONFIDENCE_BY_KIND, isLowConfidence } from '../state/ai/uncertain.ts'
import type { HomeImages } from '../state/images.ts'
import { useStore } from '../state/store.ts'

/**
 * 평면도 인식 제안 화면의 평면도 부분(M4-7 기준 1, 2): 축척 제안(이미 맞췄으면 비교), 어긋난 치수, 알림,
 * 그리고 고른 항목을 적용한 모습을 배경 위에 미리 보인다(제안 층). 장면은 바꾸지 않는다.
 */
export function FloorplanReview({ scene, saved, chosen, images }: {
  scene: Scene
  saved: SavedSuggestions
  chosen: readonly string[]
  images: HomeImages
}) {
  const details = isFloorplanDetails(saved.details) ? saved.details : null
  if (!details || !scene.levels[details.levelId]) return null
  return (
    <section className="ai-floorplan" aria-label="평면도 인식 결과">
      <ScaleSummary details={details} />
      <Notices details={details} />
      <Preview scene={scene} saved={saved} chosen={chosen} levelId={details.levelId} images={images} />
    </section>
  )
}

const mm = (n: number) => `${Math.round(n * 1000) / 1000}mm/픽셀`

function ScaleSummary({ details }: { details: FloorplanDetails }) {
  const { scale } = details
  const mismatched = details.dimensions.filter((d) => d.status === 'mismatch')
  return (
    <div className="ai-floorplan-scale">
      <h3>축척</h3>
      {scale.status === 'calibrated' ? (
        <p>직접 맞춘 축척({mm(details.currentMmPerPixel)})을 그대로 씁니다.
          {scale.suggested !== undefined ? ` 치수로 낸 축척은 ${mm(scale.suggested)}입니다(비교만 하고 바꾸지 않습니다).` : ' 치수로 축척을 내지 못해 비교할 값이 없습니다.'}</p>
      ) : scale.status === 'suggested' ? (
        <p>읽은 치수로 축척 {mm(scale.mmPerPixel)}을 제안합니다. 아래 목록의 ‘평면도 그림’ 항목입니다.</p>
      ) : (
        <p>축척을 제안하지 못했습니다. 초안은 지금 축척({mm(scale.mmPerPixel)})으로 계산했습니다. ‘평면도 그림’ 메뉴의 축척 맞추기로 두 점과 실제 거리를 정해 주세요.</p>
      )}
      {details.dimensions.length > 0 && (
        <details>
          <summary>읽은 치수 {details.dimensions.length}개{mismatched.length > 0 ? `, 맞지 않는 치수 ${mismatched.length}개` : ''}</summary>
          <ul className="ai-dimensions">
            {details.dimensions.map((d) => (
              <li key={d.id} data-status={d.status}>
                <span>{d.text || '(가려짐)'}</span>
                <span>{d.valueMm === null ? '값 없음' : `${d.valueMm.toLocaleString('ko-KR')}mm`}</span>
                <span className="hint">{d.status === 'used' ? '축척에 씀' : d.status === 'mismatch' ? '다른 치수와 맞지 않음' : d.source === 'document' ? '계산한 치수' : ''}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {mismatched.length > 0 && (
        <ul className="ai-mismatch" aria-label="맞지 않는 치수">
          {details.notices.filter((n) => n.code === 'DIMENSION_MISMATCH').map((n, i) => <li key={i}>{n.message}</li>)}
        </ul>
      )}
    </div>
  )
}

/** 축척과 어긋난 치수 밖의 알림(가려진 치수 계산, 버린 벽·문, 닫히지 않은 방 등) */
function Notices({ details }: { details: FloorplanDetails }) {
  const rest = details.notices.filter((n) => n.code !== 'DIMENSION_MISMATCH' && n.code !== 'SCALE_MANUAL')
  if (rest.length === 0) return null
  return (
    <details className="ai-floorplan-notices">
      <summary>인식하며 알게 된 것 {rest.length}개</summary>
      <ul>{rest.map((n, i) => <li key={i}>{n.message}</li>)}</ul>
    </details>
  )
}

const NONE = null
const percent = (v: number) => `${Math.round(v * 100)}%`
// 설비는 신뢰도와 관계없이 표시하므로 글에서 따로 적는다.
const LOW_TEXT = `신뢰도가 벽 ${percent(LOW_CONFIDENCE_BY_KIND.walls)}·방 ${percent(LOW_CONFIDENCE_BY_KIND.rooms)}·문·창 ${percent(LOW_CONFIDENCE_BY_KIND.openings)} 미만`
const noop = () => {}

function Preview({ scene, saved, chosen, levelId, images }: {
  scene: Scene
  saved: SavedSuggestions
  chosen: readonly string[]
  levelId: string
  images: HomeImages
}) {
  useStore({ get: images.getVersion, subscribe: images.subscribe })
  const key = chosen.join('\n')
  const { preview, emphasis } = useMemo(() => {
    const result = applySceneSuggestions(scene, saved.suggestions, chosen)
    const applied = new Set(result.applied)
    const marks: Emphasis[] = []
    for (const item of saved.suggestions.items) {
      if (!applied.has(item.id)) continue
      const low = item.confidence !== undefined && isLowConfidence(item.kind, item.confidence, item.type === 'update' ? item.field : undefined)
      if (item.type === 'add') {
        const id = result.created[item.key]
        // 새 방은 넓이 전체를 칠하므로 그 안의 벽 표시를 가린다. 방은 이름표로 보이니 신뢰도가 낮을 때만 칠한다.
        if (id && (low || item.kind !== 'rooms')) marks.push({ kind: item.kind, id, tone: low ? 'uncertain' : 'added' })
      } else if (item.kind !== 'levels') {
        marks.push({ kind: item.kind, id: item.target, tone: low ? 'uncertain' : 'changed' })
      }
    }
    return { preview: result.scene, emphasis: marks }
    // chosen은 부를 때마다 새 배열이라 내용(key)으로 본다.
  }, [scene, saved, key])
  return (
    <div className="ai-floorplan-preview">
      <h3>고른 제안을 적용한 모습</h3>
      <p className="hint">
        <span className="ai-tone" style={{ color: emphasisTones.added.color }}>초록 빗금</span>은 새로 생기는 것,{' '}
        <span className="ai-tone" style={{ color: emphasisTones.uncertain.color }}>자주 점무늬</span>는 확인이 필요한 것입니다({LOW_TEXT}이거나 설비).
      </p>
      <div className="ai-floorplan-view">
        <PlanView scene={preview} levelId={levelId} selection={NONE} onSelect={noop} emphasis={emphasis}
          underlayUrl={(id) => images.get(id)} underlayOpacity={0.45} hint="방향키 이동, +/- 확대·축소, 0 전체 보기" />
      </div>
    </div>
  )
}
