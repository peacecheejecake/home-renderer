import { unitVector } from './geometry.ts'
import type { Kind, Point } from './schema.ts'

/**
 * 선택과 시점은 사용자마다 다른 화면 상태다. 장면에 저장하지 않고 app이 가지며,
 * editor-2d와 renderer-3d는 이 타입으로 주고받는다.
 */

export interface ElementRef {
  /** 사진과 가구 사본은 그 자체로 평면도와 3D에 그리지 않으므로 선택하지 않는다. 가구는 배치를 선택한다. */
  kind: Exclude<Kind, 'photos' | 'furnitureVersions'>
  id: string
}

/** 선택한 요소. 없으면 null. 다른 사람이 지운 요소를 가리킬 수 있으므로 findEntity로 읽는다. */
export type Selection = ElementRef | null

export interface Viewpoint {
  levelId: string
  /** 눈의 평면 좌표(mm). 정수가 아니어도 된다. */
  position: Point
  /** 그 층의 바닥에서 눈까지의 높이(mm) */
  eyeHeight: number
  /**
   * 바라보는 방향(도). 0은 평면도의 위쪽(-y)이고 시계 방향으로 커진다. 90은 오른쪽(+x)이다.
   * 설비와 배치의 rotation은 0일 때 앞면이 아래쪽(+y)을 보므로, 그 앞면의 방향은 heading으로 rotation + 180이다.
   */
  heading: number
  /** 올려다보는 각도(도). 0은 수평, 90은 바로 위, -90은 바로 아래다. */
  pitch: number
}

export interface Direction {
  /** 평면의 x, y 성분 */
  x: number
  y: number
  /** 위쪽 성분 */
  elevation: number
}

/**
 * 시선 방향의 단위 벡터. 3D에서는 schema.ts의 대응에 따라 (X, Y, Z) = (x, elevation, y)다.
 * Three.js 카메라라면 rotation.order = 'YXZ', rotation.y = -heading, rotation.x = pitch(라디안)와 같다.
 */
export function viewDirection({ heading, pitch }: Pick<Viewpoint, 'heading' | 'pitch'>): Direction {
  const h = unitVector(heading)
  const p = unitVector(pitch)
  return { x: h.y * p.x + 0, y: -h.x * p.x + 0, elevation: p.y }
}
