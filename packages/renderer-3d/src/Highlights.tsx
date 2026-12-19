import type { EmphasisTone } from '@home-renderer/scene-core'
import { useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo } from 'react'
import { BufferGeometry, EdgesGeometry, Float32BufferAttribute, LineSegments } from 'three'
import { useMesh } from './Elements.tsx'
import type { Highlight } from './highlight.ts'
import type { MeshData } from './mesh.ts'
import { poseTransform, type Pose } from './model.ts'

/**
 * 강조 색. editor-2d의 emphasisTones와 같은 값이다(2D와 3D가 같은 범례를 쓴다). renderer-3d는 editor-2d를 참조하지 않으므로
 * 값을 따로 두며, 바꿀 때는 두 곳을 함께 바꾼다. 추가 초록, 이동·변경 주황, 삭제 빨강, 신뢰도 낮음(M4) 자주.
 */
export const TONES: Record<EmphasisTone, string> = {
  added: '#15803d',
  changed: '#c2410c',
  moved: '#c2410c',
  removed: '#b91c1c',
  uncertain: '#a21caf',
}

/**
 * 색만으로 구별하지 않도록 선 모양과 칠하는 정도를 함께 바꾼다.
 * 지금 있는 요소는 실선 윤곽에 옅게 칠하고, 신뢰도 낮음은 점선이다.
 * 유령은 삭제가 진하게 칠한 실선, 옮기기 전 자리는 거의 비운 점선이다.
 */
const STYLE = {
  present: { fill: 0.3, dashed: false },
  uncertain: { fill: 0.3, dashed: true },
  removed: { fill: 0.45, dashed: false },
  moved: { fill: 0.12, dashed: true },
} as const

const ignoreRaycast = () => null
const ORIGIN: [number, number, number] = [0, 0, 0]

interface Props {
  elevation: number
  highlights: readonly Highlight[]
  /** 유령 목록이면 true. 지금 장면의 요소와 칠하는 정도가 다르다. */
  ghost?: boolean
  /** 끄는 동안 옮겨 그리는 배치의 자리. 강조도 따라간다. */
  poses?: ReadonlyMap<string, Pose> | undefined
}

/**
 * 강조를 장면 위에 덧그린다. 요소의 재질은 바꾸지 않고 같은 기하로 반투명 면과 윤곽선을 하나 더 그린다.
 * 덧그림은 눌리지 않으므로 고르기와 끌기는 아래의 요소가 받는다.
 */
export function Highlights({ elevation, highlights, ghost = false, poses }: Props) {
  const invalidate = useThree((s) => s.invalidate)
  useLayoutEffect(() => invalidate(), [invalidate, highlights, poses])
  return (
    <group position-y={elevation / 1000}>
      {highlights.map(({ item, tone }) => {
        const data = item.opaque ?? item.translucent
        if (!data || data.positions.length === 0) return null
        const moved = (item.ref?.kind === 'placements' && poses?.get(item.ref.id)) || item.pose
        const place = moved && poseTransform(moved)
        const style = ghost ? (tone === 'moved' ? STYLE.moved : STYLE.removed) : tone === 'uncertain' ? STYLE.uncertain : STYLE.present
        return (
          <group key={item.key} position={place?.position ?? ORIGIN} rotation-y={place?.rotationY ?? 0}>
            <Fill data={data} color={TONES[tone]} opacity={style.fill} />
            <Outline data={data} color={TONES[tone]} dashed={style.dashed} />
          </group>
        )
      })}
    </group>
  )
}

function Fill({ data, color, opacity }: { data: MeshData; color: string; opacity: number }) {
  const geometry = useMesh(data)
  return geometry && (
    <mesh geometry={geometry} raycast={ignoreRaycast} renderOrder={6}>
      {/* 같은 면 위에 겹쳐 그리므로 앞으로 당겨 깜박이지 않게 한다. */}
      <meshBasicMaterial
        color={color} transparent opacity={opacity} depthWrite={false}
        polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2}
      />
    </mesh>
  )
}

/** 점선 간격(m). 가구 한 변에 몇 개는 보이도록 짧게 한다. */
const DASH = { size: 0.08, gap: 0.06 }

function Outline({ data, color, dashed }: { data: MeshData; color: string; dashed: boolean }) {
  const geometry = useMemo(() => {
    const solid = new BufferGeometry()
    solid.setAttribute('position', new Float32BufferAttribute(data.positions, 3))
    const edges = new EdgesGeometry(solid, 30)
    solid.dispose()
    // 점선은 꼭짓점마다 선 시작에서의 거리가 있어야 한다. 기하에 값을 써 두므로 그릴 객체와 따로 구해도 된다.
    if (dashed) new LineSegments(edges).computeLineDistances()
    return edges
  }, [data, dashed])
  useEffect(() => () => geometry.dispose(), [geometry])
  return (
    <lineSegments geometry={geometry} raycast={ignoreRaycast} renderOrder={7}>
      {dashed
        ? <lineDashedMaterial color={color} dashSize={DASH.size} gapSize={DASH.gap} transparent />
        : <lineBasicMaterial color={color} transparent />}
    </lineSegments>
  )
}
