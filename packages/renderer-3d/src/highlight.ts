import type { Emphasis, EmphasisGhost, EmphasisTone, Kind, Scene } from '@home-renderer/scene-core'
import { MeshBuilder } from './mesh.ts'
import { buildLevelModel, ghostItem, type Item, type LevelModel } from './model.ts'
import { markedItems } from './Presence.tsx'

/**
 * 강조(M5 비교, M4 신뢰도 표시)의 3D 그림을 고른다. 장면의 그림(Item)을 다시 쓰고 재질은 건드리지 않는다.
 * 그리는 쪽은 Highlights.tsx다.
 */

/** 그림이 없는 종류(층, 사진, 가구 사본)는 강조해도 그리지 않는다. */
const DRAWN = new Set<Kind>(['walls', 'openings', 'dividers', 'rooms', 'fixtures', 'placements'])
const BODIES = new Set<Kind>(['fixtures', 'placements'])

export interface Highlight {
  item: Item
  tone: EmphasisTone
}

/** 지금 장면의 그림 중 강조할 것. 같은 요소를 여러 번 주면 앞의 것을 쓴다. */
export function emphasisItems(model: LevelModel, emphasis: readonly Emphasis[]): Highlight[] {
  const seen = new Set<string>()
  const found: Highlight[] = []
  for (const { kind, id, tone } of emphasis) {
    if (!DRAWN.has(kind)) continue
    for (const item of markedItems(model, { kind: kind as Exclude<Kind, 'photos' | 'furnitureVersions'>, id })) {
      if (seen.has(item.key)) continue
      seen.add(item.key)
      found.push({ item, tone })
    }
  }
  return found
}

/** 유령으로 넘어온 요소인지. 다른 사람이 끄는 자리(BodyGhost)와 같은 목록으로 받는다. */
export const isEmphasisGhost = (ghost: object): ghost is EmphasisGhost => 'entity' in ghost

/**
 * 지금 장면에 없는 요소(지운 것, 옮기기 전 자리)의 그림. 유령 요소를 장면에 넣은 셈 치고 그 층의 그림을 만들어 고른다.
 * 그래서 지운 벽의 문·창이나 지운 가구 사본도 함께 넘기면 그 모양대로 그린다.
 * 방은 그 영역의 바닥이고, 둘러싼 벽이 없어 영역이 없으면 기준점에 작은 표지를 둔다.
 */
export function ghostItems(scene: Scene, levelId: string, ghosts: readonly EmphasisGhost[]): Highlight[] {
  if (ghosts.length === 0) return []
  const tables: Partial<Record<Kind, Record<string, unknown>>> = {}
  for (const { kind, entity } of ghosts) (tables[kind] ??= { ...scene[kind] })[entity.id] = entity
  const withGhosts = { ...scene, ...tables } as Scene

  const found: Highlight[] = []
  // 한 영역에 방이 여럿이면 바닥 그림 하나가 여러 방 유령에서 골라진다. 같은 그림은 앞의 것만 쓴다.
  const seen = new Set<string>()
  const add = (item: Item, tone: EmphasisTone) => {
    if (seen.has(item.key)) return
    seen.add(item.key)
    found.push({ item, tone })
  }
  const structural = ghosts.filter((g) => DRAWN.has(g.kind) && !BODIES.has(g.kind))
  const model = structural.length > 0 ? buildLevelModel(withGhosts, levelId) : null
  for (const ghost of ghosts) {
    const { kind, entity, tone } = ghost
    if (ghost.kind === 'fixtures' || ghost.kind === 'placements') {
      const { id, position, rotation, size } = ghost.entity
      const item = ghostItem(withGhosts, levelId, { kind: ghost.kind, id, position, rotation, size })
      if (item) add(item, tone)
      continue
    }
    if (!model || !DRAWN.has(kind)) continue
    const items = markedItems(model, { kind: kind as Exclude<Kind, 'photos' | 'furnitureVersions'>, id: entity.id })
    items.forEach((item) => add({ ...item, key: `ghost:${item.key}` }, tone))
    if (items.length === 0 && ghost.kind === 'rooms' && ghost.entity.levelId === levelId) {
      add(roomMarker(ghost.entity.id, ghost.entity.anchor), tone)
    }
  }
  return found
}

/** 방 기준점 표지의 한 변(mm) */
const MARKER = 400

function roomMarker(id: string, { x, y }: { x: number; y: number }): Item {
  const half = MARKER / 2
  const mesh = new MeshBuilder()
  mesh.flat([{ x: x - half, y: y - half }, { x: x + half, y: y - half }, { x: x + half, y: y + half }, { x: x - half, y: y + half }], [], 5, 'up', '#ffffff')
  return {
    key: `ghost:room-marker:${id}`, ref: null, alsoRooms: [], opaque: mesh.build(), translucent: null, pose: null, look: 'surface',
  }
}
