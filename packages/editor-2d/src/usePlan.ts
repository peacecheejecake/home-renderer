import type { Scene } from '@home-renderer/scene-core'
import { useMemo } from 'react'
import { planObjects, planRooms, planWalls, type Plan } from './plan.ts'

/** 장면은 바뀐 부분만 새 객체가 되므로, 가구를 옮길 때 벽과 방의 영역을 다시 계산하지 않는다. */
export function usePlan(scene: Scene, levelId: string): Plan {
  const { walls, dividers, rooms, openings, fixtures, placements } = scene
  const wallPart = useMemo(() => planWalls({ walls, dividers }, levelId), [walls, dividers, levelId])
  const roomPart = useMemo(
    () => planRooms({ walls, dividers, rooms }, levelId), [walls, dividers, rooms, levelId],
  )
  const objects = useMemo(
    () => planObjects({ walls, dividers, openings, fixtures, placements }, levelId),
    [walls, dividers, openings, fixtures, placements, levelId],
  )
  return useMemo(() => ({ walls: wallPart, rooms: roomPart, ...objects }), [wallPart, roomPart, objects])
}
