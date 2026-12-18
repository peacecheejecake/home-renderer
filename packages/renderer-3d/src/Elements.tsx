import type { Selection } from '@home-renderer/scene-core'
import { useThree } from '@react-three/fiber'
import { memo, useEffect, useLayoutEffect, useMemo } from 'react'
import { BufferGeometry, EdgesGeometry, Float32BufferAttribute } from 'three'
import { MISSING, SELECTED } from './colors.ts'
import type { MeshData } from './mesh.ts'
import { poseTransform, type Item, type LevelModel, type Pose } from './model.ts'

/** 직접 만든 기하는 R3F가 해제하지 않으므로, 바뀌거나 사라질 때 그래픽 메모리에서 지운다. */
function useDisposable<T extends BufferGeometry>(geometry: T | null): T | null {
  useEffect(() => () => geometry?.dispose(), [geometry])
  return geometry
}

export const useMesh = (data: MeshData | null) =>
  useDisposable(useMemo(() => {
    if (!data || data.positions.length === 0) return null
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(data.positions, 3))
    geometry.setAttribute('normal', new Float32BufferAttribute(data.normals, 3))
    geometry.setAttribute('color', new Float32BufferAttribute(data.colors, 3))
    return geometry
  }, [data]))

/** 강조선은 눌리지 않는다. */
const ignoreRaycast = () => null

export function Edges({ data, color, through }: { data: MeshData; color: string; through: boolean }) {
  const geometry = useDisposable(useMemo(() => {
    const solid = new BufferGeometry()
    solid.setAttribute('position', new Float32BufferAttribute(data.positions, 3))
    return new EdgesGeometry(solid, 30)
  }, [data]))
  return (
    <lineSegments geometry={geometry!} raycast={ignoreRaycast} renderOrder={through ? 10 : 2}>
      <lineBasicMaterial color={color} transparent depthTest={!through} />
    </lineSegments>
  )
}

const ORIGIN: [number, number, number] = [0, 0, 0]

const OPACITY = { void: 0.35, glass: 0.4 }

const Element = memo(function Element({ item, selected, pose: moved }: { item: Item; selected: boolean; pose: Pose | null }) {
  const opaque = useMesh(item.opaque)
  const translucent = useMesh(item.translucent)
  const highlight = {
    vertexColors: true,
    emissive: selected ? SELECTED : '#000000',
    emissiveIntensity: selected ? 0.45 : 0,
    // 겹쳐 있는 이웃 벽의 윗면과 깜박이지 않게 앞으로 당긴다.
    polygonOffset: selected,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  }
  const edges = item.opaque ?? item.translucent
  const pose = moved && poseTransform(moved)
  return (
    <group userData={{ ref: item.ref }} position={pose?.position ?? ORIGIN} rotation-y={pose?.rotationY ?? 0}>
      {opaque && <mesh geometry={opaque}><meshLambertMaterial {...highlight} /></mesh>}
      {translucent && (
        <mesh geometry={translucent} renderOrder={1}>
          <meshLambertMaterial
            {...highlight} transparent depthWrite={false} opacity={item.look === 'void' ? OPACITY.void : OPACITY.glass}
          />
        </mesh>
      )}
      {item.look === 'void' && !selected && <Edges data={item.translucent!} color="#b5421a" through={false} />}
      {item.look === 'missing' && !selected && <Edges data={item.opaque!} color={MISSING.edge} through={false} />}
      {selected && edges && edges.positions.length > 0 && <Edges data={edges} color={SELECTED} through />}
    </group>
  )
})

const isSelected = ({ ref, alsoRooms }: Item, selection: Selection) =>
  !!selection && !!ref && selection.kind === ref.kind &&
  (selection.id === ref.id || (ref.kind === 'rooms' && alsoRooms.includes(selection.id)))

interface Props {
  model: LevelModel
  selection: Selection
  showCeilings: boolean
  /** 끄는 동안 장면 대신 쓸 배치의 자리. 기하는 그대로 두고 옮겨 그린다. */
  poses?: ReadonlyMap<string, Pose> | undefined
}

export function Elements({ model, selection, showCeilings, poses }: Props) {
  const invalidate = useThree((s) => s.invalidate)
  // 요소가 사라지기만 한 경우에도 다시 그린다.
  useLayoutEffect(() => invalidate(), [invalidate, model, selection, showCeilings, poses])
  return (
    <group position-y={model.elevation / 1000}>
      {model.items.map((item) => {
        const selected = isSelected(item, selection)
        if (item.look === 'ceiling' && !showCeilings) return null
        // 경계선은 벽이 아니므로 선택했을 때만 바닥에 표시한다.
        if (item.look === 'guide' && !selected) return null
        const pose = (item.ref?.kind === 'placements' && poses?.get(item.ref.id)) || item.pose
        return <Element key={item.key} item={item} selected={selected} pose={pose} />
      })}
    </group>
  )
}
