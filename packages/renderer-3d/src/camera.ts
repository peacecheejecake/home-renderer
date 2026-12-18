import type { Viewpoint } from '@home-renderer/scene-core'
import type { PerspectiveCamera } from 'three'
import type { ViewMode } from './view-math.ts'

const RADIANS = Math.PI / 180

export interface CameraSetup {
  mode: ViewMode
  /** 궤도에서 회전 중심까지의 거리(mm) */
  distance: number
  /** 세로 시야각(도) */
  fov: number
  aspect: number
  /** 층 바닥의 높이(mm) */
  elevation: number
}

/** 시점을 Three.js 카메라에 옮긴다. 보이는 화면과 화면 밖 이미지가 같은 계산을 써야 구도가 같다. */
export function placeCamera(camera: PerspectiveCamera, view: Viewpoint, { mode, distance, fov, aspect, elevation }: CameraSetup) {
  camera.rotation.set(view.pitch * RADIANS, -view.heading * RADIANS, 0, 'YXZ')
  camera.position.set(view.position.x / 1000, (elevation + view.eyeHeight) / 1000, view.position.y / 1000)
  camera.fov = fov
  camera.aspect = aspect
  // 멀리서 볼 때는 가까운 절단면을 밀어 깊이 정밀도를 지킨다. 겹친 면이 깜박이지 않는다.
  const reach = mode === 'orbit' ? distance / 1000 : 0
  camera.near = Math.max(0.05, reach / 200)
  camera.far = Math.max(300, reach * 5)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
}
