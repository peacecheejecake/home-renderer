import type { Fixture } from '@home-renderer/scene-core'

/** 방에 색을 정하지 않았을 때의 색 */
export const DEFAULT_COLORS = { floor: '#dccdb4', wall: '#f3f0e9', ceiling: '#fbfaf7' } as const

/** 천장까지 닿는 벽을 위에서 볼 때의 단면. 벽면과 구분되어야 평면이 읽힌다. */
export const WALL_CUT = '#565c66'
/** 문 아래처럼 바닥이 깔리지 않는 자리 */
export const THRESHOLD = '#9a958c'
export const BACKGROUND = '#dde4ea'
export const SELECTED = '#1f6feb'

export const FRAME = '#faf8f4'
export const DOOR_LEAF = '#b98d62'
export const GLASS = '#9fcbe0'
export const FURNITURE = { body: '#c79a6b', front: '#a87c50' } as const
export const VOID = '#e0683c'

/** 앞면은 조금 어둡게 칠해 놓인 방향을 알 수 있게 한다. */
export const FIXTURES: Record<Fixture['kind'], { body: string; front: string }> = {
  'kitchen-counter': { body: '#aeb6bb', front: '#8f999f' },
  'tall-cabinet': { body: '#c3c7c4', front: '#a3a9a5' },
  toilet: { body: '#f7f8f8', front: '#d4d9dc' },
  washbasin: { body: '#f1f4f6', front: '#ccd4d9' },
  bathtub: { body: '#eef3f6', front: '#c9d3d9' },
  'shower-partition': { body: GLASS, front: GLASS },
  'built-in-storage': { body: '#bfae97', front: '#a08e76' },
  other: { body: '#b4b4b4', front: '#949494' },
}
