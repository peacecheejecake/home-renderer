import { isUserTouched, type Emphasis, type EntityOf, type Kind, type Scene } from '@home-renderer/scene-core'

/**
 * 신뢰도 낮음 표시(FP-6)의 기본 기준. 이보다 낮은 신뢰도로 받은 제안을 표시한다.
 * 평면도 인식의 종류별 기준(LOW_CONFIDENCE_BY_KIND)이 없는 것에 쓴다: 축척(levels), 사진 색(방의 색 필드,
 * PhotoColorReview의 면별 색과 같은 기준), 가구 등.
 */
export const LOW_CONFIDENCE = 0.6

/** 사진 색 제안(M4-9)이 바꾸는 방 필드. 보고서 5.4의 방 기준(0.5)은 평면도 방 이름 읽기의 근거라 이 필드에는 쓰지 않는다 */
const COLOR_FIELDS: ReadonlySet<string> = new Set(['floorColor', 'wallColor', 'ceilingColor'])

/** 2D에 그리는 종류 가운데 AI가 만들 수 있는 것 */
const KINDS = ['walls', 'openings', 'dividers', 'rooms', 'fixtures'] as const satisfies readonly Kind[]
type DrawnKind = (typeof KINDS)[number]

/**
 * 종류별 신뢰도 낮음 기준(M4-1 보고서 5.4, 8장 2번). 모델이 매기는 신뢰도의 눈금이 종류마다 달라 한 값으로는 맞지 않는다.
 * - 벽 0.7: 실측에서 0.7 이상 벽은 12개 중 11개가 맞았고, 0.7 아래는 12개 중 6개만 맞았다.
 * - 문·창 0.4: 0.4~0.6으로 낮게 나왔지만 모두 맞았다. 0.6이면 맞은 문·창이 거의 다 표시된다.
 * - 방 0.5.
 * - 설비: 정밀이 0.25~0.5라 신뢰도와 관계없이 늘 표시한다(Infinity보다 낮은 값은 모두 낮음).
 * - 나눔선(dividers)은 보고서에 따로 없고 방 경계를 정하는 것이라 방과 같게 둔다.
 */
export const LOW_CONFIDENCE_BY_KIND: Readonly<Record<DrawnKind, number>> = {
  walls: 0.7, openings: 0.4, dividers: 0.5, rooms: 0.5, fixtures: Infinity,
}

/**
 * 그 제안(또는 받은 필드)을 신뢰도 낮음으로 표시할지. field는 바꾸는 필드다(갱신 제안, 출처 기록).
 * 평면도 인식의 종류별 기준은 그 종류의 요소와 모양 필드에 쓰고, 사진 색 필드와 종류별 기준이 없는 종류(levels 등)는 LOW_CONFIDENCE를 쓴다.
 */
export function isLowConfidence(kind: string, confidence: number, field?: string): boolean {
  const byKind = Object.hasOwn(LOW_CONFIDENCE_BY_KIND, kind) && !(field !== undefined && COLOR_FIELDS.has(field))
  return confidence < (byKind ? LOW_CONFIDENCE_BY_KIND[kind as DrawnKind] : LOW_CONFIDENCE)
}

/** 신뢰도와 관계없이 늘 표시하는 종류(설비). 화면에서는 '낮음' 대신 '확인 필요'로 적는다 */
export const alwaysReview = (kind: string): boolean => kind === 'fixtures'

/** 요소가 받은 AI 출처 신뢰도 가운데 가장 낮은 것. AI 출처가 없으면 null */
export function lowestConfidence(entity: EntityOf<Kind>): number | null {
  let lowest: number | null = null
  for (const record of Object.values(entity.provenance ?? {})) {
    if (record.source !== 'ai' || record.confidence === undefined) continue
    lowest = lowest === null ? record.confidence : Math.min(lowest, record.confidence)
  }
  return lowest
}

/** 요소가 받은 AI 출처 가운데 필드마다의 기준으로 신뢰도가 낮은 것이 있는지 */
function hasLowField(kind: Kind, entity: EntityOf<Kind>): boolean {
  return Object.entries(entity.provenance ?? {}).some(([field, record]) =>
    record.source === 'ai' && record.confidence !== undefined && isLowConfidence(kind, record.confidence, field))
}

/**
 * 신뢰도 낮음 표시(M4-7 기준 4). 따로 저장하지 않고 장면의 필드별 출처(provenance)에서 구한다.
 * - AI 제안을 받으면 필드마다 { source: 'ai', confidence }가 남는다(M4-4의 적용).
 * - 사용자가 어느 필드든 고치면 그 필드의 출처 기록이 지워져 사용자 값이 된다. 사용자 값이 하나라도 있으면 표시하지 않는다.
 * 그래서 새로 고침, 실행 취소, 공동 편집에서 따로 맞출 것이 없다. 화면(2D)에만 덧그리므로 3D와 MCP 요약은 바뀌지 않는다.
 * 기존 요소의 일부 필드만 AI가 바꾼 경우(예: 사용자가 그린 방의 이름)는 사용자 값이 함께 있어 표시하지 않는다.
 */
export function uncertainEmphasis(scene: Scene, levelId: string): Emphasis[] {
  const marks: Emphasis[] = []
  for (const kind of KINDS) {
    for (const entity of Object.values(scene[kind]) as EntityOf<Kind>[]) {
      if ('levelId' in entity && entity.levelId !== levelId) continue
      if (kind === 'openings' && scene.walls[(entity as EntityOf<'openings'>).position.wallId]?.levelId !== levelId) continue
      if (!hasLowField(kind, entity) || isUserTouched(entity)) continue
      marks.push({ kind, id: entity.id, tone: 'uncertain' })
    }
  }
  return marks
}
