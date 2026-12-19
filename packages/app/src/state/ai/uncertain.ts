import { isUserTouched, type Emphasis, type EntityOf, type Kind, type Scene } from '@home-renderer/scene-core'

/**
 * 신뢰도 낮음 표시(FP-6)의 기준. 이보다 낮은 신뢰도로 받은 요소를 표시한다. M4-1 실측으로 다시 정한다.
 */
export const LOW_CONFIDENCE = 0.6

/** 2D에 그리는 종류 가운데 AI가 만들 수 있는 것 */
const KINDS = ['walls', 'openings', 'dividers', 'rooms', 'fixtures'] as const satisfies readonly Kind[]

/** 요소가 받은 AI 출처 신뢰도 가운데 가장 낮은 것. AI 출처가 없으면 null */
export function lowestConfidence(entity: EntityOf<Kind>): number | null {
  let lowest: number | null = null
  for (const record of Object.values(entity.provenance ?? {})) {
    if (record.source !== 'ai' || record.confidence === undefined) continue
    lowest = lowest === null ? record.confidence : Math.min(lowest, record.confidence)
  }
  return lowest
}

/**
 * 신뢰도 낮음 표시(M4-7 기준 4). 따로 저장하지 않고 장면의 필드별 출처(provenance)에서 구한다.
 * - AI 제안을 받으면 필드마다 { source: 'ai', confidence }가 남는다(M4-4의 적용).
 * - 사용자가 어느 필드든 고치면 그 필드의 출처 기록이 지워져 사용자 값이 된다. 사용자 값이 하나라도 있으면 표시하지 않는다.
 * 그래서 새로 고침, 실행 취소, 공동 편집에서 따로 맞출 것이 없다. 화면(2D)에만 덧그리므로 3D와 MCP 요약은 바뀌지 않는다.
 * 기존 요소의 일부 필드만 AI가 바꾼 경우(예: 사용자가 그린 방의 이름)는 사용자 값이 함께 있어 표시하지 않는다.
 */
export function uncertainEmphasis(scene: Scene, levelId: string, threshold = LOW_CONFIDENCE): Emphasis[] {
  const marks: Emphasis[] = []
  for (const kind of KINDS) {
    for (const entity of Object.values(scene[kind]) as EntityOf<Kind>[]) {
      if ('levelId' in entity && entity.levelId !== levelId) continue
      if (kind === 'openings' && scene.walls[(entity as EntityOf<'openings'>).position.wallId]?.levelId !== levelId) continue
      const lowest = lowestConfidence(entity)
      if (lowest === null || lowest >= threshold || isUserTouched(entity)) continue
      marks.push({ kind, id: entity.id, tone: 'uncertain' })
    }
  }
  return marks
}
