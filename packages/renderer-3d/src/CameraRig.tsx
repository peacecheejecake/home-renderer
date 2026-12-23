import { faceContains, type ElementRef, type Point, type Viewpoint } from '@home-renderer/scene-core'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { Raycaster, Vector2, Vector3, type Intersection, type Object3D, type PerspectiveCamera } from 'three'
import { placeCamera } from './camera.ts'
import type { CameraController } from './controller.ts'
import { floorHit, pixelsPerMm } from './floor-ray.ts'
import type { LevelModel } from './model.ts'
import type { ViewMode } from './view-math.ts'

/** 화면 좌표는 모두 -1에서 1까지이고 위와 오른쪽이 양수다. */
export interface Probe {
  /** 화면의 한 지점에 보이는 요소와, 그 점의 층 바닥에서의 높이(mm). 아무것도 없으면 null */
  pick(x: number, y: number): { ref: ElementRef | null; height: number } | null
  /**
   * 화면의 한 지점에서 바닥에서의 높이 height(mm)인 수평 면을 가리킨 평면 좌표와, 그 자리의 배율(px/mm).
   * 시선이 거의 수평이거나, 층 밖으로 멀리 벗어나거나, 벽이 그 앞을 가리면 null이다.
   * inRoom은 벽으로 둘러싸인 영역 안인지다. 벽이 둘러싼 영역이 없는 층에서는 늘 true다.
   */
  floor(x: number, y: number, height: number): { point: Point; pixelsPerMm: number; inRoom: boolean } | null
}

const refOf = (hit: Intersection | undefined): ElementRef | null => {
  let object: Object3D | null = hit?.object ?? null
  while (object && !('ref' in object.userData)) object = object.parent
  return (object?.userData.ref as ElementRef | null | undefined) ?? null
}

interface Props {
  controller: CameraController
  levelId: string
  mode: ViewMode
  viewpoint: Viewpoint | null
  model: LevelModel
  onViewpointChange: ((view: Viewpoint, info: { user: boolean }) => void) | undefined
  probeRef: Ref<Probe>
  onContextChange: (lost: boolean) => void
  /** 조작으로 시점이 바뀐 프레임마다. 끄는 가구를 같은 포인터 자리로 다시 맞추는 데 쓴다. */
  onMove?: () => void
}

/** controller의 시점을 Three.js 카메라에 옮기고 바뀐 시점을 알린다. */
export function CameraRig(
  { controller, levelId, mode, viewpoint, model, onViewpointChange, probeRef, onContextChange, onMove }: Props,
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
    if (report) {
      onViewpointChange?.(report, { user: controller.reportedByUser })
      onMove?.()
    }
    if (moving) invalidate()
  })

  useImperativeHandle(probeRef, (): Probe => {
    const cast = (x: number, y: number) => {
      place()
      const raycaster = new Raycaster()
      raycaster.setFromCamera(new Vector2(x, y), camera)
      raycaster.near = camera.near
      return raycaster
    }
    return {
      pick: (x, y) => {
        const hit = cast(x, y).intersectObjects(scene.children, true)[0]
        return hit ? { ref: refOf(hit), height: hit.point.y * 1000 - model.elevation } : null
      },
      floor: (x, y, height) => {
        const raycaster = cast(x, y)
        const found = floorHit(raycaster.ray, (model.elevation + height) / 1000, model.bounds)
        if (!found) return null
        // 벽 너머를 가리키면 믿지 않는다. 가구나 문·창은 가려도 그 뒤의 바닥으로 끌 수 있다.
        raycaster.far = found.distance
        const blocked = raycaster.intersectObjects(scene.children, true).some((hit) => refOf(hit)?.kind === 'walls')
        if (blocked) return null
        const depth = raycaster.ray.direction.dot(camera.getWorldDirection(new Vector3())) * found.distance
        const inRoom = model.faces.length === 0 || model.faces.some((f) => faceContains(f, found.point))
        return { point: found.point, pixelsPerMm: pixelsPerMm(depth, camera.fov, size.height), inRoom }
      },
    }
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
