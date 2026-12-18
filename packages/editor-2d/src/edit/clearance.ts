import {
  findConflicts, placementGaps, stackedOn, type BodyFace, type ClearanceTarget, type Conflict, type ConflictKind, type Point, type Scene,
} from '@home-renderer/scene-core'
import { elementName } from '../plan.ts'
import { formatLength } from './edits.ts'

/** 화면에 보일 한 면의 간격 */
export interface FaceGap {
  face: BodyFace
  /** 간격(mm). 닿는 것이 없으면 null */
  distance: number | null
  /** 재는 선의 양 끝(평면 좌표) */
  from: Point
  to: Point
  target: ClearanceTarget | null
  /** 벽을 파고들었다. 벽은 건너뛸 수 없으므로 이 면의 간격은 없다. */
  overlap: boolean
  /** 이 면에서 겹친 가구·설비를 건너뛰고 그 너머까지 잰 간격이다. */
  beyond: boolean
}

/** 겹친 상대와 겹친 자리. 상대마다 하나다. */
export interface OverlapMark {
  target: ClearanceTarget
  at: Point
}

export interface Clearance {
  id: string
  gaps: FaceGap[]
  overlaps: OverlapMark[]
}

const MAX_PASSES = 4

/**
 * 배치 하나의 네 면 간격. 가구·설비와 겹친 면은 그것을 건너뛰고 다시 잰다.
 * 작은 가구가 큰 가구의 앞면을 파고들면 큰 가구의 옆면까지 겹침으로 나와서, 옆 벽까지의 간격이 가려지기 때문이다.
 * 겹친 것은 따로 overlaps로 알린다. carry가 참이면 위에 얹힌 것(함께 움직이는 것)은 재지 않는다.
 */
export function clearanceOf(scene: Scene, id: string, carry = true): Clearance | null {
  const placement = scene.placements[id]
  if (!placement) return null
  const carried = carry ? stackedOn(scene, id) : []
  const skipped: string[] = []
  const overlaps: OverlapMark[] = []
  let gaps = placementGaps(scene, placement, { ignore: carried })
  const first = gaps
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const found = gaps.filter((g) => g.overlap && g.target && g.target.kind !== 'walls' && !skipped.includes(g.target.id))
    if (found.length === 0) break
    for (const g of found) {
      if (skipped.includes(g.target!.id)) continue
      skipped.push(g.target!.id)
      overlaps.push({ target: g.target!, at: g.from })
    }
    gaps = placementGaps(scene, placement, { ignore: [...carried, ...skipped] })
  }
  for (const g of gaps) {
    if (g.overlap && g.target?.kind === 'walls' && !overlaps.some((o) => o.target.id === g.target!.id)) overlaps.push({ target: g.target, at: g.from })
  }
  return {
    id,
    overlaps,
    gaps: gaps.map((g, i) => ({
      face: g.face, distance: g.overlap ? null : g.distance, from: g.from, to: g.to, target: g.target, overlap: g.overlap,
      beyond: first[i]!.overlap && !g.overlap,
    })),
  }
}

export const faceNames: Record<BodyFace, string> = { back: '뒤', right: '오른쪽', front: '앞', left: '왼쪽' }

/** 화면 낭독기와 좁은 화면을 위한 한 줄 */
export function clearanceText(scene: Scene, clearance: Clearance): string {
  const parts = clearance.gaps.map((g) => `${faceNames[g.face]} ${g.overlap ? '겹침' : g.distance === null ? '닿는 것 없음' : formatLength(g.distance)}`)
  const overlapped = clearance.overlaps.map((o) => elementName(scene, o.target) ?? '요소')
  return `간격 ${parts.join(' · ')}${overlapped.length > 0 ? ` · 겹침: ${[...new Set(overlapped)].join(', ')}` : ''}`
}

export const conflictNames: Record<ConflictKind, string> = {
  collision: '충돌', wall: '벽 겹침', void: '빈 공간 겹침', 'door-swing': '문 열림 침범', opening: '문·창 막음',
}

const conflictCache = new WeakMap<Scene, Map<string, Conflict[]>>()
/** 한 층의 충돌과 문 문제. 장면이 같으면 다시 계산하지 않는다. */
export function levelConflicts(scene: Scene, levelId: string): Conflict[] {
  let byLevel = conflictCache.get(scene)
  if (!byLevel) conflictCache.set(scene, (byLevel = new Map()))
  let found = byLevel.get(levelId)
  if (!found) {
    const only = Object.values(scene.placements).filter((p) => p.levelId === levelId).map((p) => p.id)
    byLevel.set(levelId, (found = only.length === 0 ? [] : findConflicts(scene, only)))
  }
  return found
}

/** 배치 하나가 낀 문제를 한 줄로. 없으면 빈 글 */
export function conflictText(scene: Scene, conflicts: readonly Conflict[], id: string): string {
  const mine = conflicts.filter((c) => c.placementId === id || c.target.id === id)
  if (mine.length === 0) return ''
  const groups = new Map<ConflictKind, string[]>()
  for (const c of mine) {
    const other = c.placementId === id ? c.target : { kind: 'placements' as const, id: c.placementId }
    const name = elementName(scene, other) ?? '요소'
    const list = groups.get(c.kind) ?? []
    if (!list.includes(name)) list.push(name)
    groups.set(c.kind, list)
  }
  return [...groups].map(([kind, names]) => `${conflictNames[kind]}: ${names.join(', ')}`).join(' · ')
}
