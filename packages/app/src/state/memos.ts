import { placeOf } from '@home-renderer/mcp'
import {
  MemoError, type Memo, type MemoNavigation, type MemoPlace, type MemoResolver, type MemoStore, type MemoTarget,
} from '@home-renderer/memo/core'
import { faceContains, findEntity, interiorPoint, roomRegions, type Point, type Scene, type Selection, type Viewpoint } from '@home-renderer/scene-core'
import type { ServerRole } from './server/api.ts'
import { Store } from './store.ts'
import { EYE_HEIGHT } from './walk.ts'

/**
 * 열린 집의 장면으로 메모 대상의 지금 위치를 찾는다. 다른 집의 메모는 모른다(undefined, 저장해 둔 위치를 쓴다).
 * 서버 집은 지금 보는 브랜치의 장면이라, 다른 브랜치에만 있는 대상은 '대상 없음'이 된다(M3-15 기준 3).
 */
export function sceneResolver(homeId: string, scene: Scene): MemoResolver {
  return (id, target) => {
    if (id !== homeId) return undefined
    const found = placeOf(scene, target)
    return found ? { status: 'found', place: found.place as MemoPlace | null } : { status: 'missing' }
  }
}

/** 선택한 요소에 붙일 메모 대상. 메모를 붙일 수 없는 것(층, 문·창, 설비 등)이나 선택이 없으면 집 전체다. */
export function memoTargetOf(selection: Selection): MemoTarget {
  switch (selection?.kind) {
    case 'placements': return { kind: 'placement', id: selection.id }
    case 'rooms': return { kind: 'room', id: selection.id }
    case 'walls': return { kind: 'wall', id: selection.id }
    default: return { kind: 'home' }
  }
}

/** 메모 대상의 장면 요소. 좌표와 집 전체는 없다. */
export function selectionOfTarget(target: MemoTarget): Selection {
  switch (target.kind) {
    case 'placement': return { kind: 'placements', id: target.id }
    case 'room': return { kind: 'rooms', id: target.id }
    case 'wall': return { kind: 'walls', id: target.id }
    default: return null
  }
}

/**
 * 서버 집에서 메모마다 보일 동작(M3-12): 완료는 쓰기 권한자 모두, 내용 고치기는 작성자, 지우기는 작성자와 소유자.
 * 이 기기의 집(작성자 없음)은 모두 된다. 서버가 다시 판정하므로 화면에서 감추는 것이다.
 */
export function memoPermissions(userId: string | null, role: ServerRole | null) {
  return (memo: Memo) => {
    if (!memo.author) return { edit: true, remove: true, done: true }
    const mine = userId !== null && memo.author.id === userId
    const writer = role === 'writer' || role === 'owner'
    return { edit: mine && writer, remove: writer && (mine || role === 'owner'), done: writer }
  }
}

/** 읽기만 하는 메모 동작(읽기 링크) */
export const READ_ONLY_MEMOS = () => ({ edit: false, remove: false, done: false })

/**
 * 메모 목록에서 누른 이동. 그 집을 연 편집 화면이 받아 3D의 그 위치로 간다.
 * 집을 여는 데는 시간이 걸리고 주소가 바뀌므로 컴포넌트 밖에 둔다. key는 그 집의 열쇠(homeKey)다.
 */
export const memoJump = new Store<{ key: string; navigation: MemoNavigation; at: number } | null>(null)
/** 이 시간이 지난 이동은 쓰지 않는다. 그 집을 열지 못했다가 한참 뒤 열었을 때 옛 메모로 갑자기 가지 않게 한다. */
export const MEMO_JUMP_MS = 60_000

/**
 * 3D에서 그 위치를 보는 걷기 시점. 그 점이 든 방 안에서 그 점을 바라본다. 방 밖이면 그 점에 선다.
 * 방 안쪽 점을 쓰는 것은 벽 속이나 가구 위에 서지 않게 하려는 것이다.
 */
export function viewpointToward(scene: Scene, levelId: string, point: Point): Viewpoint {
  const { regions } = roomRegions(scene, levelId)
  const face = [...regions.values()].find((f) => f !== null && faceContains(f, point)) ?? null
  const position = (face && interiorPoint(face)) ?? point
  const dx = point.x - position.x
  const dy = point.y - position.y
  // 평면의 y는 아래쪽이다. 걷기 시점의 방향은 위쪽(-y)이 0도이고 시계 방향으로 는다(walkStart와 같다).
  const heading = dx === 0 && dy === 0 ? 0 : (((Math.atan2(dx, -dy) * 180) / Math.PI) + 360) % 360
  return { levelId, position, eyeHeight: EYE_HEIGHT, heading, pitch: 0 }
}

/** 이동할 층이 장면에 있는지. 다른 브랜치에서 지운 층일 수 있다. */
export const hasLevel = (scene: Scene, levelId: string) => findEntity(scene, 'levels', levelId) !== undefined

/**
 * 여러 집의 메모를 한 목록으로 보는 저장소(모든 집의 메모 화면). 서버 메모 저장소는 집마다 하나라서(M3-12) 이 기기의 저장소와 함께 묶는다.
 * 바꾸는 요청은 그 메모가 속한 집의 저장소로 보낸다. 읽지 못한 집은 빼고 보여 주고 problems로 알린다.
 */
export interface CombinedMemoStore extends MemoStore {
  /** 마지막 읽기에서 읽지 못한 집 */
  problems(): string[]
}

export function combinedMemoStore(parts: readonly { homeIds: (() => readonly string[]) | null; store: MemoStore }[]): CombinedMemoStore {
  /** 메모 id → 그 메모를 읽은 저장소 */
  const owner = new Map<string, MemoStore>()
  let failed: string[] = []
  const storeOf = (id: string) => {
    const found = owner.get(id)
    if (!found) throw new MemoError('NOT_FOUND', '메모가 없습니다')
    return found
  }
  const storeForHome = (homeId: string) => parts.find((p) => p.homeIds?.().includes(homeId))?.store ?? parts.find((p) => p.homeIds === null)?.store
  return {
    problems: () => failed,
    async list(query) {
      const results = await Promise.allSettled(parts.map((p) => p.store.list(query)))
      failed = []
      const all: Memo[] = []
      results.forEach((result, i) => {
        if (result.status === 'rejected') {
          failed.push(...(parts[i]!.homeIds?.() ?? ['이 기기']))
          return
        }
        for (const memo of result.value) {
          owner.set(memo.id, parts[i]!.store)
          all.push(memo)
        }
      })
      if (failed.length === parts.length && parts.length > 0) throw new MemoError('STORAGE', '메모를 읽지 못했습니다')
      return all.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
    },
    async get(id) {
      const store = owner.get(id)
      if (store) return store.get(id)
      for (const part of parts) {
        const found = await part.store.get(id).catch(() => undefined)
        if (found) return found
      }
      return undefined
    },
    create(memo) {
      const store = storeForHome(memo.homeId)
      if (!store) throw new MemoError('INVALID', '알 수 없는 집입니다')
      return store.create(memo).then((created) => {
        owner.set(created.id, store)
        return created
      })
    },
    update: (id, patch, expect) => storeOf(id).update(id, patch, expect),
    setDone: (id, done) => storeOf(id).setDone(id, done),
    setPlace: (id, place) => storeOf(id).setPlace(id, place),
    remove: (id) => storeOf(id).remove(id),
    async restore() {
      throw new MemoError('INVALID', '모든 집의 메모 화면에서는 가져오지 않습니다')
    },
    subscribe(listener) {
      const stops = parts.map((p) => p.store.subscribe(listener))
      return () => { for (const stop of stops) stop() }
    },
  }
}

/** 읽기 링크가 받은 메모(작성자 이름만)를 화면용 메모로 바꾼다. 읽기만 하는 저장소로 감싼다. */
export function sharedMemoStore(load: () => Promise<unknown[]>): MemoStore {
  const refuse = async (): Promise<never> => { throw new MemoError('FORBIDDEN', '읽기 링크로는 메모를 바꿀 수 없습니다') }
  return {
    async list() {
      const raw = await load()
      return raw.flatMap((item) => {
        const memo = item as Memo & { author: { name: string } | null }
        if (!memo || typeof memo !== 'object' || typeof memo.id !== 'string') return []
        // 읽기 링크에는 작성자의 id가 오지 않는다. 이름으로 묶어 작성자 거르기에 쓴다.
        return [{ ...memo, author: memo.author ? { id: `name:${memo.author.name}`, name: memo.author.name } : null }]
      })
    },
    get: async () => undefined,
    create: refuse, update: refuse, setDone: refuse, setPlace: refuse, remove: refuse, restore: refuse,
    subscribe: () => () => {},
  }
}
