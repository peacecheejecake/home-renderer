import type { Selection } from '@home-renderer/scene-core'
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
