import type { ToolReply } from '@home-renderer/mcp'
import {
  distance, faceContains, findEntity, isUserOwned, roomOutlines,
  type Change, type EntityOf, type FaceOutline, type Kind, type RoomRegions, type Scene,
} from '@home-renderer/scene-core'
import type { ChangedField, ChangedItem } from '../state/agent-record.ts'
import { elementName } from '../state/names.ts'

/** 사용자 값을 덮어쓴 항목은 모두 보여줘야 하므로 먼저 세운다. 실제 편집으로는 넘기 어려운 수다. */
const MAX_ITEMS = 300

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** 묶음이 바꾼 것을 사용자에게 보여줄 목록으로 만든다. allowed는 에이전트가 덮어쓰겠다고 적은 사용자 값(allowedKey)이다. */
export function describeItems(
  before: Scene, after: Scene, changes: readonly Change[], reply: ToolReply, allowed?: ReadonlySet<string>,
): { items: ChangedItem[]; more: number } {
  const isFollowed = follower(reply, allowed)
  const nameIn = namer()
  const touched = new Map(changes.map((c) => {
    const id = c.type === 'put' ? c.entity.id : c.id
    return [`${c.kind} ${id}`, { kind: c.kind, id }] as const
  }))
  const items = [...touched.values()].flatMap(({ kind, id }): ChangedItem[] => {
    const [old, now] = [findEntity(before, kind, id), findEntity(after, kind, id)]
    if (!old && !now) return []
    const base = { kind, id, name: nameIn(now ? after : before, kind, id) }
    if (!old) return [{ ...base, type: 'added', fields: [] }]
    if (!now) return [{ ...base, type: 'removed', fields: [], ...(hasUserValue(old) && { user: true as const }) }]
    const fields = fieldsOf(old, now, (field, isUser) => isFollowed(id, field, isUser))
    return fields.length > 0 ? [{ ...base, type: 'updated', fields }] : []
  })
  const rank = ({ type, fields, user }: ChangedItem) =>
    user || fields.some((f) => f.user && !f.followed) ? 0 : type === 'removed' ? 1 : fields.some((f) => f.user) ? 2 : type === 'added' ? 3 : 4
  // 방을 하나 만들면 벽이 여럿 따라 생긴다. 접힌 목록의 앞자리에는 사용자가 부르는 이름이 있는 것을 둔다.
  const isLine = ({ kind }: ChangedItem) => Number(kind === 'walls' || kind === 'dividers')
  items.sort((a, b) => rank(a) - rank(b) || isLine(a) - isLine(b))
  return { items: items.slice(0, MAX_ITEMS), more: Math.max(0, items.length - MAX_ITEMS) }
}

function fieldsOf(old: EntityOf<Kind>, now: EntityOf<Kind>, isFollowed: (field: string, isUser: boolean) => boolean): ChangedField[] {
  const [from, to] = [old, now] as unknown as [Record<string, unknown>, Record<string, unknown>]
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].flatMap((field): ChangedField[] => {
    if (['id', 'provenance', 'levelId', 'anchor'].includes(field) || same(from[field], to[field])) return []
    const isUser = isUserOwned(old, field)
    return [{
      field, ...(from[field] !== undefined && { from: from[field] }), ...(to[field] !== undefined && { to: to[field] }),
      ...(isUser && { user: true as const }), ...(isFollowed(field, isUser) && { followed: true as const }),
    }]
  })
}

/** 에이전트가 허용 없이 지울 수 없는 요소인지 */
const hasUserValue = (entity: EntityOf<Kind>) =>
  Object.keys(entity).some((field) => field !== 'id' && field !== 'provenance' && isUserOwned(entity, field))

export const allowedKey = (id: string, field: string) => `${id} ${field}`

/**
 * 시킨 것이 아니라 다른 것을 따라 움직인 필드를 가려낸다. 장면만 보고는 알 수 없어 도구의 결과에서 읽는다.
 * 결과는 길면 잘리지만 시킨 것이 앞에 온다. 그래서 따라 움직인 요소가 나온 뒤에 잘렸으면 빠진 것도 모두 따라 움직인 것이다.
 * 시킨 것만으로 잘렸더라도, 허용받지 않은 사용자 값은 따라 움직일 때만 바뀐다.
 */
function follower({ body }: ToolReply, allowed?: ReadonlySet<string>) {
  const list = (value: unknown) => (Array.isArray(value) ? value as Record<string, unknown>[] : [])
  const listed = list(body.changes)
  const ids = new Set(listed.map((c) => c.id))
  const followed = new Set(listed.flatMap((c) => list(c.fields).filter((f) => f.followed === true).map((f) => `${String(c.id)} ${String(f.field)}`)))
  const last = list(listed.at(-1)?.fields)
  const isRestFollowed = last.length > 0 && last.every((f) => f.followed === true)
  return (id: string, field: string, isUser: boolean) => {
    if (ids.has(id)) return followed.has(`${id} ${field}`)
    return isRestFollowed || (isUser && allowed !== undefined && !allowed.has(allowedKey(id, field)))
  }
}

/** 벽과 문·창은 이름이 없어 맞닿은 방으로 부른다. '벽'만 늘어놓으면 어느 벽인지 알 수 없다. */
function namer() {
  const known = new Map<Scene, Map<string, RoomRegions<FaceOutline>>>()
  const outlines = (scene: Scene, levelId: string) => {
    const levels = known.get(scene) ?? new Map<string, RoomRegions<FaceOutline>>()
    const found = levels.get(levelId) ?? roomOutlines(scene, levelId)
    known.set(scene, levels.set(levelId, found))
    return found
  }
  return (scene: Scene, kind: Kind, id: string): string => {
    const name = elementName(scene, { kind, id })
    const opening = kind === 'openings' ? findEntity(scene, kind, id) : undefined
    const wall = findEntity(scene, 'walls', opening ? opening.position.wallId : kind === 'walls' ? id : '')
    const line = wall ?? (kind === 'dividers' ? findEntity(scene, kind, id) : undefined)
    const length = line ? distance(line.start, line.end) : 0
    if (!line || length === 0) return name
    const { start, end, levelId } = line
    const reach = (wall?.thickness ?? 0) / 2 + 50
    const beside = [reach, -reach].map((r) => ({
      x: (start.x + end.x) / 2 - ((end.y - start.y) / length) * r, y: (start.y + end.y) / 2 + ((end.x - start.x) / length) * r,
    }))
    const rooms = [...outlines(scene, levelId).regions].filter(([, face]) => face && beside.some((p) => faceContains(face, p)))
      .map(([roomId]) => elementName(scene, { kind: 'rooms', id: roomId }))
    return rooms.length === 0 ? name : `${rooms.slice(0, 2).join('·')}${rooms.length > 1 ? ' 사이' : ''} ${name}`
  }
}
