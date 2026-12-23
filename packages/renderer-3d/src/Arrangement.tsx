import type { SnapGuide } from '@home-renderer/scene-core'
import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useMemo, type RefObject } from 'react'
import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'
import { useMesh } from './Elements.tsx'
import { toMeters } from './mesh.ts'
import { poseTransform, type Item, type Pose } from './model.ts'

/** 맞춘 기준선. 다른 물체에 가려도 보이도록 깊이 검사 없이 맨 위에 그린다. */
export const GUIDE = '#e0457b'
/** 놓을 자리와 다른 사람이 끄는 자리 */
export const DRAFT = '#1f6feb'

/** 그림 위에 얹는 것들은 눌리지 않는다. 눌러서 고르거나 끄는 대상은 장면의 요소뿐이다. */
const ignoreRaycast = () => null
const ORIGIN: [number, number, number] = [0, 0, 0]

/** 기준선을 바닥에서의 높이 elevation(mm) 위에 그린다. 층 바닥 기준 좌표다. */
export function Guides({ guides, elevation }: { guides: readonly SnapGuide[]; elevation: number }) {
  const invalidate = useThree((s) => s.invalidate)
  const geometry = useMemo(() => {
    const g = new BufferGeometry()
    // 바닥과 겹쳐 깜박이지 않게 조금 띄운다.
    const y = toMeters(elevation + 3)
    g.setAttribute('position', new Float32BufferAttribute(
      guides.flatMap(({ start, end }) => [toMeters(start.x), y, toMeters(start.y), toMeters(end.x), y, toMeters(end.y)]), 3,
    ))
    return g
  }, [guides, elevation])
  useLayoutEffect(() => {
    invalidate()
    return () => geometry.dispose()
  }, [geometry, invalidate])
  return (
    <lineSegments geometry={geometry} raycast={ignoreRaycast} renderOrder={20}>
      <lineBasicMaterial color={GUIDE} depthTest={false} transparent />
    </lineSegments>
  )
}

/** 물체 하나를 반투명하게 그린다. pose가 없으면 item의 좌표 그대로다. */
export function Phantom({ item, pose, color = DRAFT }: { item: Item; pose: Pose | null; color?: string }) {
  const invalidate = useThree((s) => s.invalidate)
  const opaque = useMesh(item.opaque)
  const translucent = useMesh(item.translucent)
  const place = pose && poseTransform(pose)
  useLayoutEffect(() => invalidate(), [invalidate, item, pose])
  return (
    <group position={place?.position ?? ORIGIN} rotation-y={place?.rotationY ?? 0}>
      {[opaque, translucent].map((geometry, i) => geometry && (
        <mesh key={i} geometry={geometry} raycast={ignoreRaycast} renderOrder={5}>
          <meshLambertMaterial
            vertexColors emissive={color} emissiveIntensity={0.35} transparent opacity={0.55} depthWrite={false}
          />
        </mesh>
      ))}
    </group>
  )
}

/** 화면 위 글의 자리. 장면 좌표(mm)와 바닥에서의 높이다. */
export interface LabelAnchor {
  x: number
  y: number
  elevation: number
  /** 카메라가 이 거리(mm) 안에 있으면 숨긴다. 따라가는 사람의 이름표가 눈앞에 붙지 않게 한다. */
  hideWithin?: number | undefined
}

/**
 * 글을 3D 자리 위에 띄운다. 글 자체는 Canvas 밖의 HTML이고, 여기서는 프레임마다 화면 좌표를 구해 옮기기만 한다.
 * 카메라 뒤에 있으면 숨긴다.
 */
export function LabelTracker(
  { anchors, nodes, floor }: { anchors: readonly LabelAnchor[]; nodes: RefObject<(HTMLElement | null)[]>; floor: number },
) {
  const camera = useThree((s) => s.camera)
  const size = useThree((s) => s.size)
  const invalidate = useThree((s) => s.invalidate)
  useLayoutEffect(() => invalidate(), [invalidate, anchors])
  useFrame(() => {
    const v = new Vector3()
    anchors.forEach((a, i) => {
      const node = nodes.current[i]
      if (!node) return
      v.set(toMeters(a.x), toMeters(floor + a.elevation), toMeters(a.y))
      const close = a.hideWithin !== undefined && v.distanceTo(camera.position) * 1000 <= a.hideWithin
      v.project(camera)
      const visible = !close && v.z > -1 && v.z < 1 && Math.abs(v.x) <= 1.2 && Math.abs(v.y) <= 1.2
      node.style.visibility = visible ? 'visible' : 'hidden'
      node.style.transform = `translate(${((v.x + 1) / 2) * size.width}px, ${((1 - v.y) / 2) * size.height}px) translate(-50%, -100%)`
    })
  })
  return null
}
