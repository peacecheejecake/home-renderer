import type { EntityOf, Kind } from './schema.ts'

/**
 * 2D·3D 화면에 읽기 전용으로 덧그리는 강조. 비교(M5)와 AI 인식의 신뢰도 표시(M4-7)가 함께 쓴다.
 * 장면에 저장하지 않는다.
 */
export type EmphasisTone = 'added' | 'changed' | 'moved' | 'removed' | 'uncertain'

/** 지금 장면에 있는 요소 하나를 강조한다 */
export interface Emphasis {
  kind: Kind
  id: string
  tone: EmphasisTone
}

/** 지금 장면에 없는 요소(지워진 것, 옮기기 전 자리)를 유령으로 그린다 */
export type EmphasisGhost = {
  [K in Kind]: { kind: K; entity: EntityOf<K>; tone: 'removed' | 'moved' }
}[Kind]
