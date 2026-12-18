import type { ElementRef, Viewpoint } from '@home-renderer/scene-core'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { Raycaster, Vector2, type Object3D, type PerspectiveCamera } from 'three'
import { placeCamera } from './camera.ts'
import type { CameraController } from './controller.ts'
import type { LevelModel } from './model.ts'
import type { ViewMode } from './view-math.ts'

/** 화면의 한 지점에 보이는 요소. 좌표는 -1에서 1까지이고 위와 오른쪽이 양수다. */
export type Pick = (x: number, y: number) => ElementRef | null

interface Props {
  controller: CameraController
  levelId: string
  mode: ViewMode
  viewpoint: Viewpoint | null
  model: LevelModel
  onViewpointChange: ((view: Viewpoint) => void) | undefined
  pickRef: Ref<Pick>
  onContextChange: (lost: boolean) => void
}

/** controller의 시점을 Three.js 카메라에 옮기고 바뀐 시점을 알린다. */
export function CameraRig(
  { controller, levelId, mode, viewpoint, model, onViewpointChange, pickRef, onContextChange }: Props,
) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const scene = useThree((s) => s.scene)
  const size = useThree((s) => s.size)
  const gl = useThree((s) => s.gl)
  const invalidate = useThree((s) => s.invalidate)
  const lastTick = useRef<number | null>(null)

  useLayoutEffect(() => {
    controller.requestFrame = () => invalidate()
    return () => { controller.requestFrame = () => {} }
  }, [controller, invalidate])
  useLayoutEffect(() => controller.resize(size.width, size.height), [controller, size.width, size.height])
  useLayoutEffect(() => controller.setModel(model), [controller, model])
  useLayoutEffect(
    () => controller.sync(levelId, mode, viewpoint, performance.now()),
    [controller, levelId, mode, viewpoint],
  )

  const place = () => placeCamera(camera, controller.view, {
    mode, distance: controller.distance, fov: controller.fov, aspect: size.width / size.height, elevation: model.elevation,
  })

  useFrame(() => {
    const now = performance.now()
    // 쉬었다가 다시 움직일 때와 화면이 느릴 때 한 번에 멀리 튀지 않게 한다.
    const seconds = lastTick.current === null ? 1 / 60 : Math.min(0.1, (now - lastTick.current) / 1000)
    const moving = controller.tick(seconds)
    lastTick.current = moving ? now : null
    place()
    const report = controller.takeReport(now)
    if (report) onViewpointChange?.(report)
    if (moving) invalidate()
  })

  useImperativeHandle(pickRef, (): Pick => (x, y) => {
    place()
    const raycaster = new Raycaster()
    raycaster.setFromCamera(new Vector2(x, y), camera)
    raycaster.near = camera.near
    let object: Object3D | null = raycaster.intersectObjects(scene.children, true)[0]?.object ?? null
    while (object && !('ref' in object.userData)) object = object.parent
    return (object?.userData.ref as ElementRef | null | undefined) ?? null
  })

  useEffect(() => {
    const canvas = gl.domElement
    // 되살리는 준비는 Three.js가 한다. 여기서는 안내를 띄우고 돌아오면 다시 그린다.
    const lost = () => onContextChange(true)
    const restored = () => {
      onContextChange(false)
      invalidate()
    }
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', restored)
    return () => {
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', restored)
    }
  }, [gl, invalidate, onContextChange])

  return null
}
