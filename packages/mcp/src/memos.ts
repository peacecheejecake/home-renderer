import { faceContains, findEntity, roomOutlines, type FaceOutline, type Point, type Scene } from '@home-renderer/scene-core'
import type { Outcome, Request, ToolReply } from './connection.ts'
import { cut } from './text.ts'

/**
 * 에이전트가 메모를 다루는 길(MC-5). mcp는 memo 모듈을 참조하지 않으므로(요구사항 5장) 메모의 모양을 여기에 같은 구조로
 * 적고(memo의 Memo, MemoTarget, MemoPlace), 집이 있는 쪽이 메모 저장소로 구현한다. 메모는 장면 밖의 자료라
 * 집의 실행 취소(undo_edit)에 들어가지 않는다.
 */

/** 메모를 붙이는 대상(memo의 MemoTarget과 같은 모양) */
export type MemoTarget =
  | { kind: 'home' }
  | { kind: 'placement'; id: string }
  | { kind: 'room'; id: string }
  | { kind: 'wall'; id: string }
  | { kind: 'point'; levelId: string; point: Point }

/** 마지막으로 알던 대상의 위치(memo의 MemoPlace와 같은 모양) */
export interface MemoPlace {
  levelId: string
  point: Point
  rooms: { id: string; name: string }[]
  label: string
  void?: boolean | undefined
}

/** 저장된 메모(memo의 Memo에서 에이전트에게 필요한 것) */
export interface MemoRecord {
  id: string
  homeId: string
  target: MemoTarget
  place: MemoPlace | null
  text: string
  done: boolean
  /** 이 기기에만 있는 집에는 없다. 서버는 로그인한 사람(토큰 주인)이다. */
  author: { id: string; name: string } | null
  createdAt: number
  updatedAt: number
}

export interface NewMemoRecord {
  /** 요청에서 만든 id(memoIdOf). 답을 받지 못해 다시 보낸 요청이 메모를 두 개 만들지 않게 한다. */
  id: string
  homeId: string
  target: MemoTarget
  place: MemoPlace | null
  text: string
}

export interface MemoChange {
  text?: string | undefined
  target?: MemoTarget | undefined
  /** target을 바꿀 때 함께 적는 새 위치 */
  place?: MemoPlace | null | undefined
  /** 저장된 글이 이것과 다르면 MEMO_CONFLICT로 아무것도 바꾸지 않는다. 사용자가 그사이 고친 글을 덮어쓰지 않기 위해서다. */
  expectText?: string | undefined
}

/**
 * 메모를 다루는 쪽. 메서드가 없으면 그 연결은 메모를 다루지 않는다(MEMOS_UNAVAILABLE).
 * 바꾸는 메서드는 HomeConnection의 다른 메서드처럼 같은 요청을 한 번만 적용하고, 처리한 요청의 결과를 기억한다.
 * 없는 집은 HOME_NOT_FOUND, 없는 메모는 MEMO_NOT_FOUND, 남의 메모의 글·대상은 MEMO_NOT_AUTHOR를 던진다.
 */
export interface MemoConnection {
  /** 그 집의 메모. 만든 순서(오래된 것부터) */
  listMemos?(homeId: string): Promise<MemoRecord[]>
  /** 같은 id가 같은 집에 이미 있으면 다시 만들지 않고 그 메모로 답한다. 내용이 다르면 REQUEST_REUSED다. */
  createMemo?(request: Request, memo: NewMemoRecord, reply: (memo: MemoRecord) => ToolReply): Promise<Outcome>
  updateMemo?(request: Request, homeId: string, memoId: string, change: MemoChange, reply: (memo: MemoRecord) => ToolReply): Promise<Outcome>
  setMemoDone?(request: Request, homeId: string, memoId: string, done: boolean, reply: (memo: MemoRecord) => ToolReply): Promise<Outcome>
}

/** 메모 하나의 지금 모습. 대상이 지금 장면에 없으면 missing이고 마지막으로 알던 위치를 쓴다. */
export interface MemoView {
  memo: MemoRecord
  place: MemoPlace | null
  missing: boolean
}

/** 장면에서 대상의 지금 위치. 대상이 없으면 null. 방을 정하는 규칙은 memo의 MemoResolver 설명과 같다(M3-3 부록). */
export function placeOf(scene: Scene, target: MemoTarget): { place: MemoPlace | null } | null {
  switch (target.kind) {
    case 'home':
      return { place: null }
    case 'placement': {
      const placement = findEntity(scene, 'placements', target.id)
      if (!placement) return null
      const point = { x: placement.position.x, y: placement.position.y }
      return found(placement.levelId, point, roomsAt(scene, placement.levelId, point), placement.name, placement.item.type === 'void')
    }
    case 'room': {
      const room = findEntity(scene, 'rooms', target.id)
      if (!room) return null
      return found(room.levelId, room.anchor, [{ id: room.id, name: room.name }], room.name)
    }
    case 'wall': {
      const wall = findEntity(scene, 'walls', target.id)
      if (!wall) return null
      const middle = { x: Math.round((wall.start.x + wall.end.x) / 2) + 0, y: Math.round((wall.start.y + wall.end.y) / 2) + 0 }
      const length = Math.round(Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y))
      return found(wall.levelId, middle, roomsWhere(scene, wall.levelId, (face) => face.boundaryIds.includes(wall.id)), `벽 ${length}mm`)
    }
    case 'point':
      if (!findEntity(scene, 'levels', target.levelId)) return null
      return found(target.levelId, target.point, roomsAt(scene, target.levelId, target.point), `${target.point.x}, ${target.point.y}`)
  }
}

const found = (levelId: string, point: Point, rooms: MemoPlace['rooms'], label: string, isVoid?: boolean) =>
  ({ place: { levelId, point, rooms, label: cut(label, 200), ...(isVoid && { void: true }) } })

const outlines = new WeakMap<Scene, Map<string, Map<string, FaceOutline | null>>>()

function roomsWhere(scene: Scene, levelId: string, test: (face: FaceOutline) => boolean): MemoPlace['rooms'] {
  let levels = outlines.get(scene)
  if (!levels) outlines.set(scene, (levels = new Map()))
  let regions = levels.get(levelId)
  if (!regions) levels.set(levelId, (regions = roomOutlines(scene, levelId).regions as Map<string, FaceOutline | null>))
  const rooms: MemoPlace['rooms'] = []
  for (const [id, face] of regions) {
    const room = scene.rooms[id]
    if (face && room && test(face)) rooms.push({ id, name: cut(room.name, 200) })
  }
  return rooms.sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}

const roomsAt = (scene: Scene, levelId: string, point: Point) => roomsWhere(scene, levelId, (face) => faceContains(face, point))

/** scene이 null이면(집이 너무 커서 계산하지 않음) 저장된 위치를 쓴다. */
export function viewOf(scene: Scene | null, memo: MemoRecord): MemoView {
  if (memo.target.kind === 'home') return { memo, place: null, missing: false }
  const now = scene ? placeOf(scene, memo.target) : undefined
  if (now) return { memo, place: now.place, missing: false }
  const { target } = memo
  const place = memo.place ?? (target.kind === 'point' ? { levelId: target.levelId, point: target.point, rooms: [], label: '좌표' } : null)
  return { memo, place, missing: now === null }
}

/** 에이전트에게 돌려줄 메모 하나. text, on, rooms, author는 사람이 적은 자료다. */
export function memoBody({ memo, place, missing }: MemoView) {
  const { target } = memo
  return {
    id: memo.id,
    text: memo.text,
    done: memo.done,
    target: target.kind === 'home' ? { kind: 'home' } : target.kind === 'point'
      ? { kind: 'point', level: target.levelId, x: target.point.x, y: target.point.y } : { kind: target.kind, id: target.id },
    ...(place && { on: place.label, rooms: place.rooms.map((r) => r.name) }),
    ...(missing && { missing: true }),
    author: memo.author ? cut(memo.author.name) : null,
    created_at: new Date(memo.createdAt).toISOString(),
    updated_at: new Date(memo.updatedAt).toISOString(),
  }
}
