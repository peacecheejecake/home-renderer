import type { Point } from '@home-renderer/scene-core'
import { sameMemo, sameTarget, type Memo, type MemoPlace, type MemoTarget } from './model.ts'

/**
 * 대상이 지금 어디 있는지 장면에서 찾는다. 메모 모듈은 장면을 읽지 않으므로 앱이 구현해 준다.
 *
 * - `found`: 대상이 있다. place는 지금의 위치다(집 전체 메모는 null).
 * - `missing`: 집은 열려 있는데 대상이 없다. 지워졌거나 지금 브랜치에 없다.
 * - undefined: 그 집의 장면을 모른다(열지 않은 집). 저장해 둔 위치를 쓴다.
 *
 * 위치가 속한 방(place.rooms)을 정하는 규칙:
 * - 방: 그 방 자신.
 * - 배치: 바닥면 중심이 들어 있는 방 영역. 없으면 방 밖이다.
 * - 좌표: 그 점이 들어 있는 방 영역. 없으면 방 밖이다.
 * - 벽: 벽의 일부라도 영역의 경계를 이루는 방 모두. 두 방 사이의 벽은 두 방에, 긴 벽은 한쪽에 닿은 여러 방에 속한다.
 *   이동할 위치는 벽 중심선의 가운데다.
 * - 집 전체: 방이 없다.
 * 영역이 닫히지 않은 방에는 어떤 위치도 속하지 않는다(방 자신의 메모는 예외).
 */
export type MemoResolver = (homeId: string, target: MemoTarget) => MemoResolution | undefined
export type MemoResolution = { status: 'found'; place: MemoPlace | null } | { status: 'missing' }

export interface MemoView {
  memo: Memo
  /** 지금 알 수 있는 가장 나은 위치. 대상이 없으면 마지막으로 알던 위치다. */
  place: MemoPlace | null
  /** 대상이 없다고 확인했다. 지우지 않고 "대상 없음"으로 보인다. */
  missing: boolean
}

export function viewMemo(memo: Memo, resolve?: MemoResolver): MemoView {
  if (memo.target.kind === 'home') return { memo, place: null, missing: false }
  const found = resolve?.(memo.homeId, memo.target)
  if (found?.status === 'found') return { memo, place: found.place, missing: false }
  const { target } = memo
  // 좌표 메모는 위치를 적어 두지 않았어도 갈 곳을 안다.
  const place = memo.place ?? (target.kind === 'point'
    ? { levelId: target.levelId, point: target.point, rooms: [], label: '좌표' }
    : null)
  return { memo, place, missing: found?.status === 'missing' }
}

/** 대상 종류로 거를 때의 분류. 배치는 가구와 빈 공간으로 나눈다. */
export type MemoCategory = 'home' | 'furniture' | 'void' | 'room' | 'wall' | 'point'
export const memoCategories: readonly MemoCategory[] = ['furniture', 'void', 'room', 'wall', 'point', 'home']
export const categoryNames: Record<MemoCategory, string> = {
  furniture: '가구', void: '빈 공간', room: '방', wall: '벽', point: '좌표', home: '집 전체',
}

export function categoryOf({ memo, place }: Pick<MemoView, 'memo' | 'place'>): MemoCategory {
  const { kind } = memo.target
  if (kind === 'placement') return place?.void ? 'void' : 'furniture'
  return kind
}

export interface MemoFilter {
  homeId?: string
  /** 'none'은 방에 속하지 않은 메모(집 전체, 방 밖의 좌표 등) */
  room?: { homeId: string; id: string } | 'none'
  category?: MemoCategory
  /**
   * 특정 대상(예: 이 소파)의 메모만. 앱이 선택한 요소에서 만든다. 대상 id는 집마다 따로이므로 집과 함께 준다.
   * 좌표는 같은 층, 같은 점일 때만 같은 대상이다.
   */
  target?: { homeId: string; target: MemoTarget }
  /** 'none'은 작성자가 없는 메모(이 기기에만 있는 집) */
  authorId?: string | 'none'
  done?: boolean
}

export function filterMemos(views: readonly MemoView[], filter: MemoFilter): MemoView[] {
  return views.filter((view) => {
    const { memo, place } = view
    if (filter.homeId !== undefined && memo.homeId !== filter.homeId) return false
    if (filter.done !== undefined && memo.done !== filter.done) return false
    if (filter.category !== undefined && categoryOf(view) !== filter.category) return false
    if (filter.target !== undefined && (memo.homeId !== filter.target.homeId || !sameTarget(memo.target, filter.target.target))) {
      return false
    }
    if (filter.authorId !== undefined && (memo.author?.id ?? 'none') !== filter.authorId) return false
    const { room } = filter
    if (room === 'none') return !place?.rooms.length
    if (room !== undefined) return memo.homeId === room.homeId && !!place?.rooms.some((r) => r.id === room.id)
    return true
  })
}

export interface RoomOption { homeId: string; id: string; name: string }

/** 메모가 가리키는 방들. 거르기 선택지로 쓴다. 집별로 모으고 이름순이다. */
export function roomOptions(views: readonly MemoView[]): RoomOption[] {
  const rooms = new Map<string, RoomOption>()
  for (const { memo, place } of views) {
    for (const room of place?.rooms ?? []) rooms.set(JSON.stringify([memo.homeId, room.id]), { homeId: memo.homeId, ...room })
  }
  return [...rooms.values()].sort((a, b) =>
    a.homeId === b.homeId ? a.name.localeCompare(b.name, 'ko') : a.homeId < b.homeId ? -1 : 1)
}

export interface AuthorOption { id: string | 'none'; name: string }

export function authorOptions(memos: readonly Memo[]): AuthorOption[] {
  const authors = new Map<string, AuthorOption>()
  for (const { author } of memos) {
    if (author) authors.set(author.id, { id: author.id, name: author.name })
    else authors.set('', { id: 'none', name: '작성자 없음' })
  }
  return [...authors.values()].sort((a, b) => (a.id === 'none' ? 1 : b.id === 'none' ? -1 : a.name.localeCompare(b.name, 'ko')))
}

/**
 * 대상이 있는 메모 중 저장해 둔 위치가 지금과 다른 것. 앱이 장면을 바꾼 뒤 `setPlace`로 적으면
 * 대상이 나중에 없어져도 마지막으로 알던 위치로 갈 수 있고, 열지 않은 집의 메모도 방으로 거를 수 있다.
 */
export function placeUpdates(memos: readonly Memo[], resolve: MemoResolver): { id: string; place: MemoPlace | null }[] {
  return memos.flatMap((memo) => {
    if (memo.target.kind === 'home') return []
    const found = resolve(memo.homeId, memo.target)
    if (found?.status !== 'found' || sameMemo(found.place, memo.place)) return []
    return [{ id: memo.id, place: found.place }]
  })
}

/** 목록에서 메모를 눌렀을 때 앱에 알리는 이동. 집 전체 메모이거나 위치를 모르면 집만 연다. */
export interface MemoNavigation {
  memo: Memo
  homeId: string
  /** 갈 위치. 없으면 집만 연다. */
  at: { levelId: string; point: Point } | null
  /** 대상이 없어 마지막으로 알던 위치로 간다. 앱은 "대상 없음"을 함께 표시한다. */
  missing: boolean
}

export function navigationOf({ memo, place, missing }: MemoView): MemoNavigation {
  return { memo, homeId: memo.homeId, at: place && { levelId: place.levelId, point: place.point }, missing }
}
