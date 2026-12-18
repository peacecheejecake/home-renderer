import type { Point } from './schema.ts'
import type { SnapGuide, SnapLine } from './snap.ts'

/**
 * 물체 맞춤, 방향 고정, 상대 위치, 올리기 계산(M2-3)의 자리. M2-3은 이 파일만 고친다.
 * 아래 타입은 M2-2가 정한 초안이다. M2-3이 실제 계산에 맞춰 고쳐도 된다.
 */

/** 끄는 방향 고정. 평면도의 가로(x)나 세로(y)로만 움직인다. null이면 고정하지 않는다. */
export type AxisLock = 'x' | 'y' | null

/** 상대 위치의 정렬 */
export type Alignment = 'start' | 'center' | 'end'

/** 물체 하나를 맞춘 결과 */
export interface BodySnap {
  /** 맞춘 뒤의 바닥면 중심. 높이는 바꾸지 않는다. */
  position: Point
  /** 화면에 보일 기준선 */
  guides: SnapGuide[]
  /** 맞은 대상 선 */
  targets: SnapLine[]
}
