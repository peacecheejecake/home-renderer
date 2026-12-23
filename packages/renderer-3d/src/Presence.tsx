import { viewDirection, type Selection, type Viewpoint } from '@home-renderer/scene-core'
import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { Quaternion, Vector3, type Group } from 'three'
import { Edges } from './Elements.tsx'
import type { LabelAnchor } from './Arrangement.tsx'
import type { Item, LevelModel, Pose } from './model.ts'
import { poseTransform } from './model.ts'

/** 다른 사람(다른 탭) 한 명의 선택. collab의 접속 상태에서 만든다. editor-2d의 PresenceMark에서 커서를 뺀 모양이다. */
export interface PresenceMark {
  /** 탭마다 다른 열쇠(collab의 clientId) */
  key: string
  /** 이름. 없으면 '이름 없음' */
  name: string | null
  /** 그 사람의 색(CSS) */
  color: string
  selection?: Selection | undefined
}

const UNKNOWN = '이름 없음'
const ORIGIN: [number, number, number] = [0, 0, 0]

/** 고른 요소의 그림. 방은 같은 영역에 지정된 다른 방의 그림도 포함한다(Elements의 isSelected와 같다). */
export function markedItems(model: LevelModel, selection: Selection): Item[] {
  if (!selection) return []
  return model.items.filter(({ ref, alsoRooms, look }) =>
    look !== 'ceiling' && !!ref && ref.kind === selection.kind && (ref.id === selection.id || (ref.kind === 'rooms' && alsoRooms.includes(selection.id))))
}

/**
 * 이름표를 띄울 자리: 그림들의 윗면 가운데(mm, 층 바닥 기준). 끄는 동안 옮겨 그리는 자리(poses)가 있으면 그것을 쓴다.
 * 그림의 꼭짓점은 미터이고, pose가 있는 그림은 pose를 원점으로 한 좌표다(model.ts).
 */
export function markAnchor(items: readonly Item[], poses?: ReadonlyMap<string, Pose>): LabelAnchor | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, top = -Infinity
  for (const item of items) {
    const pose = (item.ref?.kind === 'placements' && poses?.get(item.ref.id)) || item.pose
    const turn = pose ? (pose.rotation * Math.PI) / 180 : 0
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
    for (const data of [item.opaque, item.translucent]) {
      if (!data) continue
      for (let i = 0; i < data.positions.length; i += 3) {
        const lx = data.positions[i]! * 1000
        const ly = data.positions[i + 1]! * 1000
        const lz = data.positions[i + 2]! * 1000
        // 평면에서 시계 방향 회전(schema.ts). 3D의 Z가 평면의 y다.
        const x = pose ? pose.x + lx * cos - lz * sin : lx
        const z = pose ? pose.y + lx * sin + lz * cos : lz
        const y = pose ? pose.elevation + ly : ly
        minX = Math.min(minX, x); maxX = Math.max(maxX, x)
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
        top = Math.max(top, y)
      }
    }
  }
  return Number.isFinite(top) ? { x: (minX + maxX) / 2, y: (minZ + maxZ) / 2, elevation: top } : null
}

/** 다른 사람이 고른 요소의 윤곽을 그 사람의 색으로 그린다. Canvas 안에 둔다. 이름표는 SceneView가 LabelTracker로 띄운다. */
export function PresenceOutlines(
  { model, marks, poses }: { model: LevelModel; marks: readonly PresenceMark[]; poses?: ReadonlyMap<string, Pose> | undefined },
) {
  return (
    <group position-y={model.elevation / 1000}>
      {marks.flatMap((mark) => markedItems(model, mark.selection ?? null).map((item) => {
        const data = item.opaque ?? item.translucent
        if (!data || data.positions.length === 0) return null
        const moved = (item.ref?.kind === 'placements' && poses?.get(item.ref.id)) || item.pose
        const place = moved && poseTransform(moved)
        return (
          <group key={`${mark.key}:${item.key}`} position={place?.position ?? ORIGIN} rotation-y={place?.rotationY ?? 0}>
            <Edges data={data} color={mark.color} through />
          </group>
        )
      }))}
    </group>
  )
}

export const markName = (mark: PresenceMark) => mark.name ?? UNKNOWN

/** 다른 사람(다른 탭) 한 명의 3D 시점(M5-11, RT-3). collab의 접속 상태에서 만든다. */
export interface PresenceViewer {
  /** 탭마다 다른 열쇠(collab의 clientId) */
  key: string
  /** 이름. 없으면 '이름 없음' */
  name: string | null
  /** 그 사람의 색(CSS) */
  color: string
  /** 그 사람의 눈 위치와 방향. 다른 층이면 그리지 않는다. */
  viewpoint: Viewpoint
}

/** 머리 반지름(m) */
const HEAD = 0.12
/** 시선 방향 원뿔의 길이와 밑면 반지름(m) */
const NOSE = { length: 0.32, radius: 0.08 }
/**
 * 내 눈에서 이 거리(mm) 안의 시점은 그리지 않는다. 따라가는 사람의 머리와 원뿔이 바로 눈앞을 가리기 때문이다.
 * 이름표도 같은 거리로 숨긴다(SceneView).
 */
export const VIEWER_HIDE_WITHIN = 400
/** 이름표를 머리 위 이만큼(mm)에 띄운다. */
export const VIEWER_LABEL_ABOVE = 250
const UP = new Vector3(0, 1, 0)

/**
 * 다른 사람의 눈 자리에 그 사람 색의 머리(공)와 시선 방향(원뿔)을 그린다. Canvas 안에 둔다. 눌리지 않는다.
 * 이름표는 SceneView가 LabelTracker로 띄운다.
 */
export function ViewerMarkers({ viewers, levelId, elevation }: { viewers: readonly PresenceViewer[]; levelId: string; elevation: number }) {
  const shown = viewers.filter((v) => v.viewpoint.levelId === levelId)
  return (
    <group position-y={elevation / 1000}>
      {shown.map((viewer) => <ViewerMarker key={viewer.key} viewer={viewer} elevation={elevation} />)}
    </group>
  )
}

const ignoreRaycast = () => null

function ViewerMarker({ viewer, elevation }: { viewer: PresenceViewer; elevation: number }) {
  const invalidate = useThree((s) => s.invalidate)
  const group = useRef<Group>(null)
  const { position, eyeHeight, heading, pitch } = viewer.viewpoint
  const at = useMemo(() => new Vector3(position.x / 1000, eyeHeight / 1000, position.y / 1000), [position.x, position.y, eyeHeight])
  const turn = useMemo(() => {
    const d = viewDirection({ heading, pitch })
    // 평면의 y가 3D의 z다.
    return new Quaternion().setFromUnitVectors(UP, new Vector3(d.x, d.elevation, d.y).normalize())
  }, [heading, pitch])
  useLayoutEffect(() => invalidate(), [invalidate, at, turn, viewer.color])
  const world = useMemo(() => new Vector3(), [])
  useFrame(({ camera }) => {
    const node = group.current
    if (!node) return
    world.set(at.x, at.y + elevation / 1000, at.z)
    node.visible = world.distanceTo(camera.position) * 1000 > VIEWER_HIDE_WITHIN
  })
  return (
    <group ref={group} position={at}>
      <mesh raycast={ignoreRaycast}>
        <sphereGeometry args={[HEAD, 20, 14]} />
        <meshBasicMaterial color={viewer.color} />
      </mesh>
      <group quaternion={turn}>
        {/* 원뿔의 밑면을 머리 안쪽에 두고 꼭짓점이 시선 쪽을 향하게 한다. */}
        <mesh raycast={ignoreRaycast} position-y={HEAD + NOSE.length / 2 - 0.04}>
          <coneGeometry args={[NOSE.radius, NOSE.length, 16]} />
          <meshBasicMaterial color={viewer.color} />
        </mesh>
      </group>
    </group>
  )
}
