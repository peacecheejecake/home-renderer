import type { Kind, Point } from './schema.ts'

/**
 * 간격, 충돌, 문 열림 계산(M2-4)의 자리. M2-4는 이 파일과 validate.ts만 고친다.
 * 아래 타입은 M2-2가 정한 초안이다. M2-4가 실제 계산에 맞춰 고쳐도 된다.
 */

/** 배치의 한 면. 앞면을 보고 섰을 때의 왼쪽과 오른쪽이다. */
export type BodyFace = 'back' | 'right' | 'front' | 'left'

/** 한 면에서 처음 닿는 것까지의 간격 */
export interface Gap {
  face: BodyFace
  /** 간격(mm). 겹치면 overlap이 true이고 0이다. 닿는 것이 없으면 null이다. */
  distance: number | null
  overlap: boolean
  /** 닿는 대상. 없으면 null */
  target: { kind: Kind; id: string } | null
  /** 재는 선의 양 끝(평면 좌표) */
  from: Point
  to: Point
}
